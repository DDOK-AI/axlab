'use client';

// 판서 색·굵기 팝오버(InkToolbar 칩 아래) — 보이는 모습만. 고른 값·도구 전환·최근 색 기억은 부르는 쪽(InkToolbar → SlidesPane).
// - 색: 미리보기 · 기본 8색 · 최근 색(있을 때만) · 직접 고르기(색 선택기 + #RRGGBB 칸). 팝오버를 닫으면 사라지므로 입력 중이던 코드도 비워진다.
// - 굵기: 미리보기 · 빠른 굵기 셋 + 슬라이더(펜·형광펜) / S·M·L·XL(텍스트).
// - 라디오 무리마다 Tab 으로 들어갈 항목이 늘 하나(고른 것, 없으면 첫 항목 — 롤링 tabindex). id 는 useId(도구막대가 여럿이어도 겹치지 않게).
import { useId, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { HL_ALPHA } from '@/lib/ink/strokes';
import { HL_PX, PEN_PX, QUICK_SIZES, TEXT_SIZES, normalizeHex, pxToSize, sizeToPx, type InkStyleKey } from '@/lib/ink/tool-style';

/** 색(AXLAB 디자인 색 — 포인트 파랑·경고 빨강·성공 초록·글자 검정 — 과 판서용 몇 가지) */
export const INK_COLORS: readonly { c: string; label: string }[] = [
  { c: '#D93F21', label: '빨강' }, { c: '#2F5BEA', label: '파랑' }, { c: '#1E7B45', label: '초록' }, { c: '#16181D', label: '검정' },
  { c: '#F2B705', label: '노랑' }, { c: '#7C3AED', label: '보라' }, { c: '#1F3A5F', label: '남색' }, { c: '#FFFFFF', label: '흰색' },
];
export const isPresetColor = (c: string): boolean => INK_COLORS.some((x) => x.c === c);
/** 밝은 색(흰색·아주 옅은 색) — 밝은 미리보기 칸에서 안 보이니 칸을 어둡게, 동그라미는 테두리를 진하게. */
export function isLightColor(c: string): boolean {
  const h = normalizeHex(c);
  if (!h) return false;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 225;
}
/** 롤링 tabindex: 고른 항목, 없으면 첫 항목이 0. */
export const rovingIndex = (checked: readonly boolean[]): number => Math.max(0, checked.indexOf(true));

export function StylePreview({ k, color, size }: { k: InkStyleKey; color: string; size: number }) {
  const cls = 'ink-preview' + (isLightColor(color) ? ' is-dark' : '');
  if (k === 'text') {
    return (
      <span className={cls} aria-hidden="true">
        <span style={{ color, fontWeight: 600, fontSize: Math.round(15 * size) }}>가나 Aa</span>
      </span>
    );
  }
  const px = sizeToPx(k, size);
  return (
    <span className={cls} aria-hidden="true">
      {k === 'hl' && <span className="ink-preview-text">교안 글자</span>}
      <svg width="132" height="44" viewBox="0 0 132 44">
        <path d="M12 30 C 36 6, 60 6, 70 22 S 104 38, 120 14" fill="none" stroke={color} strokeWidth={Math.min(px, 30)} strokeLinecap="round" strokeLinejoin="round" opacity={k === 'hl' ? HL_ALPHA : 1} />
      </svg>
    </span>
  );
}

interface PopBase {
  dir: string;
  styleKey: InkStyleKey;
  color: string;
  width: number;
  onKeyDown(e: ReactKeyboardEvent<HTMLElement>): void;
}

export interface ColorPopoverProps extends PopBase {
  recent: readonly string[];
  /** 기본 색·최근 색을 눌렀다(팝오버를 닫는다). recentRow = 최근 색 줄에서 — 최근 색 맨 앞으로 */
  onPick(c: string, recentRow: boolean): void;
  /** 직접 고른 색(색 선택기를 끄는 동안 · #RRGGBB 확정) — 팝오버는 열어 둔다 */
  onLive(c: string): void;
  /** 직접 고른 색을 최근 색에 */
  onRecent(c: string): void;
  /** #RRGGBB 칸에서 Enter — 닫기 */
  onClose(): void;
  /** 시험용: 처음 #RRGGBB 칸 값 */
  initialHex?: string | null;
}

export function ColorPopover({ dir, styleKey, color, width, recent, onPick, onLive, onRecent, onClose, onKeyDown, initialHex = null }: ColorPopoverProps) {
  const id = useId();
  const [hexDraft, setHexDraft] = useState<string | null>(initialHex);
  const hexBad = hexDraft !== null && hexDraft.trim() !== '' && normalizeHex(hexDraft) === null;
  const applyHex = (close: boolean) => {
    const c = hexDraft === null ? null : normalizeHex(hexDraft);
    if (!c) return;
    setHexDraft(null);
    onLive(c);
    if (!isPresetColor(c)) onRecent(c);
    if (close) onClose();
  };
  const presetTab = rovingIndex(INK_COLORS.map((x) => x.c === color));
  const recentTab = rovingIndex(recent.map((c) => c === color));
  const swatch = (c: string, label: string, recentRow: boolean, tab: boolean) => (
    <button key={(recentRow ? 'r' : 'p') + c} type="button" role="radio" className={'ink-swatch' + (isLightColor(c) ? ' is-light' : '')} aria-label={label} title={label}
      aria-checked={color === c} tabIndex={tab ? 0 : -1} style={{ background: c, opacity: styleKey === 'hl' ? 0.55 : 1 }} onClick={() => onPick(c, recentRow)} />
  );
  return (
    <span className={'ink-pop pop-' + dir} role="dialog" aria-label="색 고르기" onKeyDown={onKeyDown}>
      <StylePreview k={styleKey} color={color} size={width} />
      <span className="ink-opts" role="radiogroup" aria-label="색">
        {INK_COLORS.map((x, i) => swatch(x.c, x.label, false, i === presetTab))}
      </span>
      {recent.length > 0 && (
        <>
          <span className="ink-pop-label" id={id + 'recent'}>최근 색</span>
          <span className="ink-opts" role="radiogroup" aria-labelledby={id + 'recent'}>
            {recent.map((c, i) => swatch(c, '최근 색 ' + c, true, i === recentTab))}
          </span>
        </>
      )}
      <span className="ink-pop-label">직접 고르기</span>
      <span className="ink-custom">
        <input type="color" className="ink-color-input" aria-label="색 직접 고르기" value={color.toLowerCase()}
          onChange={(e) => { setHexDraft(null); const c = normalizeHex(e.target.value); if (c) onLive(c); }}
          onBlur={(e) => { const c = normalizeHex(e.target.value); if (c && !isPresetColor(c)) onRecent(c); }} />
        <input type="text" className="ink-hex mono" aria-label="색 코드 (#RRGGBB)" spellCheck={false} maxLength={7} value={hexDraft ?? color}
          aria-invalid={hexBad} aria-describedby={hexBad ? id + 'err' : undefined}
          onChange={(e) => setHexDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyHex(true); } }}
          onBlur={() => applyHex(false)} />
      </span>
      {hexBad && <span className="ink-hex-err" id={id + 'err'} role="alert">#RRGGBB 형식으로 입력해요</span>}
    </span>
  );
}

