'use client';

// 판서 도구 팔레트(원본에 없음 — 운영 LMS SlidesView LEC_TOOLS 이식 + 떠 있는 팔레트, docs/design-notes.md "판서 도구 팔레트").
// - 교안 칸 위에 떠 있다. 손잡이로 끌어 옮기고, 가장자리 가까이 놓으면 붙는다(왼쪽·오른쪽에 붙으면 세로로).
//   자리는 칸 크기에 대한 비율로 이 브라우저에 기억한다(localStorage) — 창·칸 크기가 바뀌어도 칸 안에 머문다. 접으면 펜 단추 하나.
// - 공유 판서 작성자(강사·files/notice 보조강사): 선택·펜·형광펜·직선·네모·텍스트·지우개 | 색·굵기(팝오버) | 실행 취소·다시 | 이 쪽 판서 지우기(확인 창).
// - 학습자: 펜·형광펜·텍스트·지우개(내 필기 — 나만 보여요) | 색·굵기 | 실행 취소·다시 | 강사 판서 보기·강사 따라가기 스위치.
// - 색·굵기는 도구마다 따로(펜 · 형광펜 · 텍스트, 직선·네모는 펜과 같이 — src/lib/ink/tool-style.ts). 색 팝오버 = 기본 색 + 최근 색(최대 6) +
//   직접 고르기(색 선택기·#RRGGBB 입력), 굵기 팝오버 = 빠른 굵기 셋 + 슬라이더(펜 1–24·형광펜 8–48 px) + 미리보기, 텍스트는 크기 S·M·L·XL.
// - 고른 도구를 다시 누르거나 Esc·접기 → 도구 없음: 판서 층이 포인터를 받지 않아 교안(HTML 포함) 클릭·스크롤이 그대로 된다.
// - 단축키: V·P·H·L·R·T·E 도구, Ctrl/Cmd+Z 실행 취소, Shift+Ctrl/Cmd+Z 다시 실행, Esc 도구 해제 — 글자 키가 아니라 키 자리(e.code)로 봐서
//   한글 입력 상태에서도 된다. 글을 쓰는 칸(텍스트 입력·textarea·select·contenteditable)에 초점이 있거나 모달·팝오버가 열려 있으면 무시(inkShortcut).
import {
  useEffect, useEffectEvent, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import { inkHistOf, type InkLayerId } from '@/lib/course/actions/ink';
import type { CourseState } from '@/lib/course/store';
import { frameScheduler } from '@/lib/ink/frame';
import type { InkTool } from '@/lib/ink/strokes';
import { HL_PX, PEN_PX, QUICK_SIZES, TEXT_SIZES, sizeToPx, toolForStyle, type InkStyleKey } from '@/lib/ink/tool-style';
import { ColorPopover, INK_COLORS, WidthPopover } from './InkStylePopovers';

export { INK_COLORS };
export const INK_WIDTHS: readonly { w: number; label: string }[] = QUICK_SIZES.map((q) => ({ w: q.size, label: q.label }));
/** 색 이름(기본 색은 이름, 그 밖은 코드). */
export const colorName = (c: string): string => INK_COLORS.find((x) => x.c === c)?.label ?? c;
/** 굵기 칩 이름: 텍스트는 크기 글자, 빠른 굵기와 같으면 그 이름, 아니면 'Npx'. */
export function widthName(key: InkStyleKey, size: number): string {
  if (key === 'text') return (TEXT_SIZES.find((t) => t.size === size) ?? TEXT_SIZES[1]).label;
  return QUICK_SIZES.find((q) => q.size === size)?.label ?? sizeToPx(key, size) + 'px';
}

export const WRITER_TOOLS: readonly InkTool[] = ['select', 'pen', 'hl', 'line', 'rect', 'text', 'eraser'];
export const NOTE_TOOLS: readonly InkTool[] = ['pen', 'hl', 'text', 'eraser'];
// 글을 쓰는 칸(텍스트 판서 입력창 포함)에서는 단축키를 쓰지 않는다 — 체크 상자·스위치·라디오·단추는 글을 쓰지 않으니 제외
const NON_TEXT_INPUT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as { tagName?: unknown; type?: unknown; isContentEditable?: unknown } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUT.has(String(el.type || 'text').toLowerCase());
  return el.isContentEditable === true;
}
const SNAP_PX = 32;

