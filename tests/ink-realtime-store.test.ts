import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ChatAck, ChatHandlers } from '@/lib/socket-client';

// 과정 화면 스토어의 판서 실시간 연결: ink:join 초기값(판서·강사 쪽) · 쪽 알림(slide:page) 보내기·따라가기 ·
// 진행 중 묶음 → 확정 획 교체 · 낙관적 반영과 거절 시 되돌림. 소켓은 가짜(보낸 이벤트를 모으고 응답을 정한다).
type Sent = { event: string; body: Record<string, unknown> };
let sent: Sent[];
let lives: Record<string, unknown>[];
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
      live: (body: Record<string, unknown>) => lives.push(body),
      close: () => {},
    };
  },
}));
const { createCourseStore } = await import('@/lib/course/store');

let fetched: string[];
beforeEach(() => {
  sent = [];
  lives = [];
  replies = {};
  fetched = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    const page = Number(new URL(url, 'http://x').searchParams.get('page'));
    return Response.json({ deckFileId: 'd1', page, shared: [{ strokeId: 'g' + page, stroke: pen() }], mine: [] });
  });
});
afterEach(() => vi.unstubAllGlobals());

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const pen = () => ({ tool: 'pen' as const, kind: 'path' as const, color: '#112233', size: 1, pts: [[0.1, 0.1], [0.2, 0.2]] as [number, number][] });
function make(role: 'staff' | 'student') {
  const store = createCourseStore({
    viewerRole: role, initialTab: 'learn', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    slide: { id: 'd1', name: '교안.pdf', pages: 9, size: '1 KB', date: '11월 2일' },
    chat: { selfId: 'me', people: [], channels: [], canPostStaff: false, canCreateChannel: false },
  });
  const toasts: string[] = [];
  store.subscribe((s, prev) => {
    if (s.toast && s.toast !== prev.toast) toasts.push(s.toast);
  });
  return { store, toasts };
}
async function connect(store: ReturnType<typeof make>['store']) {
  store.getState().connectChat();
  handlers.onConnect();
  await flush();
}
const sentOf = (ev: string) => sent.filter((x) => x.event === ev).map((x) => x.body);

test('학습자: ink:join 이 지금 쪽 판서와 강사 쪽을 준다 — 공유 중이면 그 쪽으로 따라가고 그 쪽 판서를 받는다', async () => {
  const { store } = make('student');
  replies['ink:join'] = (b) => ({
    ok: true, canWriteShared: false, deckFileId: 'd1',
    slide: { deckFileId: 'd1', page: 4, sharing: true },
    ink: { deckFileId: 'd1', page: b.page, shared: [{ strokeId: 'a', stroke: pen() }], mine: [] },
  });
  await connect(store);
  expect(sentOf('ink:join')).toEqual([{ courseId: 'c1', page: 0 }]);
  const s = store.getState();
  expect([s.page, s.instructorPage, s.sharing, s.inkCanWrite]).toEqual([5, 5, true, false]);
  // 따라간 쪽(0부터 4)의 판서를 다시 받았다
  expect(fetched).toEqual(['/api/courses/c1/ink?page=4']);
  expect(s.ink).toMatchObject({ deckFileId: 'd1', page: 4, shared: [{ strokeId: 'g4' }] });
  // 학습자는 쪽을 알리지 않는다
  store.getState().nextPage();
  await flush();
  expect(sentOf('slide:page')).toEqual([]);
  // 공유하지 않는 강사 쪽 알림은 따라가지 않고 "강사가 보는 쪽"만 바꾼다 · 다른 교안·과정 알림은 버린다
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'd1', page: 1, sharing: false });
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'old', page: 7, sharing: true });
  handlers.onSlidePage!({ courseId: 'c2', deckFileId: 'd1', page: 7, sharing: true });
  expect([store.getState().page, store.getState().instructorPage]).toEqual([6, 2]);
  // 쪽 수를 넘는 쪽은 마지막 쪽으로
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'd1', page: 30, sharing: true });
  expect(store.getState().page).toBe(9);
  // 학습자 sharing 은 학습자 자신의 따라가기 — 강사 값으로 덮지 않고, 꺼져 있으면 강사가 공유해도 옮기지 않는다
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'd1', page: 2, sharing: false });
  expect(store.getState().sharing).toBe(true);
  store.getState().patch({ sharing: false });
  handlers.onSlidePage!({ courseId: 'c1', deckFileId: 'd1', page: 3, sharing: true });
  expect([store.getState().page, store.getState().instructorPage, store.getState().sharing]).toEqual([9, 4, false]);
});

