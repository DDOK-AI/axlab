import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// API 라우트는 getViewerOrNull() 로 로그인한 사람을 읽는다 — 테스트는 아래 값을 그 사람으로 쓴다(로그아웃 테스트만 실제 Better Auth).
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.spyOn(console, 'warn').mockImplementation(() => {});

const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const { createLearnerAccount, getAuth } = await import('@/server/auth');
const C = await import('@/server/courses');
const R = await import('@/server/roster');
const D = await import('@/server/devices');
const { markPeerHeaderSet, PEER_HEADER } = await import('@/server/peer');
const { setTunnelHub } = await import('@/server/tunnel/hub');
const { safeNextPath } = await import('@/lib/next-path');
const registerRoute = await import('@/app/api/devices/register/route');
const pairRoute = await import('@/app/api/devices/pair/route');
const pairCodeRoute = await import('@/app/api/devices/pair-code/route');
const leaveRoute = await import('@/app/api/devices/leave/route');
const authRoute = await import('@/app/api/auth/[...all]/route');
const { eq } = await import('drizzle-orm');

// 허브 대역: 착석 통지·연결 끊기를 기록한다
const sent: Array<[string, unknown]> = [];
const kicked: string[] = [];
const wsClosed: string[] = [];
setTunnelHub({
  sendSeat: (d: string, s: unknown) => (sent.push([d, s]), true),
  disconnect: (d: string) => (kicked.push(d), true),
  closeBrowserStreams: (d: string, u?: string) => (wsClosed.push(u ? `${d}:${u}` : d), 0),
} as never);
afterAll(() => setTunnelHub(undefined));

