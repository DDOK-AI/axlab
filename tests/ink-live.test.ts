import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 판서 실시간(소켓): 확정 획·진행 중 묶음·쪽 알림. 실제 HTTP 서버 + attachSocket + Better Auth 쿠키, 클라이언트 여럿.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
process.env.AXLAB_ALLOW_SIGNUP = 'true';
delete process.env.AXLAB_SECRET;

const { getAuth } = await import('@/server/auth');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const INK = await import('@/server/ink');
const { attachSocket } = await import('@/server/socket');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const courseRoute = await import('@/app/api/courses/[id]/route');
const { encodeDelta } = await import('@/lib/ink/strokes');
const { eq } = await import('drizzle-orm');

type U = { id: string; cookie: string };
async function signUp(key: string, name: string): Promise<U> {
  const res = await getAuth().api.signUpEmail({ body: { email: `${key}@example.com`, password: 'secret1', name }, asResponse: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const body = (await res.json()) as { user: { id: string } };
  return { id: body.user.id, cookie };
}

// 판서 한도 시계: 테스트마다 2초씩 앞으로(앞 테스트의 이벤트가 한도에 남지 않게)
let clock = 1_000_000;
const inkLimiter = INK.createInkLimiter(() => clock);
const liveLimiter = INK.createInkLimiter(() => clock, INK.INK_LIVE_RATE_MAX);

let t1: U, s1: U, s2: U, s3: U, a1: U, a3: U, out: U;
let courseA: string;
let http: HttpServer;
let url = '';
const open: ClientSocket[] = [];
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';

beforeAll(async () => {
  t1 = await signUp('t1', '김강사');
  s1 = await signUp('s1', '학생1');
  s2 = await signUp('s2', '학생2');
  s3 = await signUp('s3', '학생3');
  a1 = await signUp('a1', '보조1');
  a3 = await signUp('a3', '보조3');
  out = await signUp('out', '외부인');
  courseA = C.createCourse(t1.id, { name: 'A', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  for (const [u, role, perms] of [
    [s1.id, 'learner', null],
    [s2.id, 'learner', null],
    [s3.id, 'learner', null],
    [a1.id, 'assistant', ['files']],
    [a3.id, 'assistant', ['quiz']],
  ] as const)
    getDb().insert(schema.courseMembers).values({ courseId: courseA, userId: u, role, perms: perms ? [...perms] : null }).run();
  http = createServer();
  attachSocket(http, { inkLimiter, liveLimiter });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  process.env.AXLAB_PUBLIC_URL = url;
  current = { userId: t1.id, name: 't1', kind: 'account' };
  const up = await slidesRoute.POST(await multipartRequest(`${url}/api/courses/${courseA}/slides`, 'deck.pdf', PDF), { params: Promise.resolve({ id: courseA }) });
  expect(up.status).toBe(201);
});

afterAll(async () => {
  for (const s of open) s.disconnect();
  http.closeAllConnections();
  await new Promise((r) => http.close(r));
  delete process.env.AXLAB_ALLOW_SIGNUP;
  delete process.env.AXLAB_PUBLIC_URL;
  tmp.cleanup();
});

beforeEach(() => {
  clock += 2000;
  // 쪽마다 판서를 비운다(테스트끼리 섞이지 않게)
  getDb().delete(schema.annotations).where(eq(schema.annotations.courseId, courseA)).run();
});

function connect(cookie: string): ClientSocket {
  const s = ioc(url, { path: '/socket.io', transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { cookie } });
  open.push(s);
  return s;
}
const connected = (s: ClientSocket) =>
  new Promise<void>((resolve, reject) => {
    s.once('connect', () => resolve());
    s.once('connect_error', reject);
  });
type Res = { ok?: boolean; error?: string; status?: number; [k: string]: unknown };
const emit = (s: ClientSocket, ev: string, body: unknown) => s.timeout(3000).emitWithAck(ev, body) as Promise<Res>;
async function joined(u: U, page?: number): Promise<{ s: ClientSocket; r: Res }> {
  const s = connect(u.cookie);
  await connected(s);
  const r = await emit(s, 'ink:join', page === undefined ? { courseId: courseA } : { courseId: courseA, page });
  expect(r).toMatchObject({ ok: true });
  return { s, r };
}
function collect<T>(s: ClientSocket, ev: string): T[] {
  const out: T[] = [];
  s.on(ev, (x: T) => out.push(x));
  return out;
}
const settle = () => new Promise((r) => setTimeout(r, 150));
// 휘발성 전송은 받는 쪽 전송로가 바쁘면 버린다(의도한 동작) — 시험은 실제 묶음 간격처럼 띄워 보낸다
async function sendLive(s: ClientSocket, body: unknown, gapMs = 15) {
  s.emit('ink:live', body);
  await new Promise((r) => setTimeout(r, gapMs));
}
const pen = (pts: Array<[number, number]> = [[0.1, 0.1], [0.2, 0.2]]) => ({ tool: 'pen', kind: 'path', color: '#112233', size: 1, pts });
const live = (sid: string, seq: number, start: number, pts: Array<[number, number]>, page = 0) => ({ courseId: courseA, page, sid, seq, start, tool: 'pen', color: '#112233', size: 1, d: encodeDelta(pts) });

test('B 가 A 의 진행 중 묶음을 받고, 확정 뒤에는 확정 획 1개(같은 sid)', async () => {
  const A = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const lives = collect<Record<string, unknown>>(B, 'ink:live');
  const strokes = collect<Record<string, unknown>>(B, 'ink:stroke');
  const echo = collect(A, 'ink:live');
  await sendLive(A, live('k1', 0, 0, [[0.1, 0.1], [0.11, 0.12]]));
  await sendLive(A, live('k1', 1, 2, [[0.12, 0.13], [0.13, 0.15]]));
  await settle();
  expect(lives.map((x) => [x.sid, x.seq, x.start, x.by, x.courseId, x.deckFileId])).toEqual([
    ['k1', 0, 0, t1.id, courseA, INK.currentDeck(courseA)],
    ['k1', 1, 2, t1.id, courseA, INK.currentDeck(courseA)],
  ]);
  // 서버는 알 수 없는 키를 버리고 정수 묶음 그대로 넘긴다
  expect(lives[1].d).toEqual(encodeDelta([[0.12, 0.13], [0.13, 0.15]]));
  expect(echo).toHaveLength(0);
  const r = await emit(A, 'ink:stroke', { courseId: courseA, page: 0, shared: true, strokeId: 'k1', aspect: 0.75, stroke: pen([[0.1, 0.1], [0.13, 0.15]]) });
  expect(r).toMatchObject({ ok: true, strokeId: 'k1' });
  await settle();
  expect(strokes).toHaveLength(1);
  expect(strokes[0]).toMatchObject({ courseId: courseA, page: 0, shared: true, strokeId: 'k1', stroke: { tool: 'pen', kind: 'path' } });
  expect(strokes[0].deckFileId).toBe(INK.currentDeck(courseA));
  expect(INK.listPage(courseA, s1.id, 0).shared.map((x) => x.strokeId)).toEqual(['k1']);
});

test('취소 신호는 받는 쪽에 전달된다(그리던 획을 지우도록)', async () => {
  const A = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const lives = collect<Record<string, unknown>>(B, 'ink:live');
  await sendLive(A, live('c1', 0, 0, [[0.3, 0.3]]));
  await sendLive(A, { courseId: courseA, page: 0, sid: 'c1', cancel: true, extra: 'x' });
  await settle();
  expect(lives[1]).toEqual({ courseId: courseA, deckFileId: INK.currentDeck(courseA), page: 0, sid: 'c1', cancel: true, by: t1.id });
});

test('늦게 입장한 C 는 ink:join 에서 그 쪽 확정 획을 모두 받고, 이후 묶음부터 본다', async () => {
  const A = (await joined(t1)).s;
  for (let i = 0; i < 5; i++) {
    expect(await emit(A, 'ink:stroke', { courseId: courseA, page: 2, shared: true, strokeId: 'p' + i, aspect: 0.75, stroke: pen() })).toMatchObject({ ok: true });
  }
  // 학습자 개인 필기는 C 에게 섞이지 않는다
  INK.addStroke(courseA, s1.id, { page: 2, shared: false, aspect: 0.75, strokeId: 'mine1', stroke: pen() });
  const { s: Cs, r } = await joined(s3, 2);
  const ink = r.ink as { shared: { strokeId: string }[]; mine: unknown[] };
  expect(ink.shared.map((x) => x.strokeId)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  expect(ink.mine).toEqual([]);
  expect(r.canWriteShared).toBe(false);
  const lives = collect<Record<string, unknown>>(Cs, 'ink:live');
  await sendLive(A, live('k2', 3, 40, [[0.5, 0.5]], 2));
  await settle();
  expect(lives.map((x) => [x.sid, x.start])).toEqual([['k2', 40]]);
});

test('학습자 ink:live 는 거부(아무에게도 가지 않음), 권한 없는 보조강사도. files 권한 보조강사는 보낼 수 있다', async () => {
  const L = (await joined(s1)).s;
  const Q = (await joined(a3)).s;
  const F = (await joined(a1)).s;
  const B = (await joined(s2)).s;
  const lives = collect<Record<string, unknown>>(B, 'ink:live');
  await sendLive(L, live('x1', 0, 0, [[0.1, 0.1]]));
  await sendLive(Q, live('x2', 0, 0, [[0.1, 0.1]]));
  await sendLive(F, live('x3', 0, 0, [[0.1, 0.1]]));
  await settle();
  expect(lives.map((x) => x.sid)).toEqual(['x3']);
  // 학습자의 공유 획·지우기·전체 지우기·쪽 알림은 403
  expect(await emit(L, 'ink:stroke', { courseId: courseA, page: 0, shared: true, strokeId: 'x', aspect: 0.75, stroke: pen() })).toMatchObject({ status: 403 });
  expect(await emit(L, 'ink:erase', { courseId: courseA, page: 0, shared: true, strokeIds: ['x'] })).toMatchObject({ status: 403 });
  expect(await emit(L, 'ink:clear', { courseId: courseA, page: 0, shared: true })).toMatchObject({ status: 403 });
  expect(await emit(L, 'slide:page', { courseId: courseA, page: 3, sharing: true })).toMatchObject({ status: 403 });
});

test('초당 한도: 진행 중 묶음 30개·응답 있는 이벤트 40개를 따로 센다 — 넘치면 버림(연결 유지, 429, chat:error 없음)', async () => {
  const A = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const lives = collect<Record<string, unknown>>(B, 'ink:live');
  const errors = collect(A, 'chat:error');
  clock += 2000; // join 이 쓴 몫을 비운다
  // 휘발성 전송은 받는 쪽 전송로가 바쁘면 버린다 — 한도만 재도록 조금씩 띄워 보낸다(시계는 그대로라 같은 1초 창)
  for (let i = 0; i < 45; i++) await sendLive(A, live('r1', i, i, [[0.1 + i / 1000, 0.1]]));
  await settle();
  expect(lives).toHaveLength(30);
  expect(lives.at(-1)!.seq).toBe(29);
  // 묶음 한도를 다 써도 확정 획은 따로 센다
  for (let i = 0; i < 40; i++) expect(await emit(A, 'ink:join', { courseId: courseA })).toMatchObject({ ok: true });
  expect(await emit(A, 'ink:stroke', { courseId: courseA, page: 0, shared: true, strokeId: 'r1', aspect: 0.75, stroke: pen() })).toMatchObject({ error: 'Too many ink events', status: 429 });
  expect(A.connected).toBe(true);
  expect(errors).toHaveLength(0);
  // 1초가 지나면 다시 받는다
  clock += 1001;
  await sendLive(A, live('r1', 100, 60, [[0.2, 0.1]]));
  await settle();
  expect(lives).toHaveLength(31);
  expect(await emit(A, 'ink:stroke', { courseId: courseA, page: 0, shared: true, strokeId: 'r1', aspect: 0.75, stroke: pen() })).toMatchObject({ ok: true });
});

test('한도는 사람마다 — 같은 사람의 두 탭이 함께 센다', async () => {
  const A1 = (await joined(t1)).s;
  const A2 = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const lives = collect<Record<string, unknown>>(B, 'ink:live');
  clock += 2000;
  for (let i = 0; i < 20; i++) {
    await sendLive(A1, live('t1a', i, i, [[0.1, 0.1]]));
    await sendLive(A2, live('t2a', i, i, [[0.2, 0.1]]));
  }
  await settle();
  expect(lives).toHaveLength(30);
  for (let i = 0; i < 20; i++) {
    expect(await emit(A1, 'ink:join', { courseId: courseA })).toMatchObject({ ok: true });
    expect(await emit(A2, 'ink:join', { courseId: courseA })).toMatchObject({ ok: true });
  }
  expect(await emit(A2, 'ink:join', { courseId: courseA })).toMatchObject({ status: 429 });
  expect(await emit(A1, 'ink:join', { courseId: courseA })).toMatchObject({ status: 429 });
});

test('소속 아닌 사람은 ink:join 403, 판서 방 사건을 받지 않는다', async () => {
  const A = (await joined(t1)).s;
  const X = connect(out.cookie);
  await connected(X);
  expect(await emit(X, 'ink:join', { courseId: courseA, page: 0 })).toMatchObject({ status: 403 });
  expect(await emit(X, 'ink:join', {})).toMatchObject({ status: 403 });
  const got = { live: collect(X, 'ink:live'), stroke: collect(X, 'ink:stroke'), page: collect(X, 'slide:page') };
  await sendLive(A, live('nm', 0, 0, [[0.1, 0.1]]));
  await emit(A, 'ink:stroke', { courseId: courseA, page: 0, shared: true, strokeId: 'nm', aspect: 0.75, stroke: pen() });
  await emit(A, 'slide:page', { courseId: courseA, page: 0, sharing: false });
  await settle();
  expect(got).toEqual({ live: [], stroke: [], page: [] });
});

test('64KB 넘는 획·묶음은 거절(연결은 유지), 범위 밖 좌표·잘못된 모양 묶음은 버림', async () => {
  const A = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const lives = collect<Record<string, unknown>>(B, 'ink:live');
  const strokes = collect(B, 'ink:stroke');
  // 점 3,000개(5,000 이하)지만 직렬화가 64KB 를 넘는 획
  const big = Array.from({ length: 3000 }, (_, i): [number, number] => [0.1234567 + (i % 7) / 1e7, 0.2345678]);
  expect(Buffer.byteLength(JSON.stringify(pen(big)))).toBeGreaterThan(64 * 1024);
  const r = await emit(A, 'ink:stroke', { courseId: courseA, page: 0, shared: true, strokeId: 'big', aspect: 0.75, stroke: pen(big) });
  expect(r.status).toBe(400);
  expect(String(r.error)).toContain('too large');
  // 64KB 넘는 묶음(정수 차 11,500개)
  const d = Array.from({ length: 11_500 }, (_, i) => (i < 2 ? 100 : i % 2 ? -1234 : 1234));
  await sendLive(A, { courseId: courseA, page: 0, sid: 'big', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d });
  // 범위 밖·도형 점 수·알 수 없는 도구·홀수 길이
  await sendLive(A, { ...live('o1', 0, 0, [[1.5, 0.1]]) });
  await sendLive(A, { ...live('o2', 0, 0, [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3]]), tool: 'line' });
  await sendLive(A, { ...live('o3', 0, 0, [[0.1, 0.1]]), tool: 'text' });
  await sendLive(A, { ...live('o4', 0, 0, [[0.1, 0.1]]), d: [1, 2, 3] });
  await sendLive(A, { ...live('o5', 0, 4999, [[0.1, 0.1], [0.1, 0.1]]) });
  await sendLive(A, live('ok', 0, 0, [[0.1, 0.1]]));
  await settle();
  expect(A.connected).toBe(true);
  expect(lives.map((x) => x.sid)).toEqual(['ok']);
  expect(strokes).toHaveLength(0);
});

test('개인 필기는 본인의 다른 연결에만 — 다른 학습자·강사는 받지 않는다', async () => {
  const me1 = (await joined(s1)).s;
  const me2 = (await joined(s1)).s;
  const other = (await joined(s2)).s;
  const teacher = (await joined(t1)).s;
  const got = { me2: collect(me2, 'ink:stroke'), other: collect(other, 'ink:stroke'), teacher: collect(teacher, 'ink:stroke'), me1: collect(me1, 'ink:stroke') };
  expect(await emit(me1, 'ink:stroke', { courseId: courseA, page: 1, shared: false, strokeId: 'n1', aspect: 0.75, stroke: pen() })).toMatchObject({ ok: true });
  expect(await emit(me1, 'ink:erase', { courseId: courseA, page: 1, shared: false, strokeIds: ['n1'] })).toMatchObject({ ok: true, erased: ['n1'] });
  const erases = { other: collect(other, 'ink:erase') };
  await settle();
  expect(got.me2).toHaveLength(1);
  expect(got.me1).toHaveLength(0);
  expect(got.other).toHaveLength(0);
  expect(got.teacher).toHaveLength(0);
  expect(erases.other).toHaveLength(0);
});

test('지우기·전체 지우기는 판서 방에 방송된다(전체 지우기는 감사 기록)', async () => {
  const A = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const erases = collect<Record<string, unknown>>(B, 'ink:erase');
  const clears = collect<Record<string, unknown>>(B, 'ink:clear');
  for (const id of ['e1', 'e2']) await emit(A, 'ink:stroke', { courseId: courseA, page: 4, shared: true, strokeId: id, aspect: 0.75, stroke: pen() });
  for (const id of ['e3', 'e4']) await emit(A, 'ink:stroke', { courseId: courseA, page: 4, shared: true, strokeId: id, aspect: 0.75, stroke: pen() });
  // 여러 개를 한 번에(없는 id 는 빼고 돌려준다) · 없는 것만이면 방송하지 않는다 · 200개 넘으면 400
  expect(await emit(A, 'ink:erase', { courseId: courseA, page: 4, shared: true, strokeIds: ['e1', 'nope', 'e3', 'e4'] })).toMatchObject({ erased: ['e1', 'e3', 'e4'] });
  expect(await emit(A, 'ink:erase', { courseId: courseA, page: 4, shared: true, strokeIds: ['nope'] })).toMatchObject({ erased: [] });
  expect(await emit(A, 'ink:erase', { courseId: courseA, page: 4, shared: true, strokeIds: Array.from({ length: 201 }, (_, i) => 'z' + i) })).toMatchObject({ status: 400 });
  expect(await emit(A, 'ink:erase', { courseId: courseA, page: 4, shared: true, strokeIds: [] })).toMatchObject({ status: 400 });
  expect(await emit(A, 'ink:erase', { courseId: courseA, page: 4, shared: true, strokeIds: ['bad id!'] })).toMatchObject({ status: 400 });
  expect(await emit(A, 'ink:clear', { courseId: courseA, page: 4, shared: true })).toMatchObject({ cleared: 1 });
  await settle();
  expect(erases.map((x) => x.strokeIds)).toEqual([['e1', 'e3', 'e4']]);
  expect(clears).toEqual([{ courseId: courseA, deckFileId: INK.currentDeck(courseA), page: 4, shared: true }]);
  const audit = getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, 'ink.clear_page')).all();
  expect(audit.at(-1)).toMatchObject({ actorUserId: t1.id, courseId: courseA });
});

test('쪽 알림: 서버가 강사 쪽을 기억해 늦게 온 사람에게 주고, 판서 방에 방송한다', async () => {
  const A = (await joined(t1)).s;
  const B = (await joined(s1)).s;
  const pages = collect<Record<string, unknown>>(B, 'slide:page');
  expect(await emit(A, 'slide:page', { courseId: courseA, page: 6, sharing: true })).toMatchObject({ ok: true, slide: { page: 6, sharing: true } });
  await settle();
  expect(pages).toEqual([{ courseId: courseA, deckFileId: INK.currentDeck(courseA), page: 6, sharing: true }]);
  const late = await joined(s2);
  expect(late.r.slide).toEqual({ deckFileId: INK.currentDeck(courseA), page: 6, sharing: true });
  expect(await emit(A, 'slide:page', { courseId: courseA, page: -1, sharing: true })).toMatchObject({ status: 400 });
  expect(await emit(A, 'slide:page', { courseId: courseA, page: 1, sharing: 'yes' })).toMatchObject({ status: 400 });
});

test('교안 기능을 끄면 학습자는 판서 방에서 빠지고 다시 들어올 수 없다(강사는 그대로) · 다시 켜면 ink:rejoin 으로 다시 들어온다', async () => {
  const A = (await joined(t1)).s;
  const L = (await joined(s1)).s;
  const T2 = (await joined(t1)).s;
  const got = { L: collect(L, 'ink:live'), T2: collect(T2, 'ink:live') };
  current = { userId: t1.id, name: 't1', kind: 'account' };
  const req = (features: Record<string, boolean>) =>
    new Request(`${url}/api/courses/${courseA}`, { method: 'PATCH', headers: { 'content-type': 'application/json', origin: url, host: new URL(url).host }, body: JSON.stringify({ features }) });
  const off = await courseRoute.PATCH(req({ slides: false }), { params: Promise.resolve({ id: courseA }) });
  expect(off.status).toBe(200);
  await sendLive(A, live('f1', 0, 0, [[0.1, 0.1]]));
  await settle();
  expect(got.L).toHaveLength(0);
  expect(got.T2).toHaveLength(1);
  expect(await emit(L, 'ink:join', { courseId: courseA })).toMatchObject({ status: 403 });
  const rejoin = { L: collect<Record<string, unknown>>(L, 'ink:rejoin'), T2: collect(T2, 'ink:rejoin') };
  const on = await courseRoute.PATCH(req({ slides: true }), { params: Promise.resolve({ id: courseA }) });
  expect(on.status).toBe(200);
  await settle();
  expect(rejoin.L).toEqual([{ courseId: courseA }]);
  expect(rejoin.T2).toHaveLength(1);
  // 이미 켜져 있을 때 다시 저장하면 알리지 않는다
  expect((await courseRoute.PATCH(req({ slides: true }), { params: Promise.resolve({ id: courseA }) })).status).toBe(200);
  await settle();
  expect(rejoin.L).toHaveLength(1);
  // 화면이 ink:join 을 다시 부르면 진행 중 묶음을 다시 받는다
  expect(await emit(L, 'ink:join', { courseId: courseA })).toMatchObject({ ok: true });
  await sendLive(A, live('f2', 0, 0, [[0.1, 0.1]]));
  await settle();
  expect(got.L).toHaveLength(1);
});