test('첫 ink:join 응답을 기다리는 사이 쪽이 바뀌면 지금 쪽 판서를 다시 받는다 · ink:rejoin 이면 다시 들어간다', async () => {
  const { store } = make('student');
  let joinBody: Record<string, unknown> | null = null;
  replies['ink:join'] = (b) => {
    joinBody = b;
    return { ok: true, canWriteShared: false, deckFileId: 'd1', slide: null, ink: { deckFileId: 'd1', page: b.page, shared: [], mine: [] } };
  };
  store.getState().connectChat();
  handlers.onConnect(); // ink:join 응답은 다음 마이크로태스크에 처리된다
  store.getState().nextPage(); // 그 전에 쪽 이동(joined 전이라 이때는 받지 않는다)
  await flush();
  expect(joinBody).toEqual({ courseId: 'c1', page: 0 });
  expect(fetched).toEqual(['/api/courses/c1/ink?page=1']);
  expect(store.getState().ink).toMatchObject({ page: 1, shared: [{ strokeId: 'g1' }] });
  // 교안 기능을 다시 켬 → ink:join 다시
  handlers.onInkRejoin!('c2');
  handlers.onInkRejoin!('c1');
  await flush();
  expect(sentOf('ink:join')).toHaveLength(2);
});

test('강사: 쪽·공유를 바꾸면 slide:page 를 보낸다(0부터)', async () => {
  const { store } = make('staff');
  replies['ink:join'] = () => ({ ok: true, canWriteShared: true, deckFileId: 'd1', slide: null, ink: null });
  await connect(store);
  expect(sentOf('slide:page')).toEqual([]); // 들어올 때는 알리지 않는다(다른 작성자의 쪽을 덮지 않게)
  store.getState().nextPage();
  store.getState().toggleShare();
  await flush();
  expect(sentOf('slide:page')).toEqual([
    { courseId: 'c1', page: 1, sharing: false },
    { courseId: 'c1', page: 1, sharing: true },
  ]);
});

test('진행 중 묶음은 휘발성으로, 확정 획은 같은 sid 로 · 서버가 거절하면 되돌리고 토스트', async () => {
  const { store, toasts } = make('staff');
  replies['ink:join'] = () => ({ ok: true, canWriteShared: true, deckFileId: 'd1', slide: null, ink: { deckFileId: 'd1', page: 0, shared: [], mine: [] } });
  await connect(store);
  const st = () => store.getState();
  st().inkLive({ tool: 'pen', kind: 'path', color: '#112233', size: 1, start: 0, pts: [[0.1, 0.1], [0.2, 0.2]] });
  st().inkLive({ tool: 'pen', kind: 'path', color: '#112233', size: 1, start: 2, pts: [[0.3, 0.3]] });
  expect(lives).toHaveLength(2);
  expect(lives[0]).toMatchObject({ courseId: 'c1', page: 0, seq: 0, start: 0, tool: 'pen' });
  const sid = lives[0].sid as string;
  expect(lives[1]).toMatchObject({ sid, seq: 1, start: 2 });
  replies['ink:stroke'] = (b) => ({ ok: true, strokeId: b.strokeId, stroke: b.stroke });
  const id = st().inkCommit({ ...pen(), pts: [[0.123456789, 0.1], [0.2, 0.2]] }, 'shared', 0.5625);
  expect(id).toBe(sid);
  expect(st().ink.shared.map((x) => x.strokeId)).toEqual([sid]); // 응답 전에 이미 보인다
  await flush();
  const body = sentOf('ink:stroke')[0];
  expect(body).toMatchObject({ courseId: 'c1', page: 0, shared: true, strokeId: sid, aspect: 0.5625 });
  expect((body.stroke as { pts: number[][] }).pts[0]).toEqual([0.1235, 0.1]);
  // 거절(413)이면 되돌린다
  replies['ink:stroke'] = () => ({ error: 'Too many strokes on this page', status: 413 });
  st().inkCommit(pen(), 'shared', 0.5625);
  expect(st().ink.shared).toHaveLength(2);
  await flush();
  expect(st().ink.shared.map((x) => x.strokeId)).toEqual([sid]);
  expect(toasts).toContain('이 쪽에는 판서를 더 저장할 수 없어요');
  // 취소: 라이브를 보낸 획이면 cancel 을 보낸다
  st().inkLive({ tool: 'line', kind: 'line', color: '#112233', size: 1, start: 0, pts: [[0.1, 0.1], [0.2, 0.2]] });
  st().inkLiveCancel();
  expect(lives.at(-1)).toEqual({ courseId: 'c1', page: 0, sid: lives.at(-2)!.sid, cancel: true });
  // 지우개 문지르기: 여러 지우기를 한 이벤트로 모은다 · 거절이면 모두 제자리로, 토스트 한 번
  replies['ink:stroke'] = (b) => ({ ok: true, strokeId: b.strokeId, stroke: b.stroke });
  const id2 = st().inkCommit(pen(), 'shared', 0.5625);
  const id3 = st().inkCommit(pen(), 'shared', 0.5625);
  await flush();
  replies['ink:erase'] = () => ({ error: 'Too many ink events', status: 429 });
  const before = toasts.length;
  st().inkErase(sid, 'shared');
  st().inkErase(id3, 'shared');
  st().inkErase(id2, 'shared');
  expect(st().ink.shared).toHaveLength(0);
  expect(sentOf('ink:erase')).toHaveLength(0);
  await new Promise((r) => setTimeout(r, 90));
  await flush();
  expect(sentOf('ink:erase')).toEqual([{ courseId: 'c1', page: 0, shared: true, strokeIds: [sid, id3, id2] }]);
  expect(st().ink.shared.map((x) => x.strokeId)).toEqual([sid, id2, id3]);
  expect(toasts.length - before).toBe(1);
});

