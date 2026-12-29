import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  HL_PX, INK_RECENT_MAX, INK_STYLE_DEFAULT, PEN_PX, TEXT_SIZES, clampSize, inkStyleStorageKey, loadInkStyles, normalizeHex,
  parseInkStyles, pushRecent, pxToSize, saveInkStyles, sizeToPx, styleKeyOf, toolForStyle,
} from '@/lib/ink/tool-style';
import { colorName, widthName } from '@/components/course/learn/ink/InkToolbar';
import { ColorPopover, WidthPopover, isLightColor, rovingIndex } from '@/components/course/learn/ink/InkStylePopovers';
import { validateStroke } from '@/server/ink';

// 도구별 색·굵기: 도구 → 설정 묶음 · 색 코드 검증 · px ↔ 배율 · 최근 색 · 기억(깨진 값·막힌 저장소) · 서버 범위 안.

afterEach(() => vi.unstubAllGlobals());

describe('styleKeyOf', () => {
  it('직선·네모는 펜 설정을 같이 쓰고, 지우개·선택·없음은 null', () => {
    expect(['pen', 'line', 'rect', 'hl', 'text'].map((t) => styleKeyOf(t as never))).toEqual(['pen', 'pen', 'pen', 'hl', 'text']);
    expect(styleKeyOf('eraser')).toBeNull();
    expect(styleKeyOf('select')).toBeNull();
    expect(styleKeyOf(null)).toBeNull();
  });
});

describe('toolForStyle', () => {
  it('지우개·선택 중에 색·굵기를 고치면 그 설정의 도구로(형광펜 설정이면 형광펜)', () => {
    expect(toolForStyle('pen')).toBe('pen');
    expect(toolForStyle('hl')).toBe('hl');
    expect(toolForStyle('text')).toBe('text');
    for (const t of ['pen', 'hl', 'text'] as const) expect(styleKeyOf(toolForStyle(t))).toBe(t);
  });
});

describe('normalizeHex', () => {
  it.each([
    ['#abcdef', '#ABCDEF'], ['abcdef', '#ABCDEF'], ['#abc', '#AABBCC'], [' 0f0 ', '#00FF00'],
  ])('%s → %s', (a, b) => expect(normalizeHex(a)).toBe(b));
  it.each(['#abcd', '#abcdef00', 'red', '#ggg000', '', 12])('%s 는 거부(알파·이름 색 없음)', (v) => expect(normalizeHex(v)).toBeNull());
});

describe('굵기 px ↔ 배율', () => {
  it('펜 1–24px, 형광펜 8–48px 범위로 자르고 왕복한다', () => {
    expect(sizeToPx('pen', 1)).toBe(3.4);
    expect(sizeToPx('hl', 1)).toBe(22);
    expect(sizeToPx('pen', pxToSize('pen', 12))).toBeCloseTo(12, 1);
    expect(sizeToPx('pen', pxToSize('pen', 0))).toBeCloseTo(PEN_PX.min, 1);
    expect(sizeToPx('hl', pxToSize('hl', 100))).toBeCloseTo(HL_PX.max, 1);
  });
  it('clampSize: 텍스트는 가장 가까운 S·M·L·XL, 숫자가 아니면 기본', () => {
    expect(clampSize('text', 1.3)).toBe(1.4);
    expect(clampSize('text', 9)).toBe(2);
    expect(clampSize('pen', 'x')).toBe(1);
    expect(clampSize('hl', 0.01)).toBeCloseTo(HL_PX.min / 22);
  });
  it('서버 검증 범위(size 0.1..10) 안: 슬라이더 양 끝과 텍스트 크기 모두 저장된다', () => {
    const sizes = [pxToSize('pen', PEN_PX.min), pxToSize('pen', PEN_PX.max), pxToSize('hl', HL_PX.min), pxToSize('hl', HL_PX.max)];
    for (const size of sizes) expect(() => validateStroke({ tool: 'pen', kind: 'path', color: '#123ABC', pts: [[0.1, 0.1]], size })).not.toThrow();
    for (const t of TEXT_SIZES) expect(() => validateStroke({ tool: 'text', kind: 'text', color: '#123ABC', pts: [[0.1, 0.1]], text: 'a', size: t.size })).not.toThrow();
    // 직접 고른 색도 서버가 받는 모양(#RRGGBB)
    expect(() => validateStroke({ tool: 'pen', kind: 'path', color: normalizeHex('#a1b'), pts: [[0.1, 0.1]] })).not.toThrow();
  });
});

