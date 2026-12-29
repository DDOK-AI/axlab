import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ChatAck, ChatHandlers } from '@/lib/socket-client';

// 판서 실행 취소/다시(쪽·층마다): add·erase·replace·clear 를 같은 소켓 동작(ink:stroke 같은 id · ink:erase · ink:clear)으로 되돌린다.
// 학습자 "강사 따라가기" 켬/끔(toggleShare) — 켤 때 강사 쪽을 알면 그 쪽으로.
type Sent = { event: string; body: Record<string, unknown> };
let sent: Sent[];
let handlers: ChatHandlers;
let replies: Record<string, (body: Record<string, unknown>) => ChatAck>;
vi.mock('@/lib/socket-client', () => ({
  connectChat: (h: ChatHandlers) => {
    handlers = h;
    return {
      send: async (event: string, body: Record<string, unknown>) => {
        sent.push({ event, body });
        return (replies[event] ?? (() => ({ ok: true })))(body);
      },
      live: () => {},
      close: () => {},
    };
  },
}));
const { createCourseStore } = await import('@/lib/course/store');
const { inkHistOf } = await import('@/lib/course/actions/ink');

beforeEach(() => {
  sent = [];
  // 서버는 저장한(검증한) 획을 돌려준다
  replies = { 'ink:stroke': (b) => ({ ok: true, stroke: b.stroke }) };
  vi.stubGlobal('fetch', async (url: string) => {
    const page = Number(new URL(url, 'http://x').searchParams.get('page'));
    return Response.json({ deckFileId: 'd1', page, shared: [], mine: [] });
  });
});
afterEach(() => vi.unstubAllGlobals());

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flush = async () => {
  for (let i = 0; i < 5; i++) await wait(0);
};
const pen = (x = 0.1) => ({ tool: 'pen' as const, kind: 'path' as const, color: '#112233', size: 1, pts: [[x, 0.1], [x + 0.1, 0.2]] as [number, number][] });
const text = (t: string) => ({ tool: 'text' as const, kind: 'text' as const, color: '#112233', size: 1, pts: [[0.3, 0.3]] as [number, number][], text: t });
function make(role: 'staff' | 'student') {
  return createCourseStore({
    viewerRole: role, initialTab: 'learn', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    slide: { id: 'd1', name: '교안.pdf', pages: 9, size: '1 KB', date: '11월 2일' },
    chat: { selfId: 'me', people: [], channels: [], canPostStaff: false, canCreateChannel: false },
  });
}
type Store = ReturnType<typeof make>;
async function connect(store: Store, canWriteShared: boolean, slide: unknown = null) {
  replies['ink:join'] = (b) => ({ ok: true, canWriteShared, deckFileId: 'd1', slide, ink: { deckFileId: 'd1', page: b.page, shared: [], mine: [] } });
  store.getState().connectChat();
  handlers.onConnect();
  await flush();
  sent = [];
}
const sentOf = (ev: string) => sent.filter((x) => x.event === ev).map((x) => x.body);
const ids = (store: Store, layer: 'shared' | 'mine') => store.getState().ink[layer].map((x) => x.strokeId);
const hist = (store: Store, layer: 'shared' | 'mine') => {
  const h = inkHistOf(store.getState(), layer);
  return [h.undo.map((o) => o.op), h.redo.map((o) => o.op)];
};
const A = 0.5625;

test('add 취소 = 그 획 지우기(ink:erase) · 다시 = 같은 id 로 ink:stroke', async () => {
  const store = make('staff');
  await connect(store, true);
  const id = store.getState().inkCommit(pen(), 'shared', A);
  await flush();
  expect(hist(store, 'shared')).toEqual([['add'], []]);
  store.getState().inkUndo('shared', A);
  expect(ids(store, 'shared')).toEqual([]);
  await wait(80); // 지우기 묶음(60ms)
  expect(sentOf('ink:erase')).toEqual([{ courseId: 'c1', page: 0, shared: true, strokeIds: [id] }]);
  expect(hist(store, 'shared')).toEqual([[], ['add']]);
  store.getState().inkRedo('shared', A);
  await flush();
  expect(ids(store, 'shared')).toEqual([id]);
  expect(sentOf('ink:stroke').at(-1)).toMatchObject({ page: 0, shared: true, strokeId: id, aspect: A });
  expect(hist(store, 'shared')).toEqual([['add'], []]);
});

