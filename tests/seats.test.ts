import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { withTempDb } from './helpers/db';
import { fmtSeatEnv, fmtSeatMaterials, fmtSeatPractice, fmtSeatStats } from '@/lib/seats';

// 강사 자리 대시보드·학습 화면 실습 칸의 서버 쪽: seats API(HTTP)·소켓 seats:watch/seats:update·lab:mine, seat feed(델타·묶기).
// 실제 HTTP 서버 + attachSocket + Better Auth 쿠키, 터널 허브는 리스너만 있는 대역.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
process.env.AXLAB_ALLOW_SIGNUP = 'true';
delete process.env.AXLAB_SECRET;

const { getAuth } = await import('@/server/auth');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const D = await import('@/server/devices');
const S = await import('@/server/seats');
const R = await import('@/server/roster');
const { attachSocket } = await import('@/server/socket');
const { setTunnelHub } = await import('@/server/tunnel/hub');
const seatsRoute = await import('@/app/api/courses/[id]/seats/route');
const seatRoute = await import('@/app/api/courses/[id]/seats/[labId]/route');
type SeatDto = import('@/lib/seats').SeatDto;

// 허브 대역: 리스너 등록·호출과 연결 상태만
class FakeHub {
  online = new Set<string>();
  stats = new Set<(d: string, s: Record<string, unknown>) => void>();
  presence = new Set<(d: string, on: boolean) => void>();
  seat = new Set<(d: string, s: unknown) => void>();
  onStats(cb: (d: string, s: Record<string, unknown>) => void) {
    this.stats.add(cb);
    return () => this.stats.delete(cb);
  }
  onPresence(cb: (d: string, on: boolean) => void) {
    this.presence.add(cb);
    return () => this.presence.delete(cb);
  }
  onSeat(cb: (d: string, s: unknown) => void) {
    this.seat.add(cb);
    return () => this.seat.delete(cb);
  }
  isOnline(id: string) {
    return this.online.has(id);
  }
  sendSeat(id: string, s: unknown) {
    for (const cb of this.seat) cb(id, s);
    return this.online.has(id);
  }
  closeBrowserStreams() {
    return 0;
  }
  disconnect() {
    return true;
  }
  setOnline(id: string, on: boolean) {
    if (on) this.online.add(id);
    else this.online.delete(id);
    for (const cb of this.presence) cb(id, on);
  }
  report(id: string, s: Record<string, unknown>) {
    for (const cb of this.stats) cb(id, s);
  }
}
const hub = new FakeHub();
setTunnelHub(hub as never);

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

let t1: U, t2: U, s1: U, s2: U, a1: U;
let courseA: string, courseB: string;
let http: HttpServer;
let url = '';
let feed: { close(): void; tracked(): number };
// 실습 프록시 대역: 실습 출처(LAN 포트) 변화 알림
const originOf = new Map<string, string | null>();
const originListeners = new Set<(id: string) => void>();
const labs = {
  onOriginChange(cb: (id: string) => void) {
    originListeners.add(cb);
    return () => originListeners.delete(cb);
  },
};
const setOrigin = (id: string, o: string | null) => {
  originOf.set(id, o);
  for (const cb of originListeners) cb(id);
};
const open: ClientSocket[] = [];
const THROTTLE = 200;

