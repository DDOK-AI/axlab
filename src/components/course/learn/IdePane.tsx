'use client';

// 원본: Main.dc.html 실습 환경 패널 (649–657행) + renderVals ideName/ideUrl/ideAria
// 실습 방식 'client'(교육생 PC client): 내 착석의 실습 출처를 티켓으로 받아 띄운다. 착석이 없으면 client 실행 안내(원본에 없음 — docs/design-notes.md).
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { selectLabPane } from '@/lib/course/store';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { isLabDeniedMessage, joinCommand, LAB_SANDBOX, seatIdeName } from '@/lib/seats';
import { auditStamp } from '@/lib/audit';
import { runpodImageInfo } from '@/lib/runpod';
import RunpodLab from './RunpodLab';

// 브라우저에서만 아는 값(바뀌지 않음) — 서버 렌더·하이드레이션 때는 빈 값, 그 뒤 브라우저 값으로 다시 그린다
const noSubscribe = () => () => {};
const browserOrigin = () => window.location.origin;
const isWindows = () => /windows/i.test(navigator.userAgent);
const isInsecure = () => !window.isSecureContext;

export default function IdePane({ style, iframeUrl }: { style: CSSProperties; iframeUrl?: string }) {
  const ide = useCourse((s) => s.ide());
  // 실습 방식 client: 그 자리 client 가 실제로 띄운 IDE(과정 설정과 다를 수 있다 — `--ide`·자동 감지)
  const seatIde = useCourse((s) => (s.labBackend === 'client' ? s.labMine?.ide : undefined));
  const view = useCourse(selectLabPane);
  const labUrl = useCourse((s) => s.labUrl);
  const labFrame = useCourse((s) => s.labFrame);
  // iframe 주소는 그 iframe(labFrame)을 처음 그릴 때의 것으로 고정 — 티켓을 쓴 뒤 상태가 티켓 없는 주소로 바뀌어도 떠 있는 실습 화면을 다시 열지 않는다.
  // 다시 마운트하면(탭 전환) 새 컴포넌트가 지금 상태(티켓 없는 주소)로 시작한다.
  const [pinned, setPinned] = useState<{ frame: number; src: string } | null>(() => (labUrl ? { frame: labFrame, src: labUrl } : null));
  if (labUrl && pinned?.frame !== labFrame) setPinned({ frame: labFrame, src: labUrl });
  const observers = useCourse((s) => s.labObservers);
  // 내 실습 칸을 연 기록(착석 고지와 짝 — 강사·보조강사가 내 자리를 연 일, 누가·언제). 앉아 있을 때만 보인다
  const seated = useCourse((s) => s.labBackend === 'client' && !!s.labMine);
  const labOpens = useCourse((s) => s.labOpens);
  const toggleLabOpens = useCourse((s) => s.toggleLabOpens);
  const loadMyLab = useCourse((s) => s.loadMyLab);
  const labFrameLoaded = useCourse((s) => s.labFrameLoaded);
  const labDenied = useCourse((s) => s.labDenied);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const showToast = useCourse((s) => s.showToast);
  // RunPod: 켜진 파드의 이미지가 IDE 를 정한다
  const podImage = useCourse((s) => (s.labBackend === 'runpod' ? s.rpMine.data?.pod?.image : undefined));
  const podVariant = podImage ? runpodImageInfo(podImage)?.variant : undefined;
  const ideName = seatIde ? seatIdeName(seatIde) : podVariant ? 'Jupyter + VS Code' : ide === 'jupyter' ? 'Jupyter' : 'VS Code';
  const ideAria = '실습 환경 ' + ideName + ' (iframe 영역)';
  // 원본 자리표시 문구 (실제 URL이 아니다)
  const ideUrl = ide === 'jupyter' ? '[JUPYTER_URL]' : '[VSCODE_SERVER_URL]';

  // 실습 칸이 뜰 때마다 새 티켓(한 번 쓰면 끝 — 앞서 띄운 주소는 다시 못 쓴다)
  useEffect(() => {
    void loadMyLab();
  }, [loadMyLab]);

  // 실습 출처의 403 화면이 거절을 알리면(티켓 쓰기 실패·실습 쿠키 지워짐) 새 티켓 한 번 — 지금 띄운 iframe 창·출처에서 온 것만
  const src = pinned?.src ?? null;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (isLabDeniedMessage(e, frameRef.current?.contentWindow ?? null, src)) void labDenied();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [src, labDenied]);

  // 이 화면을 연 주소(교육생이 실제로 쓰는 서버 주소) — 서버 렌더에는 없어서 마운트 뒤에 채운다
  const origin = useSyncExternalStore(noSubscribe, browserOrigin, () => '');
  // Windows 면 PowerShell 명령(irm …/join.ps1 | iex), 아니면 curl …/join | sh
  const windows = useSyncExternalStore(noSubscribe, isWindows, () => false);
  // VS Code 웹뷰(노트북 출력·미리보기)는 브라우저가 https·localhost 에서만 허용한다(crypto.subtle·서비스 워커) — 평문 http 면 안내
  const insecure = useSyncExternalStore(noSubscribe, isInsecure, () => false);
  const webviewBlocked = insecure && view === 'iframe' && !!seatIde && seatIde !== 'jupyter';
  const cmd = joinCommand(origin || '<서버 주소>', windows);
  const copy = () => {
    void navigator.clipboard?.writeText(cmd).then(
      () => showToast('명령을 복사했어요'),
      () => showToast('복사하지 못했어요. 직접 선택해 복사해 주세요'),
    );
  };

  const box = (title: string, detail: ReactNode) => (
    <div className="iframe-box">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m8 8-4 4 4 4M16 8l4 4-4 4"></path></svg>
      <strong style={{ fontSize: 14, fontWeight: 600, color: '#3A404C' }}>{title}</strong>
      {detail}
    </div>
  );

  let body: ReactNode;
  if (view === 'runpod') {
    body = <RunpodLab title={ideAria} box={box} />;
  } else if (view === 'url') {
    body = iframeUrl ? (
      // LAB_IFRAME_URL: 과정 실습 주소를 그대로(원본에 없는 마크업 — iframeUrl이 들어올 때만 쓰인다)
      <iframe src={iframeUrl} title={ideAria} allow="clipboard-read; clipboard-write" style={{ flex: 1, width: '100%', height: '100%', border: 0 }} />
    ) : (
      box('실습 환경 (iframe)', <span className="mono" style={{ fontSize: 12 }}>{ideName} · {ideUrl}</span>)
    );
  } else if (view === 'iframe' && labUrl && pinned) {
    body = <iframe key={labFrame} ref={frameRef} src={pinned.src} title={ideAria} sandbox={LAB_SANDBOX} allow="clipboard-read; clipboard-write" onLoad={labFrameLoaded} style={{ flex: 1, width: '100%', height: '100%', border: 0 }} />;
  } else if (view === 'join') {
    body = box(
      '이 PC 를 자리로 연결해 주세요',
      <>
        <span style={{ fontSize: 13 }}>{windows ? 'PowerShell' : '터미널'}에서 아래 명령을 실행하면 브라우저가 열려요. 그 화면에서 이 자리에 앉으면 실습 환경이 여기에 보여요.</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, maxWidth: '100%' }}>
          <code className="code-blk mono" style={{ margin: 0, fontSize: 12, overflowX: 'auto', whiteSpace: 'nowrap' }}>{cmd}</code>
          <button type="button" className="btn btn-sm" onClick={copy} disabled={!origin}>복사</button>
        </div>
      </>,
    );
  } else if (view === 'offline') {
    body = box('자리 PC 가 아직 연결되지 않았어요', <span style={{ fontSize: 13 }}>자리 PC 에서 axlab client 가 켜져 있는지 확인해 주세요. 연결되면 저절로 열려요.</span>);
  } else if (view === 'error') {
    body = box(
      '실습 화면을 열지 못했어요',
      <button type="button" className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => void loadMyLab()}>다시 열기</button>,
    );
  } else {
    body = box('실습 환경을 여는 중이에요', <span className="mono" style={{ fontSize: 12 }}>{ideName}</span>);
  }

  return (
    <section className="pane" aria-label={ideAria} style={style}>
      {observers.length > 0 && (
        <div role="status" className="pill pill-warn" style={{ flex: 'none', borderRadius: 0, width: '100%', justifyContent: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}>
          강사가 보고 있음 · {observers.join(', ')}
        </div>
      )}
      {body}
      {webviewBlocked && (
        <p className="shint" role="note" style={{ flex: 'none', margin: 0, borderTop: '1px solid #E6E8EC', background: '#fff', padding: '6px 12px', fontSize: 12 }}>
          http 주소에서는 VS Code 의 노트북 출력과 미리보기가 보이지 않아요. 노트북 실습은 Jupyter 로 연결하거나 https 주소로 열어 주세요.
        </p>
      )}
      {seated && (
        <div style={{ flex: 'none', borderTop: '1px solid #E6E8EC', background: '#fff', padding: '4px 12px', fontSize: 12 }}>
          <button type="button" className="btn btn-sm" style={{ minHeight: 28, fontSize: 12 }} aria-expanded={labOpens.open} aria-controls="lab-opens" onClick={() => void toggleLabOpens()}>내 실습 칸을 연 기록</button>
          {labOpens.open && (
            <div id="lab-opens" role="region" aria-label="내 실습 칸을 연 기록" style={{ maxHeight: 160, overflowY: 'auto', padding: '6px 0' }}>
              {labOpens.status === 'loading' && <p className="shint" role="status" style={{ margin: 0 }}>불러오는 중이에요…</p>}
              {labOpens.status === 'error' && <p className="shint" style={{ margin: 0 }}>기록을 불러오지 못했어요. 다시 눌러 주세요.</p>}
              {labOpens.status === 'ready' && labOpens.items.length === 0 && <p className="shint" style={{ margin: 0 }}>강사·보조강사가 내 실습 칸을 연 기록이 없어요.</p>}
              {labOpens.status === 'ready' && labOpens.items.length > 0 && (
                <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {labOpens.items.map((o, i) => (
                    <li key={o.at + ':' + i}><strong style={{ fontWeight: 600 }}>{o.by || '—'}</strong> 님이 열었어요 · <span className="mono muted">{auditStamp(o.at)}</span></li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