test('erase 취소 = 같은 id 로 다시 저장 · 다시 = 지우기 — 새로 한 일은 다시 실행 기록을 비운다', async () => {
  const store = make('staff');
  await connect(store, true);
  const a = store.getState().inkCommit(pen(0.1), 'shared', A);
  const b = store.getState().inkCommit(pen(0.4), 'shared', A);
  await flush();
  store.getState().inkErase(a, 'shared');
  await wait(80);
  sent = [];
  store.getState().inkUndo('shared', A);
  await flush();
  expect(ids(store, 'shared').sort()).toEqual([a, b].sort());
  expect(sentOf('ink:stroke')).toEqual([expect.objectContaining({ strokeId: a, shared: true, aspect: A })]);
  store.getState().inkRedo('shared', A);
  await wait(80);
  expect(ids(store, 'shared')).toEqual([b]);
  expect(sentOf('ink:erase').at(-1)).toMatchObject({ strokeIds: [a] });
  // 되돌린 뒤 새 획 → 다시 실행 기록 없음
  store.getState().inkUndo('shared', A);
  await flush();
  store.getState().inkCommit(pen(0.7), 'shared', A);
  expect(hist(store, 'shared')).toEqual([['add', 'add', 'add'], []]);
});

test('replace(텍스트 고치기·옮기기) 취소 = 새 획 지우고 옛 획 되살리기 — 한 단계', async () => {
  const store = make('staff');
  await connect(store, true);
  const t = store.getState().inkCommit(text('가'), 'shared', A);
  await flush();
  const t2 = store.getState().inkReplace(t, text('나'), 'shared', A)!;
  const t3 = store.getState().inkMove(t2, 0.1, 0, 'shared', A)!;
  await wait(80);
  expect(hist(store, 'shared')).toEqual([['add', 'replace', 'replace'], []]);
  expect(store.getState().ink.shared.map((x) => [x.strokeId, x.stroke.text, x.stroke.pts[0][0]])).toEqual([[t3, '나', 0.4]]);
  sent = [];
  store.getState().inkUndo('shared', A); // 옮기기 취소
  await wait(80);
  expect(store.getState().ink.shared.map((x) => [x.strokeId, x.stroke.text, x.stroke.pts[0][0]])).toEqual([[t2, '나', 0.3]]);
  expect(sentOf('ink:erase')).toEqual([expect.objectContaining({ strokeIds: [t3] })]);
  expect(sentOf('ink:stroke')).toEqual([expect.objectContaining({ strokeId: t2 })]);
  store.getState().inkUndo('shared', A); // 고치기 취소
  await flush();
  expect(store.getState().ink.shared.map((x) => [x.strokeId, x.stroke.text])).toEqual([[t, '가']]);
  store.getState().inkRedo('shared', A);
  await wait(80);
  expect(store.getState().ink.shared.map((x) => [x.strokeId, x.stroke.text])).toEqual([[t2, '나']]);
});