beforeEach(() => {
  D.deviceLimiter.reset();
  sent.length = 0;
  kicked.length = 0;
  wsClosed.length = 0;
  current = null;
});

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
for (const u of ['s1', 's2', 'a1']) addUser(u, u, 'learner');
const c1 = C.createCourse('t1', { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
const c2 = C.createCourse('t2', { name: '다른 과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
const member = (courseId: string, userId: string, role: 'learner' | 'assistant') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role }).run();
member(c1, 's1', 'learner');
member(c1, 's2', 'learner');
member(c1, 'a1', 'assistant');
member(c2, 's1', 'learner');

const reg = (info: Record<string, unknown> = {}, ip = 'local') => D.registerDevice({ name: '3번 자리', hostname: 'PC-03', os: 'windows', ide: 'jupyter', ...info }, { ip });
const seatOf = (deviceId: string) =>
  getDb()
    .select()
    .from(schema.deviceSeats)
    .where(eq(schema.deviceSeats.deviceId, deviceId))
    .all()
    .filter((s) => s.endedAt === null);

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test('등록: 토큰·페어 코드·labId 를 주고, DB 에는 해시만 남는다', async () => {
  const r = reg();
  expect(D.isValidLabId(r.labId)).toBe(true);
  expect(r.labId).toMatch(/^[a-z0-9]{20}$/);
  expect(r.labId).toBe(D.labIdFor(r.deviceId));
  expect(r.pairCode).toMatch(new RegExp(`^[${D.PAIR_CODE_ALPHABET}]{8}$`));
  const row = getDb().select().from(schema.devices).where(eq(schema.devices.id, r.deviceId)).get()!;
  expect(JSON.stringify(row)).not.toContain(r.token);
  expect(JSON.stringify(row)).not.toContain(r.pairCode);
  expect(row).toMatchObject({ name: '3번 자리', hostname: 'PC-03', os: 'windows', ide: 'jupyter', pairedAt: null, revokedAt: null });
  expect(await D.verifyToken(r.token)).toEqual({ deviceId: r.deviceId });
  expect(await D.verifyToken(r.token.slice(0, -1) + (r.token.endsWith('A') ? 'B' : 'A'))).toBeNull();
  expect(await D.verifyToken('')).toBeNull();
});

test('등록 입력 검증: 모르는 ide·제어문자·너무 긴 이름은 400', () => {
  expect(() => reg({ ide: 'emacs' })).toThrow(expect.objectContaining({ status: 400 }));
  expect(() => reg({ name: 'a\u0007b' })).toThrow(expect.objectContaining({ status: 400 }));
  expect(() => reg({ name: 'x'.repeat(41) })).toThrow(expect.objectContaining({ status: 400 }));
  expect(reg({ name: undefined, hostname: 'LAB-PC' })).toBeTruthy();
});

test('labId 형식: [a-z0-9-] 8~64자만', () => {
  expect(D.isValidLabId('abcdefgh')).toBe(true);
  expect(D.isValidLabId('ABCDEFGH')).toBe(false);
  expect(D.isValidLabId('abc;defg')).toBe(false);
  expect(D.isValidLabId('a/../bcdef')).toBe(false);
  expect(D.isValidLabId('short')).toBe(false);
  expect(D.isValidLabId('a'.repeat(65))).toBe(false);
  expect(D.isValidLabId(undefined)).toBe(false);
});

test('작업 폴더 이름(slug)은 id 에서 만든 소문자 ASCII', () => {
  for (const s of [D.userSlugOf('Kx9_한글/..'), D.courseSlugOf(c1)]) expect(s).toMatch(/^[a-z0-9-]{3,64}$/);
  expect(D.userSlugOf('AbC')).not.toBe(D.userSlugOf('abc'));
  expect(D.userSlugOf('s1')).toBe(D.userSlugOf('s1'));
});

test('페어 코드: 한 번만 쓰이고, 10분이 지나면 무효', () => {
  const now = Date.now();
  const a = reg();
  const r = D.pairSeat(a.pairCode, 's1', c1, { now });
  expect(r.labId).toBe(a.labId);
  expect(r.seat).toEqual({ userId: 's1', courseId: c1, userSlug: D.userSlugOf('s1'), courseSlug: D.courseSlugOf(c1) });
  expect(sent).toEqual([[a.deviceId, r.seat]]);
  expect(() => D.pairSeat(a.pairCode, 's2', c1, { now })).toThrow(expect.objectContaining({ status: 404, message: D.PAIR_FAILED }));

  const b = reg();
  expect(() => D.pairSeat(b.pairCode, 's2', c1, { now: now + D.PAIR_CODE_TTL_MS + 1000 })).toThrow(expect.objectContaining({ status: 404 }));
  // 소문자·하이픈·공백은 같은 코드로 받는다
  const loose = b.pairCode.slice(0, 4).toLowerCase() + '-' + b.pairCode.slice(4);
  expect(D.pairSeat(loose, 's2', c1, { now }).labId).toBe(b.labId);
});

test('새 페어 코드를 받으면 이전 코드는 무효', () => {
  const a = reg();
  const fresh = D.issuePairCode(a.deviceId);
  expect(() => D.pairSeat(a.pairCode, 's1', c1)).toThrow(expect.objectContaining({ status: 404 }));
  expect(D.pairSeat(fresh, 's1', c1).labId).toBe(a.labId);
});

test('소속이 아닌 과정으로는 앉지 못한다(403) — 코드는 남는다', () => {
  const a = reg();
  expect(() => D.pairSeat(a.pairCode, 's2', c2)).toThrow(expect.objectContaining({ status: 403 }));
  expect(D.pairSeat(a.pairCode, 's2', c1).labId).toBe(a.labId);
});

test('canOpenLab: 본인 owner · 같은 과정 강사·보조강사 staff · 다른 교육생·다른 과정 강사 null', () => {
  const a = reg();
  D.pairSeat(a.pairCode, 's1', c1);
  expect(D.canOpenLab('s1', a.labId)).toBe('owner');
  expect(D.canOpenLab('t1', a.labId)).toBe('staff');
  expect(D.canOpenLab('a1', a.labId)).toBe('staff');
  expect(D.canOpenLab('s2', a.labId)).toBeNull();
  expect(D.canOpenLab('t2', a.labId)).toBeNull(); // s1 은 c2 소속이지만 이 착석은 c1
  expect(D.canOpenLab('nobody', a.labId)).toBeNull();
  expect(D.canOpenLab('s1', 'bad;id')).toBeNull();
  // 착석 없는 자리
  const b = reg();
  expect(D.canOpenLab('s1', b.labId)).toBeNull();
  expect(D.canOpenLab('t1', b.labId)).toBeNull();
});

test('자리 교대: 새 사람이 페어링하면 이전 사람은 바로 못 연다', () => {
  const a = reg();
  D.pairSeat(a.pairCode, 's1', c1);
  D.pairSeat(D.issuePairCode(a.deviceId), 's2', c1);
  expect(D.canOpenLab('s1', a.labId)).toBeNull();
  expect(D.canOpenLab('s2', a.labId)).toBe('owner');
  expect(seatOf(a.deviceId)).toHaveLength(1);
});

test('한 사람 한 자리: 다른 자리에 앉으면 이전 자리 착석이 끝나고 그 client 에 알린다', () => {
  const a = reg();
  const b = reg();
  D.pairSeat(a.pairCode, 's1', c1);
  sent.length = 0;
  D.pairSeat(b.pairCode, 's1', c1);
  expect(D.canOpenLab('s1', a.labId)).toBeNull();
  expect(D.canOpenLab('s1', b.labId)).toBe('owner');
  expect(seatOf(a.deviceId)).toHaveLength(0);
  expect(sent).toEqual([
    [a.deviceId, null],
    [b.deviceId, expect.objectContaining({ userId: 's1' })],
  ]);
  expect(D.currentSeat(a.deviceId)).toBeNull();
  expect(D.currentSeat(b.deviceId)).toMatchObject({ userId: 's1', courseId: c1 });
});

test('과정에서 내보내면 그 과정 착석이 끝난다', () => {
  const a = reg();
  D.pairSeat(a.pairCode, 's2', c1);
  sent.length = 0;
  wsClosed.length = 0;
  R.removeMember(c1, 's2', 'instructor');
  expect(D.canOpenLab('s2', a.labId)).toBeNull();
  expect(D.canOpenLab('t1', a.labId)).toBeNull();
  expect(sent).toEqual([[a.deviceId, null]]);
  expect(wsClosed).toContain(a.deviceId); // 착석 끝 → 그 자리 브라우저 WS 모두
  member(c1, 's2', 'learner');
});

test('보조강사를 내보내면 그 과정 착석 자리들에 그 사람이 연 실습 WS 만 닫는다', () => {
  const a = reg();
  D.pairSeat(a.pairCode, 's1', c1);
  wsClosed.length = 0;
  R.removeMember(c1, 'a1', 'instructor');
  expect(wsClosed).toEqual([`${a.deviceId}:a1`]);
  member(c1, 'a1', 'assistant');
  D.endSeatsForUser('s1');
});

test('자리 폐기: 토큰 verify 실패 · 착석 종료 · 터널 끊김 · 페어 코드 무효', async () => {
  const a = reg();
  D.pairSeat(a.pairCode, 's1', c1);
  const code = D.issuePairCode(a.deviceId);
  sent.length = 0;
  D.revokeDevice(a.deviceId);
  expect(await D.verifyToken(a.token)).toBeNull();
  expect(D.canOpenLab('s1', a.labId)).toBeNull();
  expect(D.currentSeat(a.deviceId)).toBeNull();
  expect(sent).toEqual([[a.deviceId, null]]);
  expect(kicked).toEqual([a.deviceId]);
  expect(wsClosed).toContain(a.deviceId); // 열린 브라우저 WS 도 닫는다
  expect(() => D.pairSeat(code, 's1', c1)).toThrow(expect.objectContaining({ status: 404 }));
  expect(() => D.issuePairCode(a.deviceId)).toThrow(expect.objectContaining({ status: 404 }));
});

test('강사 자리 폐기(revokeSeatAsStaff): 그 과정 강사·보조강사만, 그 과정 자리만 — 토큰 무효·착석 끝·터널 4001 로 끊음', async () => {
  const { CLOSE } = await import('@/server/tunnel/protocol');
  const codes: number[] = [];
  setTunnelHub({
    sendSeat: (d: string, s: unknown) => (sent.push([d, s]), true),
    disconnect: (d: string, code: number) => (kicked.push(d), codes.push(code), true),
    closeBrowserStreams: (d: string) => (wsClosed.push(d), 0),
  } as never);
  try {
    const a = reg();
    D.pairSeat(a.pairCode, 's1', c1);
    const b = reg({ name: '다른 과정 자리' });
    D.pairSeat(b.pairCode, 's1', c2); // s1 은 b 로 옮겨 앉았다 — a 의 착석은 끝
    const c = reg({ name: '4번 자리' });
    D.pairSeat(c.pairCode, 's2', c1);
    sent.length = 0;
    kicked.length = 0;
    expect(() => D.revokeSeatAsStaff(c1, c.labId, 's1')).toThrow(expect.objectContaining({ status: 403 })); // 학습자
    expect(() => D.revokeSeatAsStaff(c1, c.labId, 't2')).toThrow(expect.objectContaining({ status: 403 })); // 다른 과정 강사
    expect(() => D.revokeSeatAsStaff(c1, b.labId, 't1')).toThrow(expect.objectContaining({ status: 404 })); // 다른 과정 자리
    expect(() => D.revokeSeatAsStaff(c1, a.labId, 't1')).toThrow(expect.objectContaining({ status: 404 })); // 끝난 착석
    expect(() => D.revokeSeatAsStaff(c1, 123, 't1')).toThrow(expect.objectContaining({ status: 404 }));
    expect(kicked).toEqual([]);
    D.revokeSeatAsStaff(c1, c.labId, 'a1');
    expect(await D.verifyToken(c.token)).toBeNull();
    expect(D.currentSeat(c.deviceId)).toBeNull();
    expect(sent).toEqual([[c.deviceId, null]]);
    expect(kicked).toEqual([c.deviceId]);
    expect(codes).toEqual([CLOSE.revoked]);
    expect(CLOSE.revoked).toBe(4001);
    expect(() => D.revokeSeatAsStaff(c1, c.labId, 't1')).toThrow(expect.objectContaining({ status: 404 }));
  } finally {
    setTunnelHub({
      sendSeat: (d: string, s: unknown) => (sent.push([d, s]), true),
      disconnect: (d: string) => (kicked.push(d), true),
      closeBrowserStreams: (d: string, u?: string) => (wsClosed.push(u ? `${d}:${u}` : d), 0),
    } as never);
    D.endSeatsForUser('s1');
  }
});

test('한 번도 페어링하지 않은 자리는 1시간 뒤 토큰 무효·정리되고 열린 터널도 끊긴다(페어링한 자리는 남는다)', async () => {
  expect(D.UNPAIRED_TTL_MS).toBe(60 * 60 * 1000);
  const now = Date.now();
  const old = reg();
  const kept = reg();
  D.pairSeat(kept.pairCode, 's2', c1);
  const later = now + D.UNPAIRED_TTL_MS + 1000;
  expect(await D.verifyToken(old.token, later)).toBeNull();
  expect(await D.verifyToken(kept.token, later)).toEqual({ deviceId: kept.deviceId });
  expect(D.sweepDevices(later)).toBeGreaterThanOrEqual(1);
  expect(kicked).toContain(old.deviceId);
  expect(kicked).not.toContain(kept.deviceId);
  expect(getDb().select().from(schema.devices).where(eq(schema.devices.id, old.deviceId)).get()).toBeUndefined();
  expect(getDb().select().from(schema.devices).where(eq(schema.devices.id, kept.deviceId)).get()).toBeTruthy();
});

const unpairedCount = () => getDb().select().from(schema.devices).all().filter((d) => d.pairedAt === null && d.revokedAt === null).length;
const ipOf = (i: number) => `10.1.${i >> 5}.${i & 31}`;

test('페어링 안 된 자리 총수가 한도면 거부하지 않고 가장 오래된 것을 지운다(터널도 끊음)', () => {
  D.sweepDevices(Date.now() + D.UNPAIRED_TTL_MS + 1000);
  const first = D.registerDevice({}, { ip: ipOf(0), now: Date.now() - 1000 });
  for (let i = unpairedCount(); i < D.MAX_UNPAIRED_DEVICES; i++) D.registerDevice({}, { ip: ipOf(i) });
  expect(unpairedCount()).toBe(D.MAX_UNPAIRED_DEVICES);
  kicked.length = 0;
  const fresh = D.registerDevice({}, { ip: '10.2.0.1' });
  expect(unpairedCount()).toBe(D.MAX_UNPAIRED_DEVICES);
  expect(getDb().select().from(schema.devices).where(eq(schema.devices.id, first.deviceId)).get()).toBeUndefined();
  expect(kicked).toEqual([first.deviceId]);
  expect(getDb().select().from(schema.devices).where(eq(schema.devices.id, fresh.deviceId)).get()).toBeTruthy();
  D.sweepDevices(Date.now() + D.UNPAIRED_TTL_MS + 1000);
});

test('IP 당 페어링 안 된 자리 수 제한 · IP 를 모르면 전체 등록 빈도 제한', () => {
  for (let i = 0; i < D.MAX_UNPAIRED_PER_IP; i++) D.registerDevice({}, { ip: '10.3.0.1' });
  D.deviceLimiter.reset(); // 빈도 한도와 구분 — 남은 것은 미페어 자리 수
  expect(() => D.registerDevice({}, { ip: '10.3.0.1' })).toThrow(expect.objectContaining({ status: 429, message: 'Too many unpaired devices' }));
  expect(D.registerDevice({}, { ip: '10.3.0.2' }).token).toBeTruthy();
  D.sweepDevices(Date.now() + D.UNPAIRED_TTL_MS + 1000);

  D.deviceLimiter.reset();
  for (let i = 0; i < D.REGISTER_MAX_UNKNOWN_IP; i++) D.registerDevice({}, { ip: 'local' });
  expect(() => D.registerDevice({}, { ip: 'local' })).toThrow(expect.objectContaining({ status: 429, message: 'Too many registrations' }));
  expect(D.registerDevice({}, { ip: '10.3.0.3' }).token).toBeTruthy();
  D.sweepDevices(Date.now() + D.UNPAIRED_TTL_MS + 1000);
});

test('틀린 페어 코드: 사용자 당 10회면 그 사용자만 429, IP 한도는 넉넉히(NAT 교육장)', () => {
  const a = reg();
  for (let i = 0; i < D.PAIR_MAX_FAILS_PER_USER; i++) {
    expect(() => D.pairSeat('ZZZZZZZZ', 's2', c1, { ip: '10.0.0.9' })).toThrow(expect.objectContaining({ status: 404 }));
  }
  expect(() => D.pairSeat(a.pairCode, 's2', c1, { ip: '10.0.0.9' })).toThrow(expect.objectContaining({ status: 429 }));
  // 같은 IP(같은 교육장 NAT)의 다른 사람은 그대로
  expect(D.pairSeat(a.pairCode, 's1', c1, { ip: '10.0.0.9' }).labId).toBe(a.labId);

  D.deviceLimiter.reset();
  const b = reg();
  for (let i = 0; i < D.PAIR_MAX_FAILS_PER_IP; i++) {
    expect(() => D.pairSeat('ZZZZZZZZ', 'x' + i, c1, { ip: '10.0.0.8' })).toThrow(expect.objectContaining({ status: 404 }));
  }
  expect(() => D.pairSeat(b.pairCode, 's1', c1, { ip: '10.0.0.8' })).toThrow(expect.objectContaining({ status: 429 }));
  expect(D.pairSeat(b.pairCode, 's1', c1, { ip: '10.0.0.7' }).labId).toBe(b.labId);
});

test('/pair 미리보기 실패는 사용자 칸만 센다(IP 칸 아님) · 다른 자리 착석 여부만 알려 준다', () => {
  for (let i = 0; i < D.PAIR_MAX_FAILS_PER_IP + 5; i++) expect(D.previewPairCode('ZZZZZZZZ', 'p' + i, { ip: '10.0.3.1' })).toBeNull();
  const a = reg();
  expect(D.previewPairCode(a.pairCode, 'nobody', { ip: '10.0.3.1' })).toEqual({ name: '3번 자리', hostname: 'PC-03', os: 'windows', seatedElsewhere: false });

  for (let i = 0; i < D.PAIR_MAX_FAILS_PER_USER; i++) expect(D.previewPairCode('ZZZZZZZZ', 'nobody', { ip: '10.0.4.' + i })).toBeNull();
  expect(() => D.previewPairCode(a.pairCode, 'nobody', { ip: '10.0.5.1' })).toThrow(expect.objectContaining({ status: 429 }));

  const b = reg();
  D.pairSeat(b.pairCode, 's1', c1);
  expect(D.previewPairCode(a.pairCode, 's1')?.seatedElsewhere).toBe(true);
  expect(D.previewPairCode(D.issuePairCode(b.deviceId), 's1')?.seatedElsewhere).toBe(false);
});

test('비밀번호 초기화(명단)는 그 사람의 착석을 끝낸다', async () => {
  const u = await createLearnerAccount({ username: '초기화자리', name: '초기화자리', password: 'secret1', createdByCourseId: c1 });
  member(c1, u.id, 'learner');
  const a = reg();
  D.pairSeat(a.pairCode, u.id, c1);
  sent.length = 0;
  await R.resetLearnerPassword(c1, u.id, 'newpass1', 't1');
  expect(D.canOpenLab(u.id, a.labId)).toBeNull();
  expect(sent).toEqual([[a.deviceId, null]]);
});

test('비밀번호 바꾸기(admin set-user-password)는 성공했을 때만 착석을 끝낸다', async () => {
  const admin = await createLearnerAccount({ username: '관리자자리', name: '관리자', password: 'secret1' });
  getDb().update(schema.users).set({ role: 'admin' }).where(eq(schema.users.id, admin.id)).run();
  const target = await createLearnerAccount({ username: '대상자리', name: '대상', password: 'secret1' });
  member(c1, target.id, 'learner');
  const a = reg();
  D.pairSeat(a.pairCode, target.id, c1);
  const api = getAuth().api;
  // 실패(권한 없음 — 세션 없이) → 착석 그대로
  await expect(api.setUserPassword({ body: { userId: target.id, newPassword: 'newpass1' } })).rejects.toBeTruthy();
  expect(D.canOpenLab(target.id, a.labId)).toBe('owner');
  const signIn = await api.signInUsername({ body: { username: '관리자자리', password: 'secret1' }, asResponse: true });
  const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  await api.setUserPassword({ body: { userId: target.id, newPassword: 'newpass1' }, headers: new Headers({ cookie }) });
  expect(D.canOpenLab(target.id, a.labId)).toBeNull();
});

test('POST /api/devices/register: 브라우저 없이(Origin 없음) 등록 · 다른 출처 403 · IP 당 빈도 제한', async () => {
  markPeerHeaderSet();
  try {
    const ok = await registerRoute.POST(post('/api/devices/register', { name: 'A', ide: 'code-server' }, { [PEER_HEADER]: '10.0.0.21' }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const j = (await ok.json()) as { token: string; pairCode: string; labId: string; pairPath: string };
    expect(j.pairPath).toBe('/pair?code=' + j.pairCode);
    expect(await D.verifyToken(j.token)).toEqual({ deviceId: j.labId });

    const xo = await registerRoute.POST(post('/api/devices/register', {}, { origin: 'http://evil.example', [PEER_HEADER]: '10.0.0.21' }));
    expect(xo.status).toBe(403);
    expect((await registerRoute.POST(post('/api/devices/register', ['x'], { [PEER_HEADER]: '10.0.0.21' }))).status).toBe(400);

    for (let i = 1; i < D.REGISTER_MAX_PER_IP; i++) {
      expect((await registerRoute.POST(post('/api/devices/register', {}, { [PEER_HEADER]: '10.0.0.22' }))).status).toBe(200);
    }
    expect((await registerRoute.POST(post('/api/devices/register', {}, { [PEER_HEADER]: '10.0.0.22' }))).status).toBe(200);
    expect((await registerRoute.POST(post('/api/devices/register', {}, { [PEER_HEADER]: '10.0.0.22' }))).status).toBe(429);
    expect((await registerRoute.POST(post('/api/devices/register', {}, { [PEER_HEADER]: '10.0.0.23' }))).status).toBe(200);
  } finally {
    markPeerHeaderSet(false);
  }
});

test('POST /api/devices/pair: 로그인 필요 · 다른 출처 403 · 페어링', async () => {
  const a = reg();
  expect((await pairRoute.POST(post('/api/devices/pair', { code: a.pairCode, courseId: c1 }))).status).toBe(401);
  current = { userId: 's1', name: 's1', kind: 'account' };
  expect((await pairRoute.POST(post('/api/devices/pair', { code: a.pairCode, courseId: c1 }, { origin: 'http://10.0.0.5:3001' }))).status).toBe(403);
  expect((await pairRoute.POST(post('/api/devices/pair', { code: 'ZZZZZZZZ', courseId: c1 }, { origin: BASE }))).status).toBe(404);
  const r = await pairRoute.POST(post('/api/devices/pair', { code: a.pairCode, courseId: c1 }, { origin: BASE }));
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ labId: a.labId, courseId: c1 });
  expect(D.canOpenLab('s1', a.labId)).toBe('owner');
});

test('device 토큰 API: 새 페어 코드 · 자리 폐기(leave) — Bearer 없거나 틀리면 401', async () => {
  const a = reg();
  const bearer = { authorization: 'Bearer ' + a.token };
  expect((await pairCodeRoute.POST(post('/api/devices/pair-code'))).status).toBe(401);
  expect((await pairCodeRoute.POST(post('/api/devices/pair-code', undefined, { authorization: 'Bearer nope' }))).status).toBe(401);
  const r = await pairCodeRoute.POST(post('/api/devices/pair-code', undefined, bearer));
  expect(r.status).toBe(200);
  const { pairCode } = (await r.json()) as { pairCode: string };
  expect(() => D.pairSeat(a.pairCode, 's1', c1)).toThrow(expect.objectContaining({ status: 404 }));
  D.pairSeat(pairCode, 's1', c1);

  expect((await leaveRoute.POST(post('/api/devices/leave'))).status).toBe(401);
  expect((await leaveRoute.POST(post('/api/devices/leave', undefined, bearer))).status).toBe(200);
  expect(D.canOpenLab('s1', a.labId)).toBeNull();
  expect((await pairCodeRoute.POST(post('/api/devices/pair-code', undefined, bearer))).status).toBe(401);
});

test('새 페어 코드 요청에 client 가 지금 쓰는 IDE 를 실으면 자리 IDE 를 바꾼다(--ide 로 다시 join) — 형식 밖은 400, 없으면 그대로', async () => {
  const a = reg();
  const bearer = { authorization: 'Bearer ' + a.token };
  const ideOf = () => getDb().select({ ide: schema.devices.ide }).from(schema.devices).where(eq(schema.devices.id, a.deviceId)).get()!.ide;
  expect((await pairCodeRoute.POST(post('/api/devices/pair-code', { ide: 'vscode' }, bearer))).status).toBe(200);
  expect(ideOf()).toBe('vscode');
  expect((await pairCodeRoute.POST(post('/api/devices/pair-code', { ide: 'emacs' }, bearer))).status).toBe(400);
  expect((await pairCodeRoute.POST(post('/api/devices/pair-code', undefined, bearer))).status).toBe(200);
  expect(ideOf()).toBe('vscode');
});

test('로그아웃(Better Auth sign-out)하면 그 사람의 착석이 끝나고 client 에 알린다', async () => {
  const u = await createLearnerAccount({ username: '자리테스트', name: '자리테스트', password: 'secret1' });
  member(c1, u.id, 'learner');
  const signIn = await authRoute.POST(
    new Request(BASE + '/api/auth/sign-in/username', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ username: '자리테스트', password: 'secret1' }),
    }),
  );
  expect(signIn.status).toBe(200);
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const a = reg();
  D.pairSeat(a.pairCode, u.id, c1);
  expect(D.canOpenLab(u.id, a.labId)).toBe('owner');
  sent.length = 0;
  const out = await authRoute.POST(new Request(BASE + '/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, cookie }, body: '{}' }));
  expect(out.status).toBe(200);
  expect(D.canOpenLab(u.id, a.labId)).toBeNull();
  expect(D.canOpenLab('t1', a.labId)).toBeNull();
  expect(sent).toEqual([[a.deviceId, null]]);
});

test('?next= 는 같은 출처 상대 경로만(열린 리다이렉트 금지 — 정규화 뒤에도)', () => {
  expect(safeNextPath('/pair?code=ABCD2345')).toBe('/pair?code=ABCD2345');
  expect(safeNextPath('/courses')).toBe('/courses');
  expect(safeNextPath('/a/../courses')).toBe('/courses');
  for (const bad of [
    '//evil.example/x', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', 'pair', '', '/a\nb', '/\t/evil.example',
    '/.//evil.com', '/a/..//evil.com', '/%2e//evil.com', '/%2E//evil.com', '/%2E%2e//evil.com', '/%2f/evil.com', '/%2F/evil.com', '/%5c/evil.com',
    null, 42, '/' + 'a'.repeat(600),
  ]) {
    expect(safeNextPath(bad), String(bad)).toBeNull();
  }
});

test('틀 넣기 막기: LMS 는 같은 출처만, /pair·/login 은 아무도, 교안 파일은 자기 CSP', async () => {
  const { frameHeaders } = await import('@/lib/frame-headers');
  const { buildCustomRoute } = await import('next/dist/lib/build-custom-route');
  const rules = frameHeaders().map((r) => ({ ...r, re: new RegExp(buildCustomRoute('header', r).regex) }));
  // Next 처럼: 맞는 규칙을 차례로 적용(같은 키는 뒤의 것이 이긴다)
  const headersFor = (path: string) => {
    const out: Record<string, string> = {};
    for (const r of rules) if (r.re.test(path)) for (const h of r.headers) out[h.key.toLowerCase()] = h.value;
    return out;
  };
  const self = { 'content-security-policy': "frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN' };
  const none = { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' };
  for (const p of ['/', '/courses', '/courses/abc/learn', '/api/devices/pair', '/api/courses/abc/files', '/setup']) expect(headersFor(p), p).toEqual(self);
  for (const p of ['/pair', '/login']) expect(headersFor(p), p).toEqual(none);
  expect(headersFor('/api/courses/abc/deck/key/index.html')).toEqual({});
  const next = (await import('../next.config')).default;
  // next.config 는 틀 넣기 방어(frameHeaders) 뒤에 모든 경로용 심층 방어 머리글(nosniff·Referrer-Policy)을 덧붙인다 — 틀 넣기 규칙은 그대로
  const all = await next.headers!();
  expect(all.slice(0, frameHeaders().length)).toEqual(frameHeaders());
  expect(all.slice(frameHeaders().length)).toEqual([{ source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }] }]);
});