export interface WidthPopoverProps extends PopBase {
  /** close = 빠른 굵기·글자 크기를 눌렀다(팝오버를 닫는다), 슬라이더는 false */
  onWidth(size: number, close: boolean): void;
}

export function WidthPopover({ dir, styleKey, color, width, onWidth, onKeyDown }: WidthPopoverProps) {
  const isText = styleKey === 'text';
  const name = isText ? '글자 크기' : '굵기';
  return (
    <span className={'ink-pop pop-' + dir} role="dialog" aria-label={name + ' 고르기'} onKeyDown={onKeyDown}>
      <StylePreview k={styleKey} color={color} size={width} />
      {isText ? (
        <span className="ink-opts ink-opts-text" role="radiogroup" aria-label="글자 크기">
          {TEXT_SIZES.map((t, i) => (
            <button key={t.label} type="button" role="radio" className="ink-size ink-size-text" aria-label={t.label + ' · ' + t.name} title={t.name} aria-checked={width === t.size}
              tabIndex={i === rovingIndex(TEXT_SIZES.map((x) => x.size === width)) ? 0 : -1} onClick={() => onWidth(t.size, true)}>
              {t.label}
            </button>
          ))}
        </span>
      ) : (
        <WidthSlider k={styleKey} width={width} onWidth={onWidth} />
      )}
    </span>
  );
}

function WidthSlider({ k, width, onWidth }: { k: Exclude<InkStyleKey, 'text'>; width: number; onWidth(size: number, close: boolean): void }) {
  const range = k === 'hl' ? HL_PX : PEN_PX;
  const px = sizeToPx(k, width);
  const tab = rovingIndex(QUICK_SIZES.map((q) => q.size === width));
  return (
    <>
      <span className="ink-opts" role="radiogroup" aria-label="굵기">
        {QUICK_SIZES.map((q, i) => (
          <button key={q.size} type="button" role="radio" className="ink-size" aria-label={q.label} title={q.label} aria-checked={width === q.size} tabIndex={i === tab ? 0 : -1} onClick={() => onWidth(q.size, true)}>
            <span style={{ width: 4 + i * 4, height: 4 + i * 4 }} />
          </button>
        ))}
      </span>
      <span className="ink-slider">
        <input type="range" min={range.min} max={range.max} step={range.step} value={px} aria-label="굵기 직접 맞추기" aria-valuetext={px + 'px'}
          onChange={(e) => onWidth(pxToSize(k, Number(e.target.value)), false)} />
        <output className="mono" aria-hidden="true">{px}px</output>
      </span>
    </>
  );
}