test('전체 지우기 취소 = 전부 같은 id 로 되살림 — 많으면 간격을 두고 하나씩, 거절된 획만 빠지고 토스트 한 번', async () => {
  const store = make('staff');
  await connect(store, true);
  const made = Array.from({ length: 10 }, (_, i) => store.getState().inkCommit(pen(i / 20), 'shared', A));
  await flush();
  store.getState().inkClear('shared');
  await flush();
  expect(sentOf('ink:clear')).toEqual([{ courseId: 'c1', page: 0, shared: true }]);
  sent = [];
  replies['ink:stroke'] = (b) => (b.strokeId === made[3] ? { error: 'Too Many', status: 429 } : { ok: true, stroke: b.stroke });
  const toasts: string[] = [];
  store.subscribe((s, prev) => { if (s.toast && s.toast !== prev.toast) toasts.push(s.toast); });
  const t0 = Date.now();
  store.getState().inkUndo('shared', A);
  // 화면에는 바로 전부
  expect(ids(store, 'shared')).toEqual(made);
  await wait(700);
  expect(sentOf('ink:stroke').map((b) => b.strokeId)).toEqual(made);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(9 * 50 - 5);
  expect(ids(store, 'shared')).toEqual(made.filter((x) => x !== made[3]));
  expect(toasts).toEqual(['판서를 너무 빠르게 보내고 있어요. 잠시 뒤에 다시 해 주세요']);
  // 다시 = 지금 쪽 전부 지우기
  store.getState().inkRedo('shared', A);
  await flush();
  expect(ids(store, 'shared')).toEqual([]);
  expect(sentOf('ink:clear')).toHaveLength(1);
  expect(hist(store, 'shared')).toEqual([['add', 'add', 'add', 'add', 'add', 'add', 'add', 'add', 'add', 'add', 'clear'], []]);
});

test('실행 취소 기록은 쪽·층마다 — 쪽을 넘기면 그 쪽 기록, 돌아오면 이어서', async () => {
  const store = make('student');
  await connect(store, false);
  const m = store.getState().inkCommit(pen(), 'mine', A);
  await flush();
  expect(hist(store, 'mine')).toEqual([['add'], []]);
  expect(hist(store, 'shared')).toEqual([[], []]);
  store.getState().nextPage();
  await flush();
  expect(hist(store, 'mine')).toEqual([[], []]);
  store.getState().inkUndo('mine', A); // 이 쪽엔 기록 없음 — 아무것도 안 보낸다
  await wait(80);
  expect(sentOf('ink:erase')).toEqual([]);
  store.getState().prevPage();
  await flush();
  // 돌아온 쪽(서버 응답은 비어 있지만 기록은 남아 있다) — 되살린 획은 개인 필기
  vi.stubGlobal('fetch', async () => Response.json({ deckFileId: 'd1', page: 0, shared: [], mine: [{ strokeId: m, stroke: pen() }] }));
  await store.getState().loadInk();
  store.getState().inkUndo('mine', A);
  await wait(80);
  expect(sentOf('ink:erase')).toEqual([{ courseId: 'c1', page: 0, shared: false, strokeIds: [m] }]);
});

test('학습자 강사 따라가기: 끄면 강사가 공유해도 그대로, 켜면 강사가 지금 공유 중일 때만 그 쪽으로', async () => {
  const store = make('student');
  await connect(store, false);
  // 아직 강사 쪽을 모른다 — 켜도 쪽은 그대로
  store.getState().toggleShare();
  expect(store.getState().sharing).toBe(false);
  store.getState().toggleShare();
  expect([store.getState().sharing, store.getState().page]).toEqual([true, 1]);
  store.getState().toggleShare(); // 끔
  // 강사가 공유하지 않으면서 6쪽(0부터 5) — 켜도 옮기지 않는다
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'd1', page: 5, sharing: false });
  store.getState().toggleShare();
  expect([store.getState().sharing, store.getState().page, store.getState().instructorPage]).toEqual([true, 1, 6]);
  store.getState().toggleShare(); // 끔
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'd1', page: 6, sharing: true });
  expect([store.getState().page, store.getState().instructorPage]).toEqual([1, 7]);
  expect(store.getState().toast).toBe('강사 따라가기를 껐어요 · 쪽을 자유롭게 넘길 수 있어요');
  store.getState().toggleShare(); // 켬 → 공유 중인 7쪽
  expect([store.getState().sharing, store.getState().page]).toEqual([true, 7]);
  expect(store.getState().toast).toBe('강사 따라가기를 켰어요 · 강사가 공유하는 쪽으로 넘어가요');
  // 학습자는 slide:page 를 보내지 않는다
  await flush();
  expect(sentOf('slide:page')).toEqual([]);
});