describe('최근 색', () => {
  it('앞에 넣고, 같은 색은 앞으로, 최대 6개, 잘못된 값은 무시', () => {
    let l: string[] = [];
    for (const c of ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777']) l = pushRecent(l, c);
    expect(l).toHaveLength(INK_RECENT_MAX);
    expect(l[0]).toBe('#777777');
    expect(pushRecent(l, '#333333')[0]).toBe('#333333');
    expect(pushRecent(l, '#333333')).toHaveLength(INK_RECENT_MAX);
    expect(pushRecent(l, 'nope')).toEqual(l);
  });
});

describe('기억(localStorage)', () => {
  it('깨진 값·범위 밖 값은 그 칸만 기본값', () => {
    expect(parseInkStyles(null)).toEqual(INK_STYLE_DEFAULT);
    expect(parseInkStyles('{')).toEqual(INK_STYLE_DEFAULT);
    const s = parseInkStyles(JSON.stringify({ pen: { color: '#00ff00', size: 99 }, hl: { color: 'nope' }, text: 3, recent: ['#abc', 'x', '#ABC', '#000000'] }));
    expect(s.pen).toEqual({ color: '#00FF00', size: 24 / 3.4 });
    expect(s.hl).toEqual({ color: INK_STYLE_DEFAULT.hl.color, size: 1 });
    expect(s.text).toEqual(INK_STYLE_DEFAULT.text);
    expect(s.recent).toEqual(['#AABBCC', '#000000']);
  });
  it('사람마다 열쇠가 다르고, 저장소가 막혀도 던지지 않는다', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) } });
    saveInkStyles('u1', { ...INK_STYLE_DEFAULT, pen: { color: '#123456', size: 2 } });
    expect(loadInkStyles('u1').pen).toEqual({ color: '#123456', size: 2 });
    expect(loadInkStyles('u2')).toEqual(INK_STYLE_DEFAULT);
    expect(inkStyleStorageKey('')).toBe('axlab.inkstyle.anon');
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } } });
    expect(loadInkStyles('u1')).toEqual(INK_STYLE_DEFAULT);
    expect(() => saveInkStyles('u1', INK_STYLE_DEFAULT)).not.toThrow();
  });
});

describe('칩 이름', () => {
  it('색: 기본 색은 이름, 직접 고른 색은 코드 · 굵기: 빠른 굵기 이름 또는 px, 텍스트는 S·M·L·XL', () => {
    expect(colorName('#D93F21')).toBe('빨강');
    expect(colorName('#123456')).toBe('#123456');
    expect(widthName('pen', 1)).toBe('보통');
    expect(widthName('pen', pxToSize('pen', 12))).toBe('12px');
    expect(widthName('hl', pxToSize('hl', 30))).toBe('30px');
    expect(widthName('text', 2)).toBe('XL');
  });

});

// 열린 팝오버(실제 컴포넌트를 서버 렌더) — 슬라이더·색 코드 오류·최근 색·접근성
const noop = () => {};
const colorPop = (p: Partial<Parameters<typeof ColorPopover>[0]> = {}) =>
  renderToString(createElement(ColorPopover, { dir: 'below', styleKey: 'pen', color: '#D93F21', width: 1, recent: [], onKeyDown: noop, onPick: noop, onLive: noop, onRecent: noop, onClose: noop, ...p }));
const widthPop = (styleKey: 'pen' | 'hl' | 'text', width: number) =>
  renderToString(createElement(WidthPopover, { dir: 'below', styleKey, color: '#D93F21', width, onKeyDown: noop, onWidth: noop }));
const tabbable = (html: string) => [...html.matchAll(/role="radio"[^>]*aria-label="([^"]+)"[^>]*tabindex="0"/g)].map((m) => m[1]);

