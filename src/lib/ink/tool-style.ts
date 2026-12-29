// 판서 도구별 색·굵기(펜 · 형광펜 · 텍스트 — 직선·네모는 펜 설정을 같이 쓴다). 순수 로직(DOM 없음) + 이 브라우저 기억(localStorage).
// - 저장·전송 모양은 그대로: 색은 '#RRGGBB'(서버 COLOR_RE), 굵기는 획의 size 배율(서버 0.1..10) — 새 칸 없음.
// - 슬라이더 값은 "폭 1000px 쪽에서의 px"(정규화 단위): 펜 1–24, 형광펜 8–48. size = px / 기본 굵기(PEN_WIDTH·HL_WIDTH).
// - 텍스트는 크기 S·M·L·XL(글자 크기 배율).
// - 기억: 사람마다(서버 사용자 id) 한 열쇠 — 'axlab.inkstyle.<id>' = { pen, hl, text, recent }. 저장소가 막혀도(사생활 보호 창) 지금 화면은 된다.
import { HL_WIDTH, PEN_WIDTH, type InkTool } from './strokes';

export type InkStyleKey = 'pen' | 'hl' | 'text';
export interface InkStyle {
  color: string;
  /** 획 size 배율 */
  size: number;
}
export interface InkStyles {
  pen: InkStyle;
  hl: InkStyle;
  text: InkStyle;
  /** 최근에 직접 고른 색(앞이 최신, 최대 INK_RECENT_MAX) */
  recent: string[];
}

/** 도구 → 설정 묶음. 지우개·선택은 색·굵기가 없다(null). */
export function styleKeyOf(tool: InkTool | null): InkStyleKey | null {
  if (tool === 'pen' || tool === 'line' || tool === 'rect') return 'pen';
  if (tool === 'hl') return 'hl';
  if (tool === 'text') return 'text';
  return null;
}

/** 설정 묶음 → 그 설정을 쓰는 도구(지우개·선택 중에 색·굵기를 고치면 이 도구로 바꾼다). */
export function toolForStyle(key: InkStyleKey): InkTool {
  return key === 'hl' ? 'hl' : key === 'text' ? 'text' : 'pen';
}

export const INK_RECENT_MAX = 6;
/** 슬라이더 범위(px — 폭 1000px 기준). */
export const PEN_PX = { min: 1, max: 24, step: 0.5 } as const;
export const HL_PX = { min: 8, max: 48, step: 1 } as const;
/** 빠른 굵기 세 개(배율) — 예전 굵기 칩 값 그대로. */
export const QUICK_SIZES: readonly { size: number; label: string }[] = [{ size: 0.6, label: '가늘게' }, { size: 1, label: '보통' }, { size: 1.8, label: '굵게' }];
/** 텍스트 크기(배율). M = 예전 기본. */
export const TEXT_SIZES: readonly { size: number; label: string; name: string }[] = [
  { size: 0.75, label: 'S', name: '작게' }, { size: 1, label: 'M', name: '보통' }, { size: 1.4, label: 'L', name: '크게' }, { size: 2, label: 'XL', name: '아주 크게' },
];

export const INK_STYLE_DEFAULT: InkStyles = {
  pen: { color: '#D93F21', size: 1 },
  hl: { color: '#F2B705', size: 1 },
  text: { color: '#D93F21', size: 1 },
  recent: [],
};

const HEX6 = /^#?([0-9a-fA-F]{6})$/;
const HEX3 = /^#?([0-9a-fA-F]{3})$/;
/** '#abc'·'abc'·'#aabbcc'·'aabbcc' → '#AABBCC'. 알파·이름 색·그 밖은 null(서버는 #RRGGBB 만 받는다). */
export function normalizeHex(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const v = input.trim();
  const m6 = HEX6.exec(v);
  if (m6) return '#' + m6[1].toUpperCase();
  const m3 = HEX3.exec(v);
  if (m3) return '#' + m3[1].split('').map((c) => c + c).join('').toUpperCase();
  return null;
}

/** 굵기 배율 ↔ 슬라이더 px. */
export const basePx = (key: Exclude<InkStyleKey, 'text'>): number => (key === 'hl' ? HL_WIDTH : PEN_WIDTH);
export const sizeToPx = (key: Exclude<InkStyleKey, 'text'>, size: number): number => Math.round(size * basePx(key) * 10) / 10;
export function pxToSize(key: Exclude<InkStyleKey, 'text'>, px: number): number {
  const r = key === 'hl' ? HL_PX : PEN_PX;
  const p = Math.min(r.max, Math.max(r.min, px));
  return Math.round((p / basePx(key)) * 1000) / 1000;
}
/** 배율을 그 도구의 허용 범위로(펜·형광펜은 슬라이더 범위, 텍스트는 가장 가까운 크기). */
export function clampSize(key: InkStyleKey, size: unknown): number {
  const fallback = INK_STYLE_DEFAULT[key].size;
  if (typeof size !== 'number' || !Number.isFinite(size)) return fallback;
  if (key === 'text') {
    let best = TEXT_SIZES[0].size;
    for (const t of TEXT_SIZES) if (Math.abs(t.size - size) < Math.abs(best - size)) best = t.size;
    return best;
  }
  const r = key === 'hl' ? HL_PX : PEN_PX;
  const b = basePx(key);
  return Math.min(r.max / b, Math.max(r.min / b, size));
}

/** 최근 색 앞에 넣기(같은 색은 앞으로, 최대 6개). */
export function pushRecent(list: readonly string[], color: string): string[] {
  const c = normalizeHex(color);
  if (!c) return list.slice(0, INK_RECENT_MAX);
  return [c, ...list.filter((x) => x !== c)].slice(0, INK_RECENT_MAX);
}

/** 저장된 값 읽기 — 깨졌거나 범위 밖이면 그 칸만 기본값. */
export function parseInkStyles(raw: string | null): InkStyles {
  let o: Record<string, unknown> | null = null;
  try { o = raw ? (JSON.parse(raw) as Record<string, unknown>) : null; } catch { o = null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return INK_STYLE_DEFAULT;
  const one = (key: InkStyleKey): InkStyle => {
    const v = o![key] as Partial<InkStyle> | undefined;
    if (!v || typeof v !== 'object') return INK_STYLE_DEFAULT[key];
    return { color: normalizeHex(v.color) ?? INK_STYLE_DEFAULT[key].color, size: clampSize(key, v.size) };
  };
  const recent = Array.isArray(o.recent)
    ? o.recent.map(normalizeHex).filter((c, i, a): c is string => !!c && a.indexOf(c) === i).slice(0, INK_RECENT_MAX)
    : [];
  return { pen: one('pen'), hl: one('hl'), text: one('text'), recent };
}

export const inkStyleStorageKey = (userId: string): string => 'axlab.inkstyle.' + (userId || 'anon');

/** 이 브라우저에서 읽기(막히면 기본값). */
export function loadInkStyles(userId: string): InkStyles {
  try {
    return parseInkStyles(window.localStorage.getItem(inkStyleStorageKey(userId)));
  } catch {
    return INK_STYLE_DEFAULT;
  }
}
/** 이 브라우저에 쓰기(막히면 조용히 — 지금 화면은 그대로). */
export function saveInkStyles(userId: string, s: InkStyles): void {
  try {
    window.localStorage.setItem(inkStyleStorageKey(userId), JSON.stringify(s));
  } catch {
    // 기억 못 해도 지금 화면은 그대로
  }
}
