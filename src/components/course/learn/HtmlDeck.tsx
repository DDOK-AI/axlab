'use client';

// HTML 교안(원본에 없음 — docs/html-decks.md). PDF 쪽 틀(.page)과 같은 자리에 샌드박스 iframe 으로 띄운다.
// sandbox 에 allow-same-origin 을 넣지 않는다 — 교안 스크립트는 불투명 출처에서 돌아 앱 쿠키·API 에 닿지 못한다(서버도 CSP sandbox 를 붙인다).
// 쪽 맞추기(선택 규약): 앱 → 교안 {type:'axlab:goto', page}, 교안 → 앱 {type:'axlab:state', page, total}.
// 교안이 state 를 알려 오면 앱의 쪽 이동 막대·강사 따라가기·공유가 그 값을 쓰고, 알려 오지 않으면 막대를 숨기고 교안이 스스로 넘긴다.
// 판서(overlay)는 iframe 위 투명 층 — 판서 도구를 골랐을 때만 포인터를 받고, 아니면 pointer-events:none 이라 교안 클릭·스크롤이 그대로 된다.
// 판서 쪽은 state 의 page, 규약을 따르지 않는 교안은 한 쪽(0)으로 본다(앱 쪽이 1 에 머문다).
import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react';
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
  /** iframe 위에 겹칠 것(판서) */
  children?: ReactNode;
}

const isPage = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_PAGES;

// 교안이 보낸 메시지가 state 규약에 맞으면 { page, total }
export function parseDeckState(data: unknown): { page: number; total: number } | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { type?: unknown; page?: unknown; total?: unknown };
  if (d.type !== 'axlab:state' || !isPage(d.page) || !isPage(d.total) || d.page > d.total) return null;
  return { page: d.page, total: d.total };
}

/**
 * 아직 state 를 받지 못했을 때 교안에 보낼 '알려 달라' 메시지(그 밖에는 null). 규약에 state 요청은 없어 지금 쪽으로 goto 를 보낸다 —
 * 규약대로 만든 교안은 goto 를 받으면 쪽을 맞추고 state 를 다시 보낸다(docs/html-decks.md).
 * 까닭: 서버 렌더 페이지에서 iframe 은 hydration 전에 불러와지고, 교안이 처음 보낸 state 는 앱 리스너가 붙기 전에 사라진다 —
 * 그러면 쪽 이동 막대·쪽 공유·강사 따라가기가 끝까지 나타나지 않았다(새로 고침·바로 열기, 2026-11-02 QA).
 */
export function deckStateProbe(reported: number, page: number): { type: 'axlab:goto'; page: number } | null {
  return reported > 0 ? null : { type: 'axlab:goto', page: Math.max(1, Math.floor(page) || 1) };
}

export default function HtmlDeck({ url, page, synced, zoom, ratio, label, onState, onPrev, onNext, children }: HtmlDeckProps) {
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
  const probe = useEffectEvent(() => {
    const m = deckStateProbe(reported.current, page);
    if (m) frameRef.current?.contentWindow?.postMessage(m, '*');
  });

  // 교안 → 앱: 이 iframe 이 보낸 것만(event.source), 모양이 틀리면 무시
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const w = frameRef.current?.contentWindow;
      if (!w || e.source !== w) return;
      const s = parseDeckState(e.data);
      if (s) onDeckState(s);
    };
    window.addEventListener('message', onMsg);
    // 리스너를 단 뒤 한 번: 이미 떠 있던 교안(첫 state 를 놓친 경우)에 다시 알려 달라고 한다
    probe();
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
        onLoad={() => {
          const m = deckStateProbe(reported.current, page);
          if (m) frameRef.current?.contentWindow?.postMessage(m, '*');
        }}
        style={{ display: 'block', width: '100%', height: '100%', border: 0 }}
      />
      {children}
    </article>
  );
}