beforeAll(async () => {
  t1 = await signUp('t1', '김강사');
  t2 = await signUp('t2', '박강사');
  s1 = await signUp('s1', '학생1');
  s2 = await signUp('s2', '학생2');
  a1 = await signUp('a1', '보조1');
  courseA = C.createCourse(t1.id, { name: 'A', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  courseB = C.createCourse(t2.id, { name: 'B', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  for (const [c, u, role] of [
    [courseA, s1.id, 'learner'],
    [courseA, s2.id, 'learner'],
    [courseA, a1.id, 'assistant'],
    [courseB, s2.id, 'learner'],
  ] as const)
    getDb().insert(schema.courseMembers).values({ courseId: c, userId: u, role }).run();
  http = createServer();
  attachSocket(http);
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  process.env.AXLAB_PUBLIC_URL = url;
  feed = S.startSeatFeed({ hub: hub as never, labs, throttleMs: THROTTLE, origin: (id) => (originOf.has(id) ? originOf.get(id)! : `http://127.0.0.1:4${id.length}00`) });
});

afterAll(async () => {
  feed.close();
  for (const s of open) s.disconnect();
  http.closeAllConnections();
  await new Promise((r) => http.close(r));
  setTunnelHub(undefined);
  delete process.env.AXLAB_ALLOW_SIGNUP;
  delete process.env.AXLAB_PUBLIC_URL;
  tmp.cleanup();
});

beforeEach(() => {
  D.deviceLimiter.reset();
  current = null;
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
function collect<T>(s: ClientSocket, ev: string): T[] {
  const out: T[] = [];
  s.on(ev, (x: T) => out.push(x));
  return out;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => wait(THROTTLE + 150);

// 자리 하나를 만들어 앉힌다(연결 상태 선택)
function seat(userId: string, courseId: string, name: string, online = true): string {
  const r = D.registerDevice({ name, hostname: 'PC-' + name, os: 'linux', ide: 'jupyter' }, { ip: 'local' });
  if (online) hub.online.add(r.deviceId);
  D.pairSeat(r.pairCode, userId, courseId, { ip: 'local' });
  return r.deviceId;
}
const getSeats = (courseId: string) => seatsRoute.GET(new Request(`${url}/api/courses/${courseId}/seats`), { params: Promise.resolve({ id: courseId }) });
const as = (u: U | null) => (current = u ? { userId: u.id, name: u.id, kind: 'account' } : null);

test('seats API: 로그인 없음 401 · 학습자 403 · 다른 과정 강사 403 · 강사·보조강사는 이 과정 자리만', async () => {
  const la = seat(s1.id, courseA, '1번');
  const lb = seat(s2.id, courseB, '2번');
  hub.report(la, { cpu: 12.4, memPct: 48, gpu: [{ util: 30, memUsedMb: 100, memTotalMb: 8000 }], ide: 'running', secret: 'x' });
  as(null);
  expect((await getSeats(courseA)).status).toBe(401);
  as(s1);
  expect((await getSeats(courseA)).status).toBe(403);
  as(t2);
  expect((await getSeats(courseA)).status).toBe(403);
  for (const u of [t1, a1]) {
    as(u);
    const r = await getSeats(courseA);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const { seats } = (await r.json()) as { seats: SeatDto[] };
    expect(seats.map((x) => x.labId)).toEqual([la]);
    expect(seats[0]).toMatchObject({ name: '1번', hostname: 'PC-1번', userId: s1.id, userName: '학생1', online: true, stats: { cpu: 12, memPct: 48, gpu: [{ util: 30, memUsedMb: 100, memTotalMb: 8000 }], ide: 'running' } });
    expect(seats[0].stats).not.toHaveProperty('secret');
    expect(seats[0].lastSignalAt).toBeGreaterThan(0);
  }
  as(t2);
  expect(((await (await getSeats(courseB)).json()) as { seats: SeatDto[] }).seats.map((x) => x.labId)).toEqual([lb]);
  // 끝난 착석은 목록에서 빠진다
  D.endSeatsForUser(s1.id);
  D.endSeatsForUser(s2.id);
  as(t1);
  expect(((await (await getSeats(courseA)).json()) as { seats: SeatDto[] }).seats).toEqual([]);
  await settle();
});

test('자원 보고 거르기: 알려진 숫자 필드만, 범위 밖·NaN·문자열 버림, GPU 8개까지', () => {
  expect(S.sanitizeStats({ cpu: 101, memPct: -1, memUsedMb: 'x', memTotalMb: 16000, ide: 'Bad Value!', diskPct: 103, diskFreeMb: -5 })).toEqual({ memTotalMb: 16000 });
  expect(S.sanitizeStats({ diskPct: 91.6, diskFreeMb: 2048.2 })).toEqual({ diskPct: 92, diskFreeMb: 2048 });
  expect(S.sanitizeStats({ cpu: Number.NaN, gpu: Array.from({ length: 12 }, () => ({ util: 5 })) }).gpu).toHaveLength(8);
  expect(S.sanitizeStats({ gpu: [{ util: 'a' }, null, { util: 50, memUsedMb: 1e12 }] })).toEqual({ gpu: [{ util: 50 }] });
});

test('자원 보고 거르기: practice(알려진 상태·오류 한 줄 200자·제어 문자)·materials(정수만)', () => {
  expect(S.sanitizeStats({ practice: { state: 'installing' }, materials: { version: 4, skipped: 2, failed: 1 } })).toEqual({
    practice: { state: 'installing' },
    materials: { version: 4, skipped: 2, failed: 1 },
  });
  expect(S.sanitizeStats({ practice: { state: 'ready', error: 'x' } })).toEqual({ practice: { state: 'ready' } }); // 오류는 실패일 때만
  const long = '패키지를 설치하지 못했어요 — ' + 'a'.repeat(500);
  const failed = S.sanitizeStats({ practice: { state: 'failed', error: '첫 줄\n둘째\u0007 줄', extra: 1 } }).practice;
  expect(failed).toEqual({ state: 'failed', error: '첫 줄 둘째  줄' });
  expect(S.sanitizeStats({ practice: { state: 'failed', error: long } }).practice?.error).toHaveLength(200);
  expect(S.sanitizeStats({ practice: { state: 'failed', error: '   ' } }).practice).toEqual({ state: 'failed' });
  for (const bad of [{ state: 'hacked' }, { state: 1 }, 'ready', ['ready'], null]) expect(S.sanitizeStats({ practice: bad })).toEqual({});
  expect(S.sanitizeStats({ materials: { version: 'x' } })).toEqual({});
  expect(S.sanitizeStats({ materials: { version: 3, skipped: -1, failed: 'a' } })).toEqual({ materials: { version: 3, skipped: 0, failed: 0 } });
  expect(S.sanitizeStats({ materials: [1] })).toEqual({});
});

test('자원 보고 거르기: practice 경고 한 줄(ready 일 때만)·200 은 코드 포인트로', () => {
  expect(S.sanitizeStats({ practice: { state: 'ready', warning: 'VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요' } })).toEqual({
    practice: { state: 'ready', warning: 'VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요' },
  });
  expect(S.sanitizeStats({ practice: { state: 'installing', warning: 'x' } })).toEqual({ practice: { state: 'installing' } });
  const astral = '😀'.repeat(250);
  const cut = S.sanitizeStats({ practice: { state: 'failed', error: astral } }).practice?.error ?? '';
  expect(Array.from(cut)).toHaveLength(200);
  expect(cut).toBe('😀'.repeat(200)); // 서로게이트 쌍을 반으로 자르지 않는다
});

test('대시보드 실습 패키지·자료 줄', () => {
  expect(fmtSeatPractice(null)).toBeNull();
  expect(fmtSeatPractice({ cpu: 1 })).toBeNull();
  expect(fmtSeatPractice({ practice: { state: 'installing' } })).toEqual({ text: '실습 패키지 설치 중', failed: false });
  expect(fmtSeatPractice({ practice: { state: 'ready' } })).toEqual({ text: '실습 패키지 준비됨', failed: false });
  expect(fmtSeatPractice({ practice: { state: 'none' } })).toEqual({ text: '실습 패키지 설치 안 함', failed: false });
  expect(fmtSeatPractice({ practice: { state: 'ready', warning: 'VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요' } })).toEqual({ text: 'VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요', failed: true });
  expect(fmtSeatPractice({ practice: { state: 'failed', error: '패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요' } })).toEqual({ text: '패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요', failed: true });
  expect(fmtSeatPractice({ practice: { state: 'failed' } })).toEqual({ text: '패키지를 설치하지 못했어요', failed: true });
  expect(fmtSeatMaterials(null)).toBeNull();
  expect(fmtSeatMaterials({ materials: { version: 4, skipped: 0, failed: 0 } })).toBe('실습 자료 v4');
  expect(fmtSeatMaterials({ materials: { version: 4, skipped: 2, failed: 1 } })).toBe('실습 자료 v4 · 건너뜀 2 · 못 만듦 1');
});

test('교육생 .env 가 있어 .env.axlab 에 썼다는 줄 — 알려진 파일 이름만 받는다', () => {
  expect(S.sanitizeStats({ env: { file: '.env.axlab' } })).toEqual({ env: { file: '.env.axlab' } });
  expect(S.sanitizeStats({ env: { file: '../x' } })).toEqual({});
  expect(S.sanitizeStats({ env: 'x' })).toEqual({});
  expect(fmtSeatEnv({ env: { file: '.env.axlab' } })).toBe('내 .env 가 있어 과정 환경 변수는 .env.axlab 에 썼어요');
  expect(fmtSeatEnv({ cpu: 1 })).toBeNull();
  expect(fmtSeatEnv(null)).toBeNull();
});

test('seats API: client 가 보낸 practice·materials 가 대시보드 자리에 실린다', async () => {
  const lab = seat(s1.id, courseA, '7번');
  hub.report(lab, { cpu: 5, practice: { state: 'failed', error: '패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요' }, materials: { version: 2, skipped: 1, failed: 0 } });
  as(t1);
  const { seats } = (await (await getSeats(courseA)).json()) as { seats: SeatDto[] };
  expect(seats.find((x) => x.labId === lab)?.stats).toEqual({
    cpu: 5,
    practice: { state: 'failed', error: '패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요' },
    materials: { version: 2, skipped: 1, failed: 0 },
  });
  D.endSeatsForUser(s1.id);
  await settle();
});

test('대시보드 자원 줄: CPU·메모리·디스크(남은 GB)·GPU', () => {
  expect(fmtSeatStats({ cpu: 12, memPct: 48, diskPct: 92, diskFreeMb: 3584, gpu: [{ util: 30 }] })).toBe('CPU 12% · 메모리 48% · 디스크 92% (3.5GB 남음) · GPU 30%');
  expect(fmtSeatStats({ diskFreeMb: 500 })).toBe('디스크 0.5GB 남음');
});

test('끝난 자리의 자원 기록은 지운다(오래 켜 둔 서버에서 쌓이지 않게)', async () => {
  const lab = seat(s1.id, courseA, '9번');
  hub.report(lab, { cpu: 3 });
  await settle();
  expect(S.hasSeatStats(lab)).toBe(true);
  D.endSeatsForUser(s1.id);
  await settle();
  expect(S.hasSeatStats(lab)).toBe(false);
});

test('소켓: 학습자 seats:watch 403·seats:update 못 받음, 강사는 바뀐 자리 하나(델타)만, 자원 연타는 자리마다 묶는다', async () => {
  const st = connect(t1.cookie);
  const sl = connect(s1.cookie);
  const so = connect(t2.cookie);
  await Promise.all([connected(st), connected(sl), connected(so)]);
  const learnerGot = collect(sl, 'seats:update');
  const otherGot = collect(so, 'seats:update');
  expect(await emit(sl, 'seats:watch', { courseId: courseA })).toMatchObject({ error: 'Forbidden', status: 403 });
  expect(await emit(so, 'seats:watch', { courseId: courseA })).toMatchObject({ status: 403 });
  // 학습자도 같은 과정 방(course:)에는 들어가 있다 — seats:update 는 거기로 가지 않는다
  expect(await emit(sl, 'course:join', { courseId: courseA })).toMatchObject({ ok: true });
  const w = await emit(st, 'seats:watch', { courseId: courseA });
  expect(w).toMatchObject({ ok: true, seats: [] });
  const got = collect<{ courseId: string; seat?: SeatDto; removed?: string }>(st, 'seats:update');

  const lab = seat(s1.id, courseA, '3번');
  await settle();
  expect(got).toHaveLength(1);
  expect(got[0]).toMatchObject({ courseId: courseA, seat: { labId: lab, userName: '학생1', online: true } });

  // 자원 보고 10번 연타 → 묶여서 한 번(마지막 값)
  got.length = 0;
  for (let i = 0; i < 10; i++) hub.report(lab, { cpu: i });
  await settle();
  expect(got).toHaveLength(1);
  expect(got[0].seat?.stats).toEqual({ cpu: 9 });

  // 연결 끊김 → online false
  got.length = 0;
  hub.setOnline(lab, false);
  await settle();
  expect(got.map((x) => x.seat?.online)).toEqual([false]);

  // 착석 끝 → removed
  got.length = 0;
  D.endSeatsForUser(s1.id, { courseId: courseA });
  await settle();
  expect(got).toEqual([{ courseId: courseA, removed: lab }]);

  expect(learnerGot).toEqual([]);
  expect(otherGot).toEqual([]);
});

test('자리 폐기(DELETE /api/courses/<id>/seats/<labId>): 강사·보조강사만 · 그 과정 자리만 · 폐기하면 seats:update removed · 앉은 사람 lab:mine seated=false', async () => {
  const del = (courseId: string, labId: string, origin = url) =>
    seatRoute.DELETE(new Request(`${url}/api/courses/${courseId}/seats/${labId}`, { method: 'DELETE', headers: { origin } }), { params: Promise.resolve({ id: courseId, labId }) });
  const st = connect(t1.cookie);
  const ss = connect(s1.cookie);
  await Promise.all([connected(st), connected(ss)]);
  expect(await emit(st, 'seats:watch', { courseId: courseA })).toMatchObject({ ok: true });
  const la = seat(s1.id, courseA, '5번');
  const lb = seat(s2.id, courseB, '6번');
  await settle();
  const got = collect<{ courseId: string; seat?: SeatDto; removed?: string }>(st, 'seats:update');
  const mine = collect<{ labId: string; seated: boolean }>(ss, 'lab:mine');

  as(null);
  expect((await del(courseA, la)).status).toBe(401);
  as(s1); // 앉은 본인이라도 학습자는 대시보드에서 폐기할 수 없다(자기 자리는 client leave)
  expect((await del(courseA, la)).status).toBe(403);
  as(t2); // 다른 과정 강사
  expect((await del(courseA, la)).status).toBe(403);
  as(t1);
  expect((await del(courseA, la, 'http://evil.example')).status).toBe(403); // 다른 출처
  expect((await del(courseA, lb)).status).toBe(404); // 다른 과정 자리
  expect((await del(courseA, 'NOT A LAB')).status).toBe(404);
  expect(D.currentSeat(la)).not.toBeNull();

  as(a1); // 보조강사도
  expect((await del(courseA, la)).status).toBe(200);
  expect(D.currentSeat(la)).toBeNull();
  expect(D.canOpenLab(s1.id, la)).toBeNull();
  expect((await del(courseA, la)).status).toBe(404); // 이미 폐기
  await settle();
  expect(got).toEqual([{ courseId: courseA, removed: la }]);
  expect(mine).toContainEqual(expect.objectContaining({ labId: la, seated: false }));
  D.endSeatsForUser(s2.id);
  await settle();
});

test('과정에서 내보낸 보조강사는 seats:update 를 더 받지 않는다', async () => {
  const sa = connect(a1.cookie);
  await connected(sa);
  expect(await emit(sa, 'seats:watch', { courseId: courseA })).toMatchObject({ ok: true });
  const got = collect(sa, 'seats:update');
  R.removeMember(courseA, a1.id, 'instructor');
  await wait(50);
  seat(s2.id, courseA, '4번');
  await settle();
  expect(got).toEqual([]);
  getDb().insert(schema.courseMembers).values({ courseId: courseA, userId: a1.id, role: 'assistant' }).run();
  D.endSeatsForUser(s2.id);
  await settle();
});

test('lab:mine: 앉으면 내 자리(연결·실습 출처), 옮기거나 끝나면 이전 자리 seated=false — 소켓 요청 lab:mine 도 같은 값', async () => {
  const sl = connect(s1.cookie);
  await connected(sl);
  const got = collect<Record<string, unknown>>(sl, 'lab:mine');
  expect(await emit(sl, 'lab:mine', { courseId: courseA })).toMatchObject({ ok: true, lab: null });
  expect(await emit(sl, 'lab:mine', { courseId: courseB })).toMatchObject({ status: 403 });

  const first = seat(s1.id, courseA, '5번');
  await settle();
  expect(got).toEqual([{ courseId: courseA, labId: first, seated: true, online: true, origin: `http://127.0.0.1:4${first.length}00`, ide: 'jupyter' }]);
  expect(await emit(sl, 'lab:mine', { courseId: courseA })).toMatchObject({ ok: true, lab: { labId: first, online: true, ide: 'jupyter' } });

  // 자원 보고만 바뀌면 다시 보내지 않는다
  got.length = 0;
  hub.report(first, { cpu: 1 });
  await settle();
  expect(got).toEqual([]);

  // 다른 자리로 옮김 → 이전 자리 끝 + 새 자리
  const second = seat(s1.id, courseA, '6번');
  await settle();
  expect(got).toContainEqual({ courseId: courseA, labId: first, seated: false, online: false, origin: null });
  expect(got).toContainEqual(expect.objectContaining({ labId: second, seated: true }));

  // 다른 사람이 그 자리에 앉음 → 나에게 seated=false
  got.length = 0;
  const code = D.issuePairCode(second);
  D.pairSeat(code, s2.id, courseA, { ip: 'local' });
  await settle();
  expect(got).toEqual([{ courseId: courseA, labId: second, seated: false, online: false, origin: null }]);
  D.endSeatsForUser(s2.id);
  await settle();
});

test('LAN 포트가 닫히면(끊긴 채 60초) 앉은 사람에게 lab:mine origin null, 다시 열리면 새 출처 — 끝난 자리는 feed 기록에서 지운다', async () => {
  const sl = connect(s1.cookie);
  await connected(sl);
  const lab = seat(s1.id, courseA, '7번');
  await settle();
  const got = collect<Record<string, unknown>>(sl, 'lab:mine');
  hub.setOnline(lab, false);
  await settle();
  expect(got).toEqual([{ courseId: courseA, labId: lab, seated: true, online: false, origin: `http://127.0.0.1:4${lab.length}00`, ide: 'jupyter' }]);
  setOrigin(lab, null);
  await settle();
  expect(got.at(-1)).toEqual({ courseId: courseA, labId: lab, seated: true, online: false, origin: null, ide: 'jupyter' });
  hub.online.add(lab);
  setOrigin(lab, 'http://127.0.0.1:4999');
  await settle();
  expect(got.at(-1)).toEqual({ courseId: courseA, labId: lab, seated: true, online: true, origin: 'http://127.0.0.1:4999', ide: 'jupyter' });
  D.endSeatsForUser(s1.id);
  await settle();
  expect(feed.tracked()).toBe(0);
});
