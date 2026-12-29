import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import SlidesPane from '@/components/course/learn/SlidesPane';
import HtmlDeck from '@/components/course/learn/HtmlDeck';
import InkLayer, { inkEditing } from '@/components/course/learn/ink/InkLayer';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';
import type { InkTool } from '@/lib/ink/strokes';

// 학습 화면 판서 통합(실제 컴포넌트를 서버 렌더): 도구막대 구성(강사·학습자·보기만 스태프) ·
// HTML 교안 위 판서 층은 판서 도구를 골랐고 그 층에 쓸 수 있을 때만 pointer-events:auto, 아니면 none(교안 클릭·스크롤).

beforeEach(() => vi.stubGlobal('fetch', async () => Response.json({})));
afterEach(() => vi.unstubAllGlobals());

function make(role: 'staff' | 'student', canWrite: boolean): CourseStoreApi {
  const store = createCourseStore({
    viewerRole: role, initialTab: 'learn', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    slide: { id: 'd1', name: '교안.html', pages: 0, size: '1 KB', date: '11월 2일', kind: 'html', url: '/deck/d1/index.html' },
  });
  store.getState().patch({ inkCanWrite: canWrite });
  return store;
}
const Provider = CourseStoreProvider as (p: { store: CourseStoreApi; children?: ReactNode }) => ReactNode;
const wrap = (store: CourseStoreApi, el: ReactNode) => (store.getInitialState = store.getState, renderToString(createElement(Provider, { store }, el)));
const pane = (store: CourseStoreApi) => wrap(store, createElement(SlidesPane, { style: {} }));
const tools = (html: string) => [...html.matchAll(/data-tool="([a-z]+)"/g)].map((m) => m[1]);
const layerStyle = (html: string) => /class="ink-layer" style="([^"]*)"/.exec(html)?.[1] ?? null;

test('공유 판서 작성자: 손잡이 · 선택·펜·형광펜·직선·네모·텍스트·지우개(단축키) · 색·굵기 칩 · 실행 취소/다시 · 이 쪽 판서 지우기 · 접기', () => {
  const html = pane(make('staff', true));
  expect(html).toContain('aria-label="판서 도구"');
  expect(html).toContain('aria-orientation="horizontal"');
  expect(tools(html)).toEqual(['select', 'pen', 'hl', 'line', 'rect', 'text', 'eraser']);
  expect([...html.matchAll(/aria-keyshortcuts="([A-Z])"/g)].map((m) => m[1]).join('')).toBe('VPHLRTE');
  // 처음엔 도구 없음(교안 조작) — 눌린 도구가 없다
  expect(html).not.toContain('aria-pressed="true"');
  for (const l of ['판서 도구 옮기기', '색 고르기 · 지금 빨강', '굵기 고르기 · 지금 보통', '실행 취소', '다시 실행', '이 쪽 판서 모두 지우기', '판서 도구 접기']) expect(html).toContain('aria-label="' + l + '"');
  // 색·굵기는 팝오버(처음엔 닫힘) · 기록이 없으니 실행 취소·다시는 꺼져 있다
  expect(html).not.toContain('ink-swatch');
  expect(html).toMatch(/aria-label="실행 취소"[^>]*disabled=""/);
  expect(html).not.toContain('강사 판서 보기');
  // 기본 자리: 위 가운데
  expect(html).toMatch(/class="inkbar tip-below" style="left:50%;top:0%;transform:translate\(-50%, 0%\)"/);
});

test('학습자: 내 필기 도구(펜·형광펜·텍스트·지우개) + 색·굵기 + 강사 판서 보기·강사 따라가기 스위치(처음 켬) — 지우기·도형·선택 없음', () => {
  const html = pane(make('student', false));
  expect(html).toContain('aria-label="내 필기 도구"');
  expect(tools(html)).toEqual(['pen', 'hl', 'text', 'eraser']);
  expect(html).not.toContain('이 쪽 판서 모두 지우기');
  // 내 필기도 도구마다 색·굵기를 고른다(2026-11-02)
  expect(html).toContain('aria-label="굵기 고르기 · 지금 보통"');
  expect(html).toMatch(/<input type="checkbox" role="switch" class="switch" checked=""\/><span>강사 판서 보기<\/span>/);
  expect(html).toMatch(/<input type="checkbox" role="switch" class="switch" checked=""\/><span>강사 따라가기<\/span>/);
});

test('공유 판서를 못 쓰는 스태프(퀴즈 권한 보조강사)는 도구막대 없이 보기만', () => {
  const html = pane(make('staff', false));
  expect(html).not.toContain('role="toolbar"');
    expect(layerStyle(html)).toContain('pointer-events:none');
});

test('HTML 교안: iframe 위 판서 층은 도구가 없으면 pointer-events:none — 처음 화면은 교안 조작', () => {
  for (const [role, w] of [['staff', true], ['student', false]] as const) {
    const html = pane(make(role, w));
    expect(html).toMatch(/<iframe[^>]*sandbox="allow-scripts allow-popups allow-forms"/);
    // 판서 층은 iframe 과 같은 쪽 틀(.page) 안, iframe 뒤에 겹친다
    expect(html).toMatch(/<article class="page" style="position:relative;[^"]*"[^>]*><iframe[^>]*><\/iframe><div class="ink-layer"/);
    expect(layerStyle(html)).toContain('pointer-events:none');
    expect(html).not.toContain('<textarea'); // 편집 캔버스(InkCanvas)도 없다
  }
});