test('학습자: 진행 중 획을 받아 두고, 같은 sid 확정 획이 오면 진행 중을 지우고 확정 1개 · 다른 쪽 묶음은 버림', async () => {
  const { store } = make('student');
  replies['ink:join'] = () => ({ ok: true, canWriteShared: false, deckFileId: 'd1', slide: null, ink: { deckFileId: 'd1', page: 0, shared: [], mine: [] } });
  await connect(store);
  const live = store.getState().liveInk();
  handlers.onInkLive!({ courseId: 'c1', deckFileId: 'd1', by: 't', page: 0, sid: 'k', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [400, 400, 10, 10] });
  handlers.onInkLive!({ courseId: 'c1', deckFileId: 'd1', by: 't', page: 3, sid: 'z', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [400, 400] });
  handlers.onInkLive!({ courseId: 'c1', deckFileId: 'old', by: 't', page: 0, sid: 'o', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [400, 400] });
  expect(live.visible().map((s) => s.id)).toEqual(['k']);
  handlers.onInkStroke!({ courseId: 'c1', deckFileId: 'd1', page: 0, shared: true, strokeId: 'k', stroke: pen() });
  expect(live.size).toBe(0);
  expect(store.getState().ink.shared.map((x) => x.strokeId)).toEqual(['k']);
  // 학습자는 진행 중 묶음을 보내지 않는다
  store.getState().inkLive({ tool: 'pen', kind: 'path', color: '#000', size: 1, start: 0, pts: [[0.1, 0.1]] });
  expect(lives).toHaveLength(0);
  // 지우기·전체 지우기 방송, 다른 교안 사건은 버린다
  handlers.onInkStroke!({ courseId: 'c1', deckFileId: 'old', page: 0, shared: true, strokeId: 'x', stroke: pen() });
  handlers.onInkErase!({ courseId: 'c1', deckFileId: 'd1', page: 0, shared: true, strokeIds: ['k'] });
  expect(store.getState().ink.shared).toEqual([]);
  handlers.onInkStroke!({ courseId: 'c1', deckFileId: 'd1', page: 0, shared: false, strokeId: 'm', stroke: pen() });
  handlers.onInkClear!({ courseId: 'c1', deckFileId: 'd1', page: 0, shared: false });
  expect(store.getState().ink.mine).toEqual([]);
  // 쪽이 바뀌면 진행 중 획을 비운다
  handlers.onInkLive!({ courseId: 'c1', deckFileId: 'd1', by: 't', page: 0, sid: 'q', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [1, 1] });
  store.getState().nextPage();
  expect(live.size).toBe(0);
});