const svg = (children: ReactNode, size = 18) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const TOOL_META: Record<InkTool, { label: string; key: string; icon: ReactNode }> = {
  select: { label: '선택 — 텍스트 옮기기·더블클릭 수정', key: 'V', icon: svg(<path d="M4.04 4.69a.5.5 0 0 1 .65-.65l16 6.5a.5.5 0 0 1-.06.95l-6.12 1.58a2 2 0 0 0-1.44 1.43l-1.58 6.13a.5.5 0 0 1-.95.06z" />) },
  pen: { label: '펜', key: 'P', icon: svg(<path d="M21.17 6.81a1 1 0 0 0-3.98-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z" />) },
  hl: { label: '형광펜', key: 'H', icon: svg(<><path d="m9 11-6 6v3h9l3-3" /><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" /></>) },
  line: { label: '직선', key: 'L', icon: svg(<path d="M5 19 19 5" />) },
  rect: { label: '네모', key: 'R', icon: svg(<rect x="4" y="4" width="16" height="16" rx="2" />) },
  text: { label: '텍스트', key: 'T', icon: svg(<><path d="M4 7V4h16v3" /><path d="M9 20h6" /><path d="M12 4v16" /></>) },
  eraser: { label: '지우개', key: 'E', icon: svg(<><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" /><path d="M22 21H7" /><path d="m5 11 9 9" /></>) },
};
// 키 자리(KeyboardEvent.code) — 한글 두벌식이면 e.key 는 'ㅔ'·'ㄷ' 같은 글자라 자리로 본다
const CODE_TOOL: Record<string, InkTool> = { KeyV: 'select', KeyP: 'pen', KeyH: 'hl', KeyL: 'line', KeyR: 'rect', KeyT: 'text', KeyE: 'eraser' };

export type InkKeyAction = { kind: 'tool'; tool: InkTool } | { kind: 'undo' } | { kind: 'redo' } | { kind: 'escape' } | null;
type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'defaultPrevented' | 'isComposing'> & { target: EventTarget | null };
/**
 * 판서 단축키 판정(화면 상태를 인자로 — 시험할 수 있게). blocked = 모달·팔레트 팝오버가 열려 있음.
 * 글을 쓰는 칸(isTypingTarget)·IME 조합 중·이미 처리된 키는 null.
 */
export function inkShortcut(e: KeyLike, s: { blocked: boolean; collapsed: boolean; tools: readonly InkTool[] }): InkKeyAction {
  if (e.defaultPrevented || e.altKey || e.isComposing || s.blocked) return null;
  if (isTypingTarget(e.target)) return null;
  if (e.key === 'Escape') return { kind: 'escape' };
  if (e.ctrlKey || e.metaKey) {
    if (e.code !== 'KeyZ' && e.key.toLowerCase() !== 'z') return null;
    return { kind: e.shiftKey ? 'redo' : 'undo' };
  }
  if (e.shiftKey || s.collapsed) return null;
  const tool = CODE_TOOL[e.code];
  return tool && s.tools.includes(tool) ? { kind: 'tool', tool } : null;
}
/** 과정 화면의 모달(확인 창·올리기·설정·미리보기 등)이 열려 있다 — 그때는 Esc·Ctrl+Z 를 그 창에 둔다 */
export const courseModalOpen = (st: Pick<CourseState, 'ask' | 'uploadOpen' | 'confirmOpen' | 'chModal' | 'qm' | 'qe' | 'prefsOpen' | 'csModal' | 'filePreview' | 'seatView'>): boolean =>
  !!(st.ask || st.uploadOpen || st.confirmOpen || st.chModal || st.qm || st.qe || st.prefsOpen || st.csModal || st.filePreview || st.seatView);
const GRIP = svg(<><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></>, 16);
const UNDO = svg(<><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>);
const REDO = svg(<><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></>);
const TRASH = svg(<><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></>);
const FOLD = svg(<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />, 16);

// ---- 팔레트 자리(브라우저마다 기억) ----
type Side = 'top' | 'bottom' | 'left' | 'right' | 'free';
export interface InkBarPrefs {
  /** 칸 안 자리(0..1) — 0 = 왼쪽/위 끝, 1 = 오른쪽/아래 끝 */
  fx: number;
  fy: number;
  side: Side;
  collapsed: boolean;
}
export const INK_BAR_DEFAULT: InkBarPrefs = { fx: 0.5, fy: 0, side: 'top', collapsed: false };
const SIDES: readonly Side[] = ['top', 'bottom', 'left', 'right', 'free'];
const clamp01 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
export function parseInkBarPrefs(raw: string | null): InkBarPrefs {
  try {
    const o = raw ? (JSON.parse(raw) as Partial<InkBarPrefs> | null) : null;
    if (!o || typeof o !== 'object') return INK_BAR_DEFAULT;
    const fx = clamp01(o.fx), fy = clamp01(o.fy);
    const side: Side = o.side && SIDES.includes(o.side) ? o.side : 'free';
    return fx === null || fy === null ? INK_BAR_DEFAULT : { fx, fy, side, collapsed: o.collapsed === true };
  } catch {
    return INK_BAR_DEFAULT;
  }
}
/**
 * 끌어 놓은 자리 → 가장자리에 붙이기. range = 칸 크기 - 팔레트 크기(px).
 * 왼쪽·오른쪽 끝이 가장 가까우면 그쪽에 세로로, 아니면 위·아래 끝에 가로로, 둘 다 멀면 그 자리(가로).
 */
export function snapInkBar(fx: number, fy: number, rangeX: number, rangeY: number): Pick<InkBarPrefs, 'fx' | 'fy' | 'side'> {
  const d = { left: fx * rangeX, right: (1 - fx) * rangeX, top: fy * rangeY, bottom: (1 - fy) * rangeY };
  const minX = Math.min(d.left, d.right), minY = Math.min(d.top, d.bottom);
  if (minX < SNAP_PX && minX <= minY) return d.left <= d.right ? { fx: 0, fy, side: 'left' } : { fx: 1, fy, side: 'right' };
  if (minY < SNAP_PX) return d.top <= d.bottom ? { fx, fy: 0, side: 'top' } : { fx, fy: 1, side: 'bottom' };
  return { fx, fy, side: 'free' };
}
const prefsCache = new Map<string, InkBarPrefs>();
const prefsListeners = new Set<() => void>();
function readPrefs(key: string): InkBarPrefs {
  let p = prefsCache.get(key);
  if (!p) {
    let raw: string | null = null;
    try { raw = window.localStorage.getItem(key); } catch { /* 저장소 막힘 — 기본값 */ }
    p = parseInkBarPrefs(raw);
    prefsCache.set(key, p);
  }
  return p;
}
function writePrefs(key: string, p: InkBarPrefs) {
  prefsCache.set(key, p);
  try { window.localStorage.setItem(key, JSON.stringify(p)); } catch { /* 기억 못 해도 지금 화면은 그대로 */ }
  prefsListeners.forEach((l) => l());
}
// 다른 탭에서 자리를 바꾸면(storage 사건) 이 탭도 따라간다
const onStorage = (e: StorageEvent) => {
  if (e.key !== null && !e.key.startsWith('axlab.inkbar.')) return;
  if (e.key === null) prefsCache.clear();
  else prefsCache.delete(e.key);
  prefsListeners.forEach((l) => l());
};
const subscribePrefs = (l: () => void) => {
  if (!prefsListeners.size) window.addEventListener('storage', onStorage);
  prefsListeners.add(l);
  return () => {
    prefsListeners.delete(l);
    if (!prefsListeners.size) window.removeEventListener('storage', onStorage);
  };
};

export interface InkToolbarProps {
  /** 공유 판서 작성자면 'shared'(강사 도구), 학습자는 'mine'(내 필기 도구) */
  layer: InkLayerId;
  tool: InkTool | null;
  onTool(t: InkTool | null): void;
  /** 지금 색·굵기를 고치는 도구 묶음(펜·형광펜·텍스트) */
  styleKey?: InkStyleKey;
  color: string;
  onColor(c: string): void;
  width: number;
  onWidth(w: number): void;
  /** 최근에 직접 고른 색(앞이 최신) */
  recent?: readonly string[];
  /** 직접 고른 색·최근 색을 골랐다 — 최근 색 앞에 둔다 */
  onRecent?(c: string): void;
  /** 지금 쪽 높이/폭 — 실행 취소로 되살리는 획에 함께 저장 */
  aspect: number;
  /** 학습자: 강사 판서 보기 */
  showShared: boolean;
  onShowShared(v: boolean): void;
  /** 쪽 이동 막대가 보인다 — 그 자리(아래)를 비워 둔다 */
  pager?: boolean;
}

export default function InkToolbar({
  layer, tool, onTool, styleKey = 'pen', color, onColor, width, onWidth, recent = [], onRecent, aspect, showShared, onShowShared, pager = false,
}: InkToolbarProps) {
  const store = useCourseStore();
  const writer = layer === 'shared';
  const canUndo = useCourse((s) => inkHistOf(s, layer).undo.length > 0);
  const canRedo = useCourse((s) => inkHistOf(s, layer).redo.length > 0);
  const hasInk = useCourse((s) => s.ink[layer].length > 0);
  const follow = useCourse((s) => s.sharing);
  const prefsKey = 'axlab.inkbar.' + (writer ? 'writer' : 'note');
  const prefs = useSyncExternalStore(subscribePrefs, () => readPrefs(prefsKey), () => INK_BAR_DEFAULT);
  const [pop, setPop] = useState<'color' | 'width' | null>(null);
  const [drag, setDrag] = useState<{ fx: number; fy: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const tools = writer ? WRITER_TOOLS : NOTE_TOOLS;

  const undo = () => store.getState().inkUndo(layer, aspect);
  const redo = () => store.getState().inkRedo(layer, aspect);
  // 팝오버를 닫고 그 칩으로 초점을 돌린다(키보드로 열었을 때 제자리)
  const closePop = (refocus: boolean) => {
    const chip = refocus ? barRef.current?.querySelector<HTMLElement>('.ink-chip[aria-expanded="true"]') : null;
    setPop(null);
    chip?.focus();
  };
  const clearPage = () => store.getState().askThen({
    title: '이 쪽 판서를 모두 지울까요?', text: '학습자 화면에서도 사라져요. 실행 취소로 되돌릴 수 있어요.', okLabel: '지우기',
    run: () => store.getState().inkClear('shared'),
  });
  // 지우개·선택 중에 색·굵기를 고치면 그 설정의 도구(마지막으로 쓴 펜·형광펜·텍스트)로 바꾼다 — 고친 값이 바로 쓰이게.
  // 도구가 없으면(교안 조작) 그대로 둔다.
  const toStyleTool = () => { if (tool === 'eraser' || tool === 'select') onTool(toolForStyle(styleKey)); };
  const pickColor = (c: string, remember: boolean) => {
    onColor(c);
    if (remember) onRecent?.(c);
    closePop(true);
    toStyleTool();
  };
  const liveColor = (c: string) => { onColor(c); toStyleTool(); };
  const pickWidth = (w: number, close: boolean) => {
    onWidth(w);
    if (close) closePop(true);
    toStyleTool();
  };
  const setCollapsed = (v: boolean) => {
    writePrefs(prefsKey, Object.assign({}, prefs, { collapsed: v }));
    setPop(null);
    if (v) onTool(null); // 접으면 판서 끔 — 교안 조작
  };

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const a = inkShortcut(e, { blocked: !!pop || courseModalOpen(store.getState()), collapsed: prefs.collapsed, tools });
    if (!a) return;
    if (a.kind === 'escape') { if (tool !== null) onTool(null); return; }
    if (a.kind === 'undo' || a.kind === 'redo') {
      // 되돌린 일이 있을 때만 브라우저 기본 동작을 막는다
      if (a.kind === 'undo' ? undo() : redo()) e.preventDefault();
      return;
    }
    e.preventDefault();
    onTool(a.tool);
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => onKey(e);
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);
  // 팝오버가 열리면 고른 항목(없으면 첫 항목)으로 초점
  useEffect(() => {
    if (!pop) return;
    const box = barRef.current?.querySelector('.ink-pop');
    (box?.querySelector<HTMLElement>('[aria-checked="true"]') ?? box?.querySelector<HTMLElement>('[role="radio"]'))?.focus();
  }, [pop]);
  // 팝오버 안 키: 화살표·Home·End 로 항목 이동, Esc 로 닫고 칩으로
  const popKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); closePop(true); return; }
    // 슬라이더·색 코드 칸 안의 화살표는 그 칸의 것
    if ((e.target as HTMLElement).getAttribute?.('role') !== 'radio') return;
    const opts = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
    const i = opts.indexOf(document.activeElement as HTMLElement);
    const n = opts.length;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % n
      : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i - 1 + n) % n
        : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    opts[to].focus();
  };
  // 팝오버 밖을 누르면 닫는다
  useEffect(() => {
    if (!pop) return;
    const h = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && t.closest && !t.closest('.ink-pop, .ink-chip')) setPop(null);
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [pop]);

  // ---- 끌어 옮기기(손잡이) — 칸(.inkbar-wrap) 안 비율로 ----
  const startDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const wrap = wrapRef.current, bar = barRef.current;
    if (!wrap || !bar || e.button !== 0) return;
    e.preventDefault();
    const wr = wrap.getBoundingClientRect(), br = bar.getBoundingClientRect();
    const offX = e.clientX - br.left, offY = e.clientY - br.top;
    const el = e.currentTarget;
    try { el.setPointerCapture(e.pointerId); } catch { /* 합성 이벤트 */ }
    setPop(null);
    const at = (ev: { clientX: number; clientY: number }) => {
      const rx = Math.max(1, wr.width - br.width), ry = Math.max(1, wr.height - br.height);
      return { fx: Math.min(1, Math.max(0, (ev.clientX - offX - wr.left) / rx)), fy: Math.min(1, Math.max(0, (ev.clientY - offY - wr.top) / ry)), rx, ry };
    };
    // 포인터 이동은 프레임마다 한 번만 반영한다(120Hz 포인터에서 다시 그리기 폭주 방지)
    let last = { fx: prefs.fx, fy: prefs.fy };
    const frame = frameScheduler(() => setDrag(last));
    const move = (ev: PointerEvent) => { const p = at(ev); last = { fx: p.fx, fy: p.fy }; frame.schedule(); };
    const up = (ev: PointerEvent) => {
      frame.cancel();
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      const p = at(ev);
      setDrag(null);
      writePrefs(prefsKey, Object.assign({}, prefs, snapInkBar(p.fx, p.fy, p.rx, p.ry)));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  // 키보드로도 옮긴다(손잡이에 초점 + 화살표, Shift = 크게) — 끝에 닿으면 그 가장자리에 붙는다
  const gripKey = (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 0.25 : 0.05;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const v = d[e.key];
    if (!v) return;
    e.preventDefault();
    const fx = Math.min(1, Math.max(0, prefs.fx + v[0])), fy = Math.min(1, Math.max(0, prefs.fy + v[1]));
    const side: Side = fx === 0 ? 'left' : fx === 1 ? 'right' : fy === 0 ? 'top' : fy === 1 ? 'bottom' : 'free';
    writePrefs(prefsKey, Object.assign({}, prefs, { fx, fy, side }));
  };

  const fx = drag ? drag.fx : prefs.fx, fy = drag ? drag.fy : prefs.fy;
  const vertical = !prefs.collapsed && (prefs.side === 'left' || prefs.side === 'right');
  // 말풍선·팝오버 방향: 세로면 칸 안쪽으로, 가로면 위쪽 절반에 있을 때 아래로
  const dir = vertical ? (prefs.side === 'left' ? 'right' : 'left') : fy < 0.5 ? 'below' : 'above';
  // left/top 비율 + 자기 크기만큼 되돌리기 = 칸 안 (칸 - 팔레트) 범위의 비율 자리. 크기가 바뀌어도 칸 밖으로 나가지 않는다.
  const barStyle = { left: fx * 100 + '%', top: fy * 100 + '%', transform: `translate(${-fx * 100}%, ${-fy * 100}%)` };
  const tipOf = (label: string, key?: string) => (key ? label + ' (' + key + ')' : label);

  if (prefs.collapsed) {
    const openLabel = writer ? '판서 도구 펼치기' : '내 필기 도구 펼치기';
    return (
      <div className={pager ? 'inkbar-wrap has-pager' : 'inkbar-wrap'} ref={wrapRef}>
        <div ref={barRef} className={'inkbar is-collapsed tip-' + dir} style={barStyle}>
          <button type="button" className="icon-btn tip ink-open" data-tip={openLabel} aria-label={openLabel} aria-expanded="false" onClick={() => setCollapsed(false)}>
            {TOOL_META.pen.icon}
            <span className="ink-dot" style={{ background: color }} aria-hidden="true"></span>
          </button>
        </div>
      </div>
    );
  }

  const toolBtn = (t: InkTool) => {
    const on = tool === t;
    const label = TOOL_META[t].label;
    return (
      <button key={t} type="button" className={on ? 'icon-btn tip is-on' : 'icon-btn tip'} data-tool={t} data-tip={tipOf(on ? label + ' · 다시 누르면 판서 끄기' : label, TOOL_META[t].key)}
        aria-label={label} aria-keyshortcuts={TOOL_META[t].key} aria-pressed={on} onClick={() => onTool(on ? null : t)}>
        {TOOL_META[t].icon}
      </button>
    );
  };
  const colorLabel = colorName(color);
  const isText = styleKey === 'text';
  const widthLabel = widthName(styleKey, width);
  const textIdx = Math.max(0, TEXT_SIZES.findIndex((t) => t.size === width));
  const range = styleKey === 'hl' ? HL_PX : PEN_PX;
  const px = isText ? 0 : sizeToPx(styleKey, width);
  // 칩 점 크기: 슬라이더 값에 비례(4–14px)
  const dot = isText ? 4 + textIdx * 3 : Math.round(4 + 10 * ((px - range.min) / (range.max - range.min)));
  const wName = isText ? '글자 크기' : '굵기';

  return (
    <div className={pager ? 'inkbar-wrap has-pager' : 'inkbar-wrap'} ref={wrapRef}>
      <div ref={barRef} role="toolbar" aria-label={writer ? '판서 도구' : '내 필기 도구'} aria-orientation={vertical ? 'vertical' : 'horizontal'}
        className={'inkbar tip-' + dir + (vertical ? ' is-v' : '') + (drag ? ' is-drag' : '')} style={barStyle}>
        <span className="ink-grip tip" role="button" tabIndex={0} data-tip="끌어서 옮기기 (가장자리에 붙어요)" aria-label="판서 도구 옮기기" onPointerDown={startDrag} onKeyDown={gripKey}>{GRIP}</span>
        <span className="ink-group">{tools.map(toolBtn)}</span>
        <span className="ink-sep" aria-hidden="true"></span>
        <span className="ink-group">
          <span className="ink-anchor">
            <button type="button" className="icon-btn tip ink-chip" data-tip={'색 · ' + colorLabel} aria-label={'색 고르기 · 지금 ' + colorLabel} aria-haspopup="dialog" aria-expanded={pop === 'color'} onClick={() => setPop(pop === 'color' ? null : 'color')}>
              <span className="ink-color" style={{ background: color }} aria-hidden="true"></span>
            </button>
            {pop === 'color' && (
              <ColorPopover dir={dir} styleKey={styleKey} color={color} width={width} recent={recent} onKeyDown={popKey}
                onPick={pickColor} onLive={liveColor} onRecent={(c) => onRecent?.(c)} onClose={() => closePop(true)} />
            )}
          </span>
          <span className="ink-anchor">
            <button type="button" className="icon-btn tip ink-chip" data-tip={wName + ' · ' + widthLabel} aria-label={wName + ' 고르기 · 지금 ' + widthLabel} aria-haspopup="dialog" aria-expanded={pop === 'width'} onClick={() => setPop(pop === 'width' ? null : 'width')}>
              <span className="ink-size-dot" style={{ width: dot, height: dot }} aria-hidden="true"></span>
            </button>
            {pop === 'width' && <WidthPopover dir={dir} styleKey={styleKey} color={color} width={width} onKeyDown={popKey} onWidth={pickWidth} />}
          </span>
        </span>
        <span className="ink-sep" aria-hidden="true"></span>
        <span className="ink-group">
          <button type="button" className="icon-btn tip" data-tip="실행 취소 (Ctrl/Cmd+Z)" aria-label="실행 취소" aria-keyshortcuts="Control+Z Meta+Z" disabled={!canUndo} onClick={undo}>{UNDO}</button>
          <button type="button" className="icon-btn tip" data-tip="다시 실행 (Shift+Ctrl/Cmd+Z)" aria-label="다시 실행" aria-keyshortcuts="Shift+Control+Z Shift+Meta+Z" disabled={!canRedo} onClick={redo}>{REDO}</button>
        </span>
        {writer && (
          <>
            <span className="ink-sep" aria-hidden="true"></span>
            <button type="button" className="icon-btn tip ink-danger" data-tip="이 쪽 판서 모두 지우기" aria-label="이 쪽 판서 모두 지우기" disabled={!hasInk} onClick={clearPage}>{TRASH}</button>
          </>
        )}
        {!writer && (
          <>
            <span className="ink-sep" aria-hidden="true"></span>
            <span className="ink-switches">
              <label className="ink-switch">
                <input type="checkbox" role="switch" className="switch" checked={showShared} onChange={(e) => onShowShared(e.target.checked)} />
                <span>강사 판서 보기</span>
              </label>
              <label className="ink-switch">
                <input type="checkbox" role="switch" className="switch" checked={follow} onChange={() => store.getState().toggleShare()} />
                <span>강사 따라가기</span>
              </label>
            </span>
          </>
        )}
        <button type="button" className="icon-btn tip ink-fold" data-tip="접기 (판서 끄기)" aria-label={writer ? '판서 도구 접기' : '내 필기 도구 접기'} aria-expanded="true" onClick={() => setCollapsed(true)}>{FOLD}</button>
      </div>
    </div>
  );
}
