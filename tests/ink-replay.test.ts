import { afterAll, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 판서 다시보기: 공유 획만 저장(createdAt) 순서로 + offset, 학습자도 조회(개인 필기 제외), 비소속·교안 기능 꺼짐 403, 라이브 y 범위.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const INK = await import('@/server/ink');
const replayRoute = await import('@/app/api/courses/[id]/ink/replay/route');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const { eq } = await import('drizzle-orm');
const { encodeDelta } = await import('@/lib/ink/strokes');

function addUser(id: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
for (const [id, k] of [['t1', 'instructor'], ['s1', 'learner'], ['out', 'learner']] as const) addUser(id, k);
const as = (userId: string) => {
  current = { userId, name: userId, kind: 'account' };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const BASE = 'http://10.0.0.5:3000';
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
const pen = (x = 0.1) => ({ tool: 'pen', kind: 'path', color: '#112233', pts: [[x, 0.1], [x + 0.1, 0.2]], size: 1 });
const get = async (cid: string, page: number | string = 0) => replayRoute.GET(new Request(`${BASE}/api/courses/${cid}/ink/replay?page=${page}`), ctx(cid));
const add = (cid: string, user: string, id: string, shared: boolean, page = 0) =>
  INK.addStroke(cid, user, { page, shared, aspect: 0.75, strokeId: id, stroke: pen() });

async function newCourse() {
  const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's1', role: 'learner', perms: null }).run();
  as('t1');
  expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides`, 'w1.pdf', PDF), ctx(cid))).status).toBe(201);
  return cid;
}
const setAt = (cid: string, strokeId: string, at: number) =>
  getDb().update(schema.annotations).set({ createdAt: at }).where(eq(schema.annotations.strokeId, strokeId)).run();

describe('다시보기 조회', () => {
  test('공유 획을 저장 순서대로, 첫 획 기준 offsetMs 와 함께 준다', async () => {
    const cid = await newCourse();
    add(cid, 't1', 'a', true);
    add(cid, 't1', 'b', true);
    add(cid, 't1', 'c', true);
    // 저장 시각을 알려진 값으로 — 삽입 순서와 다르게 정렬되는지도 본다(b 가 가장 이르다)
    setAt(cid, 'a', 5_000);
    setAt(cid, 'b', 1_000);
    setAt(cid, 'c', 12_500);
    as('t1');
    const body = await (await get(cid)).json();
    expect(body.page).toBe(0);
    expect(body.deckFileId).toBe(INK.currentDeck(cid));
    expect(body.events.map((e: { strokeId: string; offsetMs: number }) => [e.strokeId, e.offsetMs])).toEqual([['b', 0], ['a', 4_000], ['c', 11_500]]);
    expect(body.events[0].stroke.tool).toBe('pen');
  });

  test('같은 밀리초에 저장해도 저장한 순서가 유지된다(단조 createdAt)', async () => {
    const cid = await newCourse();
    for (const id of ['k1', 'k2', 'k3', 'k4']) add(cid, 't1', id, true);
    as('t1');
    const body = await (await get(cid)).json();
    expect(body.events.map((e: { strokeId: string }) => e.strokeId)).toEqual(['k1', 'k2', 'k3', 'k4']);
    expect(body.events.every((e: { offsetMs: number }, i: number, a: { offsetMs: number }[]) => e.offsetMs >= (a[i - 1]?.offsetMs ?? 0))).toBe(true);
  });

  test('쪽별: 다른 쪽 획은 섞이지 않고, 획이 없으면 빈 목록', async () => {
    const cid = await newCourse();
    add(cid, 't1', 'p0', true, 0);
    add(cid, 't1', 'p1', true, 1);
    as('t1');
    expect((await (await get(cid, 1)).json()).events.map((e: { strokeId: string }) => e.strokeId)).toEqual(['p1']);
    expect((await (await get(cid, 2)).json()).events).toEqual([]);
  });

  test('학습자도 조회하지만 공유 획만 — 자기·남의 개인 필기는 들어가지 않는다', async () => {
    const cid = await newCourse();
    add(cid, 't1', 'pub', true);
    add(cid, 's1', 'note', false);
    as('s1');
    const res = await get(cid);
    expect(res.status).toBe(200);
    expect((await res.json()).events.map((e: { strokeId: string }) => e.strokeId)).toEqual(['pub']);
    as('t1');
    expect((await (await get(cid)).json()).events.map((e: { strokeId: string }) => e.strokeId)).toEqual(['pub']);
  });

  test('소속 아닌 사람 403 · 로그인 없음 401 · 잘못된 쪽 400', async () => {
    const cid = await newCourse();
    as('out');
    expect((await get(cid)).status).toBe(403);
    current = null;
    expect((await get(cid)).status).toBe(401);
    as('t1');
    expect((await get(cid, 'x')).status).toBe(400);
    expect((await get(cid, -1)).status).toBe(400);
  });

  test('교안 기능이 꺼지면 학습자 403, 강사는 그대로', async () => {
    const cid = await newCourse();
    add(cid, 't1', 'pub', true);
    C.updateCourse(cid, { features: { slides: false } });
    as('s1');
    expect((await get(cid)).status).toBe(403);
    as('t1');
    expect((await get(cid)).status).toBe(200);
  });

  test('교안이 없으면 빈 목록, 교안을 바꾸면 이전 교안 판서는 나오지 않는다', async () => {
    const cid = C.createCourse('t1', { name: '빈', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
    as('t1');
    expect(await (await get(cid)).json()).toEqual({ deckFileId: null, page: 0, events: [] });
    const c2 = await newCourse();
    add(c2, 't1', 'old', true);
    as('t1');
    expect((await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${c2}/slides?confirmInkLoss=true`, 'w2.pdf', PDF), ctx(c2))).status).toBe(201);
    expect((await (await get(c2)).json()).events).toEqual([]);
  });
});