test('판서 층 포인터 가로채기: 도구를 골랐고 그 층에 쓸 수 있을 때만', () => {
  const deck = (store: CourseStoreApi, tool: InkTool | null, layer: 'shared' | 'mine') => layerStyle(wrap(store, createElement(HtmlDeck, {
    url: '/deck/d1/index.html', page: 1, synced: false, zoom: 1, ratio: [16, 9], label: '교안', onState() {}, onPrev() {}, onNext() {},
  }, createElement(InkLayer, { aspect: 9 / 16, tool, color: '#e02424', layer }))));
  const writer = make('staff', true);
  const learner = make('student', false);
  expect(deck(writer, 'pen', 'shared')).toContain('pointer-events:auto');
  expect(deck(writer, null, 'shared')).toContain('pointer-events:none');
  expect(deck(learner, 'pen', 'mine')).toContain('pointer-events:auto');
  expect(deck(learner, 'pen', 'shared')).toContain('pointer-events:none'); // 학습자는 공유 층에 못 쓴다
  expect(deck(learner, null, 'mine')).toContain('pointer-events:none');
  expect([inkEditing(null, 'mine', true), inkEditing('select', 'shared', true), inkEditing('eraser', 'shared', false), inkEditing('hl', 'mine', false)])
    .toEqual([false, true, false, true]);
});

test('팔레트 자리: 저장값 읽기(틀리면 기본) · 가장자리 붙이기(왼쪽·오른쪽 = 세로, 위·아래 = 가로)', async () => {
  const { parseInkBarPrefs, snapInkBar, INK_BAR_DEFAULT } = await import('@/components/course/learn/ink/InkToolbar');
  expect(parseInkBarPrefs(null)).toEqual(INK_BAR_DEFAULT);
  expect(parseInkBarPrefs('{bad')).toEqual(INK_BAR_DEFAULT);
  expect(parseInkBarPrefs('{"fx":"x","fy":0}')).toEqual(INK_BAR_DEFAULT);
  expect(parseInkBarPrefs('{"fx":2,"fy":-1,"side":"left","collapsed":true}')).toEqual({ fx: 1, fy: 0, side: 'left', collapsed: true });
  expect(parseInkBarPrefs('{"fx":0.3,"fy":0.4,"side":"nope"}')).toEqual({ fx: 0.3, fy: 0.4, side: 'free', collapsed: false });
  // 칸 범위 가로 600px·세로 400px
  expect(snapInkBar(0.02, 0.5, 600, 400)).toEqual({ fx: 0, fy: 0.5, side: 'left' });
  expect(snapInkBar(0.97, 0.5, 600, 400)).toEqual({ fx: 1, fy: 0.5, side: 'right' });
  expect(snapInkBar(0.5, 0.05, 600, 400)).toEqual({ fx: 0.5, fy: 0, side: 'top' });
  expect(snapInkBar(0.5, 0.96, 600, 400)).toEqual({ fx: 0.5, fy: 1, side: 'bottom' });
  expect(snapInkBar(0.4, 0.5, 600, 400)).toEqual({ fx: 0.4, fy: 0.5, side: 'free' });
  // 모서리: 더 가까운 쪽 — 왼쪽 6px·위 20px → 왼쪽(세로)
  expect(snapInkBar(0.01, 0.05, 600, 400)).toEqual({ fx: 0, fy: 0.05, side: 'left' });
});