describe('색 팝오버', () => {
  it('기본 8색 · 최근 색 줄(있을 때) · 직접 고르기(색 선택기 + #RRGGBB 칸)', () => {
    const html = colorPop({ recent: ['#11AA99', '#123456'], color: '#11AA99' });
    expect((html.match(/class="ink-swatch/g) ?? []).length).toBe(10);
    expect(html).toContain('최근 색');
    expect(html).toContain('aria-label="최근 색 #11AA99"');
    expect(html).toContain('type="color"');
    expect(html).toContain('aria-label="색 코드 (#RRGGBB)"');
    expect(colorPop()).not.toContain('최근 색');
  });
  it('잘못된 색 코드: aria-invalid + 안내(role=alert)가 그 칸을 가리킨다', () => {
    const html = colorPop({ initialHex: '#12' });
    expect(html).toContain('aria-invalid="true"');
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`id="${id}" role="alert">#RRGGBB 형식으로 입력해요`);
    expect(colorPop({ initialHex: '#1a9' })).not.toContain('role="alert"');
  });
  it('롤링 tabindex: 고른 색이 어느 줄에도 없으면(직접 고른 색) 줄마다 첫 항목이 Tab 으로 들어간다', () => {
    expect(tabbable(colorPop({ color: '#2F5BEA' }))).toEqual(['파랑']);
    expect(tabbable(colorPop({ color: '#ABCDEF', recent: ['#111111', '#222222'] }))).toEqual(['빨강', '최근 색 #111111']);
    expect(rovingIndex([false, false])).toBe(0);
  });
  it('흰색 동그라미는 테두리 강조, 흰색 미리보기는 어두운 칸 · id 는 팝오버마다 다르다', () => {
    expect(colorPop()).toMatch(/class="ink-swatch is-light"[^>]*aria-label="흰색"/);
    expect(colorPop({ color: '#FFFFFF' })).toContain('class="ink-preview is-dark"');
    expect(isLightColor('#F2B705')).toBe(false);
    const a = /aria-describedby="([^"]+)"/.exec(colorPop({ initialHex: 'x' }))?.[1];
    const both = renderToString(createElement('div', null,
      createElement(ColorPopover, { dir: 'below', styleKey: 'pen', color: '#000000', width: 1, recent: ['#111111'], onKeyDown: noop, onPick: noop, onLive: noop, onRecent: noop, onClose: noop, initialHex: 'x' }),
      createElement(ColorPopover, { dir: 'below', styleKey: 'pen', color: '#000000', width: 1, recent: ['#111111'], onKeyDown: noop, onPick: noop, onLive: noop, onRecent: noop, onClose: noop, initialHex: 'x' })));
    const ids = [...both.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(a).toBeTruthy();
  });
  it('형광펜이면 색 동그라미가 반투명, 미리보기는 글자 위 반투명 띠', () => {
    const html = colorPop({ styleKey: 'hl', color: '#F2B705' });
    expect(html).toContain('opacity:0.55');
    expect(html).toContain('교안 글자');
    expect(html).toContain('opacity="0.3"');
  });
});

describe('굵기 팝오버', () => {
  it('펜: 빠른 굵기 셋 + 슬라이더 1–24px(aria-valuetext) · 지금 값', () => {
    const html = widthPop('pen', pxToSize('pen', 9));
    expect(html).toContain('type="range" min="1" max="24" step="0.5" aria-label="굵기 직접 맞추기" aria-valuetext="9px" value="9"');
    expect(html).toContain('>9<!-- -->px</output>');
    // 빠른 굵기와 다르면 첫 항목이 Tab 대상
    expect(tabbable(html)).toEqual(['가늘게']);
  });
  it('형광펜 8–48px, 텍스트는 S·M·L·XL(슬라이더 없음)', () => {
    expect(widthPop('hl', 1)).toMatch(/min="8" max="48"[^>]*aria-valuetext="22px" value="22"/);
    const t = widthPop('text', 1.4);
    expect(t).not.toContain('type="range"');
    expect([...t.matchAll(/aria-label="([A-Z]+) · /g)].map((m) => m[1])).toEqual(['S', 'M', 'L', 'XL']);
    expect(tabbable(t)).toEqual(['L · 크게']);
  });
});