test('빠른 실행 취소·다시(기다림 없음): 모아 둔 지우기가 다시 저장한 같은 획 뒤에 서버로 가지 않는다', async () => {
  const store = make('staff');
  await connect(store, true);
  const a = store.getState().inkCommit(pen(0.1), 'shared', A);
  await flush();
  sent = [];
  // 취소(지우기 모아 둠) → 다시(같은 id 저장) → 취소 → 다시: 사이에 기다리지 않는다(키 반복)
  for (let i = 0; i < 2; i++) {
    expect(store.getState().inkUndo('shared', A)).toBe(true);
    expect(store.getState().inkRedo('shared', A)).toBe(true);
  }
  await wait(100);
  // 서버로 간 마지막 동작이 저장이고, 그 뒤에 그 id 를 지우는 ink:erase 가 없다
  const ops = sent.filter((x) => x.event === 'ink:stroke' || x.event === 'ink:erase').map((x) => x.event + ':' + String(x.body.strokeId ?? (x.body.strokeIds as string[]).join(',')));
  expect(ops).toEqual(['ink:stroke:' + a, 'ink:stroke:' + a]);
  expect(ids(store, 'shared')).toEqual([a]);
  // 끝을 취소로 마치면 지우기 하나가 마지막에 간다
  sent = [];
  store.getState().inkUndo('shared', A);
  store.getState().inkRedo('shared', A);
  store.getState().inkUndo('shared', A);
  await wait(100);
  expect(sent.map((x) => x.event)).toEqual(['ink:stroke', 'ink:erase']);
  expect(ids(store, 'shared')).toEqual([]);
  // 되돌릴 것이 없으면 false
  store.getState().inkUndo('shared', A);
  expect(store.getState().inkUndo('shared', A)).toBe(false);
});

test('지우기 취소로 되살리는 중(간격) 다시 지운 획은 보내지 않는다 · 교안이 바뀌면 기록을 비운다', async () => {
  const store = make('staff');
  await connect(store, true);
  const made = Array.from({ length: 10 }, (_, i) => store.getState().inkCommit(pen(i / 20), 'shared', A));
  await flush();
  store.getState().inkClear('shared');
  await flush();
  sent = [];
  store.getState().inkUndo('shared', A); // 10개 — 50ms 간격
  store.getState().inkErase(made[9], 'shared'); // 아직 보내기 전인 마지막 획을 다시 지움
  await wait(700);
  const strokes = sentOf('ink:stroke').map((b) => b.strokeId);
  expect(strokes).toEqual(made.slice(0, 9));
  expect(ids(store, 'shared')).toEqual(made.slice(0, 9));
  expect(Object.keys(store.getState().inkHistory)).toEqual(['d1|0|shared']);
  store.getState().patch({ csSlide: { id: 'd2', name: '새 교안.pdf', pages: 3, size: '1 KB', date: '11월 2일' } });
  expect(store.getState().inkHistory).toEqual({});
});

test('쪽 밖으로 나간 점은 가장자리로 붙여 보낸다 — 서버가 범위 밖 획을 통째로 거절하지 않게(QA 2026-11-02)', async () => {
  const store = make('staff');
  await connect(store, true);
  const out = { tool: 'pen' as const, kind: 'path' as const, color: '#112233', size: 1, pts: [[0.4, 0.5], [1.4099, 0.58], [-0.2, 1.3]] as [number, number][] };
  const id = store.getState().inkCommit(out, 'shared', A);
  await flush();
  expect(sentOf('ink:stroke')).toEqual([expect.objectContaining({ strokeId: id, stroke: expect.objectContaining({ pts: [[0.4, 0.5], [1, 0.58], [0, 1]] }) })]);
  expect(ids(store, 'shared')).toEqual([id]);
});