test('판서 단축키 범위: 키 자리(e.code)로 — 한글 입력 상태에서도 · 글 쓰는 칸·모달/팝오버·조합 중·접힘이면 무시', async () => {
  const { inkShortcut, isTypingTarget, WRITER_TOOLS, NOTE_TOOLS } = await import('@/components/course/learn/ink/InkToolbar');
  const base = { key: '', code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, isComposing: false, target: null as EventTarget | null };
  const writer = { blocked: false, collapsed: false, tools: WRITER_TOOLS };
  const k = (o: Partial<typeof base>, s = writer) => inkShortcut({ ...base, ...o }, s);
  const body = { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget;
  // 한글 두벌식: P 자리 = 'ㅔ', E 자리 = 'ㄷ', Z 자리 = 'ㅋ'
  expect(k({ key: 'ㅔ', code: 'KeyP', target: body })).toEqual({ kind: 'tool', tool: 'pen' });
  expect(k({ key: 'ㄷ', code: 'KeyE' })).toEqual({ kind: 'tool', tool: 'eraser' });
  expect(k({ key: 'v', code: 'KeyV' })).toEqual({ kind: 'tool', tool: 'select' });
  expect(k({ key: 'ㅋ', code: 'KeyZ', metaKey: true })).toEqual({ kind: 'undo' });
  expect(k({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true })).toEqual({ kind: 'redo' });
  expect(k({ key: 'Escape', code: 'Escape' })).toEqual({ kind: 'escape' });
  // 학습자 도구에 없는 키(직선·선택)는 무시
  expect(k({ key: 'l', code: 'KeyL' }, { ...writer, tools: NOTE_TOOLS })).toBeNull();
  expect(k({ key: 'v', code: 'KeyV' }, { ...writer, tools: NOTE_TOOLS })).toBeNull();
  // 글 쓰는 칸: textarea·select·텍스트 input·contenteditable — 체크 상자(스위치)·라디오·단추는 아님
  const typing = [{ tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { tagName: 'INPUT', type: 'text' }, { tagName: 'INPUT', type: '' }, { tagName: 'INPUT', type: 'search' }, { tagName: 'DIV', isContentEditable: true }];
  const notTyping = [{ tagName: 'INPUT', type: 'checkbox' }, { tagName: 'INPUT', type: 'radio' }, { tagName: 'BUTTON' }, { tagName: 'DIV', isContentEditable: false }, null];
  for (const t of typing) {
    expect(isTypingTarget(t as unknown as EventTarget)).toBe(true);
    expect(k({ key: 'p', code: 'KeyP', target: t as unknown as EventTarget })).toBeNull();
    expect(k({ key: 'z', code: 'KeyZ', ctrlKey: true, target: t as unknown as EventTarget })).toBeNull(); // 입력 칸의 실행 취소는 그 칸 몫
  }
  for (const t of notTyping) expect(k({ key: 'Escape', code: 'Escape', target: t as unknown as EventTarget })).toEqual({ kind: 'escape' });
  // 모달·팝오버 열림 · IME 조합 중 · 이미 처리됨 · Alt · 접힘(도구 키만)
  expect(k({ key: 'Escape', code: 'Escape' }, { ...writer, blocked: true })).toBeNull();
  expect(k({ key: 'z', code: 'KeyZ', ctrlKey: true }, { ...writer, blocked: true })).toBeNull();
  expect(k({ key: 'p', code: 'KeyP', isComposing: true })).toBeNull();
  expect(k({ key: 'p', code: 'KeyP', defaultPrevented: true })).toBeNull();
  expect(k({ key: 'p', code: 'KeyP', altKey: true })).toBeNull();
  expect(k({ key: 'p', code: 'KeyP' }, { ...writer, collapsed: true })).toBeNull();
  expect(k({ key: 'z', code: 'KeyZ', ctrlKey: true }, { ...writer, collapsed: true })).toEqual({ kind: 'undo' });
  expect(k({ key: 'P', code: 'KeyP', shiftKey: true })).toBeNull();
});

test('모달이 열려 있으면(확인 창·설정·미리보기 등) 판서 Esc·실행 취소를 쓰지 않는다', async () => {
  const { courseModalOpen } = await import('@/components/course/learn/ink/InkToolbar');
  const store = make('staff', true);
  expect(courseModalOpen(store.getState())).toBe(false);
  store.getState().patch({ prefsOpen: true });
  expect(courseModalOpen(store.getState())).toBe(true);
  store.getState().patch({ prefsOpen: false });
  store.getState().askThen({ title: 't', run() {} });
  expect(courseModalOpen(store.getState())).toBe(true);
});

test('한 프레임 그리기(frameScheduler): 한 프레임에 한 번 · 취소(언마운트) 뒤 다시 걸 수 있다(StrictMode 다시 마운트)', async () => {
  const { frameScheduler } = await import('@/lib/ink/frame');
  let next = 1;
  const pending = new Map<number, () => void>();
  const raf = (cb: () => void) => { pending.set(next, cb); return next++; };
  const caf = (id: number) => { pending.delete(id); };
  const flushFrames = () => { const cbs = [...pending.values()]; pending.clear(); cbs.forEach((cb) => cb()); };
  let runs = 0;
  const f = frameScheduler(() => runs++, raf, caf);
  f.schedule(); f.schedule(); f.schedule();
  expect(pending.size).toBe(1);
  flushFrames();
  expect(runs).toBe(1);
  // 걸린 상태에서 언마운트(cancel) → 다시 마운트해 schedule — 다시 걸려야 한다
  f.schedule();
  f.cancel();
  expect(pending.size).toBe(0);
  f.schedule();
  expect(pending.size).toBe(1);
  flushFrames();
  expect(runs).toBe(2);
});

test('판서 캔버스는 크기를 재기 전에도 층 전체를 덮는다(width·height 100%) — 도구 고른 직후 획이 기본 300×150 상자로 잡히지 않게(QA 2026-11-02)', async () => {
  const { InkCanvas } = await import('@/components/course/learn/ink/InkCanvas');
  const html = renderToString(createElement(InkCanvas, { strokes: [], tool: 'pen', color: '#112233', aspect: 0.5625, onCommit: () => {} }));
  const canvases = [...html.matchAll(/<canvas[^>]*style="([^"]*)"/g)].map((m) => m[1]);
  expect(canvases).toHaveLength(2);
  for (const st of canvases) expect(st).toMatch(/width:100%;height:100%/);
});