describe('보강(리뷰 1차)', () => {
  test('저장 시각이 같으면 strokeId 순, 응답은 no-store', async () => {
    const cid = await newCourse();
    add(cid, 't1', 'zz', true);
    add(cid, 't1', 'aa', true);
    setAt(cid, 'zz', 7_000);
    setAt(cid, 'aa', 7_000);
    as('t1');
    const res = await get(cid);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await res.json()).events.map((e: { strokeId: string }) => e.strokeId)).toEqual(['aa', 'zz']);
  });

  test('쪽당 상한(INK_MAX_STROKES_PER_LAYER)보다 많이 쌓여 있어도 응답은 그 안', async () => {
    const cid = await newCourse();
    const deck = INK.currentDeck(cid)!;
    const rows = Array.from({ length: INK.INK_MAX_STROKES_PER_LAYER + 5 }, (_, i) => ({
      courseId: cid, deckFileId: deck, page: 0, strokeId: `s${i}`, ownerId: null, ownerKey: '', data: pen(), createdAt: 1_000 + i,
    }));
    for (let i = 0; i < rows.length; i += 500) getDb().insert(schema.annotations).values(rows.slice(i, i + 500)).run();
    as('t1');
    const body = await (await get(cid)).json();
    expect(body.events).toHaveLength(INK.INK_MAX_STROKES_PER_LAYER);
    expect(body.events[0].strokeId).toBe('s0');
  });
});

describe('진행 중 획 좌표(ink:live)', () => {
  const live = (pts: Array<[number, number]>) => ({ page: 0, sid: 'z1', seq: 0, start: 0, tool: 'pen', color: '#112233', size: 1, d: encodeDelta(pts) });
  const code = (fn: () => unknown): number => {
    try { fn(); return 200; } catch (e) { return (e as { status?: number }).status ?? 500; }
  };
  test('y 도 확정 획처럼 1(+오차)까지 — 그 위는 400, 가장자리는 통과', () => {
    expect(code(() => INK.validateLive(live([[0.5, 1.0], [0.5, 1.001]])))).toBe(200);
    expect(code(() => INK.validateLive(live([[0.5, 0.5], [0.5, 1.01]])))).toBe(400);
    expect(code(() => INK.validateLive(live([[0.5, 2.5]])))).toBe(400);
    expect(code(() => INK.validateLive(live([[0.5, -0.1], [0.5, 0.2]])))).toBe(400);
    // 확정 획과 같은 기준
    expect(code(() => INK.validateStroke({ ...pen(), pts: [[0.5, 1.01], [0.5, 0.2]] }))).toBe(400);
  });
});
