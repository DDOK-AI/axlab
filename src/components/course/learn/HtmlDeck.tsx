'use client';

// HTML 교안(원본에 없음 — docs/html-decks.md). PDF 쪽 틀(.page)과 같은 자리에 샌드박스 iframe 으로 띄운다.
// sandbox 에 allow-same-origin 을 넣지 않는다 — 교안 스크립트는 불투명 출처에서 돌아 앱 쿠키·API 에 닿지 못한다(서버도 CSP sandbox 를 붙인다).
// 쪽 맞추기(선택 규약): 앱 → 교안 {type:'axlab:goto', page}, 교안 → 앱 {type:'axlab:state', page, total}.
// 교안이 state 를 알려 오면 앱의 쪽 이동 막대·강사 따라가기·공유가 그 값을 쓰고, 알려 오지 않으면 막대를 숨기고 교안이 스스로 넘긴다.
import { useEffect, useEffectEvent, useRef } from 'react';
import { frameStyle } from './PdfPage';

export const DECK_SANDBOX = 'allow-scripts allow-popups allow-forms';
const MAX_PAGES = 10000;

// ←/→ 를 스스로 쓰는 곳(입력 칸·라디오·선택 상자·탭·메뉴·목록·슬라이더·화면 나누기 막대·모달)에서는 교안으로 넘기지 않는다
export const ARROW_OWNERS = [
  'input', 'textarea', 'select', '[contenteditable=""]', '[contenteditable="true"]',
  '[role="separator"]', '[role="slider"]', '[role="dialog"]', '[role="tablist"]', '[role="tab"]',
  '[role="menu"]', '[role="menubar"]', '[role="menuitem"]', '[role="listbox"]', '[role="option"]',
  '[role="radiogroup"]', '[role="radio"]', '[role="spinbutton"]', '[role="combobox"]', '[role="grid"]', '[role="tree"]',
].join(',');

export interface HtmlDeckProps {
  url: string;
  page: number;
  /** 교안이 쪽 수를 알려 왔는지(알려 온 뒤에만 goto 를 보낸다) */
  synced: boolean;
  zoom: number;
  ratio: [number, number];
  label: string;
  onState(page: number, total: number): void;
  onPrev(): void;
  onNext(): void;
}

const isPage = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_PAGES;

// 교안이 보낸 메시지가 state 규약에 맞으면 { page, total }
export function parseDeckState(data: unknown): { page: number; total: number } | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { type?: unknown; page?: unknown; total?: unknown };
  if (d.type !== 'axlab:state' || !isPage(d.page) || !isPage(d.total) || d.page > d.total) return null;
  return { page: d.page, total: d.total };
}

export default function HtmlDeck({ url, page, synced, zoom, ratio, label, onState, onPrev, onNext }: HtmlDeckProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  // 교안이 마지막으로 알려 온 쪽 — 같은 쪽을 다시 goto 로 보내지 않는다
  const reported = useRef(0);
  // 창(window·document) 리스너가 부르는 처리 — 늘 지금 props 로(리스너를 다시 달지 않는다)
  const onDeckState = useEffectEvent((st: { page: number; total: number }) => {
    reported.current = st.page;
    onState(st.page, st.total);
  });
  const onArrow = useEffectEvent((key: 'ArrowLeft' | 'ArrowRight') => {
    if (synced) {
      if (key === 'ArrowLeft') onPrev();
      else onNext();
    } else {
      frameRef.current?.contentWindow?.postMessage({ type: 'axlab:key', key }, '*');
    }
  });

  useEffect(() => {
    reported.current = 0;
  }, [url]);

  // 교안 → 앱: 이 iframe 이 보낸 것만(event.source), 모양이 틀리면 무시
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const w = frameRef.current?.contentWindow;
      if (!w || e.source !== w) return;
      const s = parseDeckState(e.data);
      if (s) onDeckState(s);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // 앱 → 교안: 쪽 이동 막대·강사 따라가기·공유로 쪽이 바뀌면
  useEffect(() => {
    if (!synced || page === reported.current) return;
    // 교안은 불투명 출처라 대상 출처를 '*' 로 보낸다(쪽 번호뿐 — 비밀 없음)
    frameRef.current?.contentWindow?.postMessage({ type: 'axlab:goto', page }, '*');
  }, [page, synced]);

  // iframe 에 초점이 없을 때 ←/→ 를 교안으로 넘긴다(입력 칸·화면 나누기 막대 등에서는 그대로)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const t = e.target as Element | null;
      if (t && t.closest && t.closest(ARROW_OWNERS)) return;
      e.preventDefault();
      onArrow(e.key);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <article className="page" style={frameStyle(ratio, zoom)} aria-label={label}>
      <iframe
        ref={frameRef}
        src={url}
        title={label}
        sandbox={DECK_SANDBOX}
        referrerPolicy="no-referrer"
        style={{ display: 'block', width: '100%', height: '100%', border: 0 }}
      />
    </article>
  );
}
