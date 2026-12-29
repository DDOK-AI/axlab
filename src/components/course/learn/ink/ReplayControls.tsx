'use client';

// 다시보기 조작(교안 칸 위에 떠 있는 띠 — 판서 도구막대 `.inkbar` 와 같은 어두운 반투명 모양)과 여는 단추.
// 다시보기는 교안 그 자리에서 판서를 다시 그리는 것이라(InkLayer replay) 모달이 아니다 — 교안·쪽 이동은 그대로 보인다.
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import { useCourseStore } from '@/lib/course/CourseStoreContext';
import { REPLAY_SPEEDS, fmtClock, type ReplaySpeed } from '@/lib/ink/replay';
import { courseModalOpen } from './InkToolbar';
import type { ReplaySession } from './useReplay';

const ico = (children: React.ReactNode, size = 18) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const REPLAY = ico(<><circle cx="12" cy="12" r="9" /><path d="m10 8.5 5 3.5-5 3.5z" /></>);
const PLAY = <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" /></svg>;
const PAUSE = <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></svg>;
const RESTART = ico(<><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>, 16);
const CLOSE = ico(<><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>, 16);

/** 다시보기 여는 단추 — 공유 판서를 읽을 수 있는 누구에게나(도구막대가 접혀 있거나 없어도). */
export function ReplayOpen({ pager, onOpen }: { pager: boolean; onOpen(): void }) {
  return (
    <div className={pager ? 'replay-dock is-fab has-pager' : 'replay-dock is-fab'}>
      <div className="inkbar replay-bar tip-above">
        <button type="button" className="icon-btn tip" data-tip="판서 다시보기 (이 쪽 공유 판서)" aria-label="판서 다시보기" onClick={onOpen}>{REPLAY}</button>
      </div>
    </div>
  );
}

export const REPLAY_NOTE = '남아 있는 공유 판서만 저장된 순서대로 다시 그려요 · 지우거나 실행 취소한 획은 보이지 않아요 · 3초 넘게 쉰 구간은 1초로 줄여요';

export function ReplayBar({ session, pager, onClose }: { session: ReplaySession; pager: boolean; onClose(): void }) {
  const store = useCourseStore();
  const playRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const ready = session.status === 'ready';
  const ctl = session.status === 'ready' ? session.ctl : null;
  const none = { subscribe: () => () => {}, get: () => null };
  const ui = useSyncExternalStore(ctl ? ctl.onUi : none.subscribe, ctl ? ctl.uiSnapshot : none.get, none.get);

  // Esc: 다른 모달(확인 창·설정 등)이 열려 있으면 그쪽 몫. 처리하면 다른 Esc 처리(도구 끄기 등)로 새지 않게 막는다.
  const onEsc = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || courseModalOpen(store.getState())) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    onClose();
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => onEsc(e);
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);
  // 준비되면 재생 단추, 아니면 닫기로 초점
  useEffect(() => { (ready ? playRef.current : closeRef.current)?.focus(); }, [ready]);

  const msg = session.status === 'loading' ? '불러오는 중…'
    : session.status === 'error' ? '다시보기를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'
      : session.status === 'empty' ? '이 쪽에는 다시 볼 판서가 없어요.' : '';

  return (
    <div className={pager ? 'replay-dock has-pager' : 'replay-dock'}>
      <div className="inkbar replay-bar tip-above" role="group" aria-label="판서 다시보기">
        {ctl && ui && (
          <>
            <button type="button" ref={playRef} className="icon-btn tip replay-play" data-tip={ui.playing ? '일시정지' : '재생'} aria-label={ui.playing ? '일시정지' : ui.t >= ui.duration ? '다시 재생' : '재생'} onClick={() => ctl.toggle()}>{ui.playing ? PAUSE : PLAY}</button>
            <button type="button" className="icon-btn tip" data-tip="처음부터 다시 재생" aria-label="처음부터 다시 재생" onClick={() => ctl.restart()}>{RESTART}</button>
            <span className="mono replay-clock" aria-hidden="true">{fmtClock(ui.t)} / {fmtClock(ui.duration)}</span>
            <input type="range" className="replay-seek" min={0} max={ui.duration} step={50} value={Math.min(ui.t, ui.duration)} aria-label="재생 위치" aria-valuetext={fmtClock(ui.t) + ' / ' + fmtClock(ui.duration)} onChange={(e) => ctl.seek(Number(e.target.value))} />
            <select className="replay-speed" value={ui.speed} aria-label="재생 속도" onChange={(e) => ctl.setSpeed(Number(e.target.value) as ReplaySpeed)}>
              {REPLAY_SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
            </select>
          </>
        )}
        {msg && <span className="replay-msg" role="status">{msg}</span>}
        <button type="button" ref={closeRef} className="icon-btn tip" data-tip="다시보기 닫기 (Esc)" aria-label="다시보기 닫기" aria-keyshortcuts="Escape" onClick={onClose}>{CLOSE}</button>
        {ready && <span className="replay-note">{REPLAY_NOTE}</span>}
      </div>
    </div>
  );
}
