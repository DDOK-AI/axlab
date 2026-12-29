import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// API 라우트는 getViewerOrNull() 로 로그인한 사람을 읽는다 — 테스트는 아래 값을 그 사람으로 쓴다.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
const notify = vi.fn();
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: (id: string) => notify(id) }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const listRoute = await import('@/app/api/courses/route');
const oneRoute = await import('@/app/api/courses/[id]/route');
const joinRoute = await import('@/app/api/courses/join/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner', isAnonymous = false) {
  const now = new Date();
  getDb()
    .insert(schema.users)
    .values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind, isAnonymous })
    .run();
}
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('s1', '학생계정', 'learner');
addUser('anon1', '익명', 'learner', true);

const as = (userId: string | null, kind: 'account' | 'anonymous' = 'account') => {
  current = userId ? { userId, name: userId, kind } : null;
};
const req = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://10.0.0.5:3000${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const basic = { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' };

let limiterNow = 0;
beforeEach(() => {
  C.joinLimiter.reset();
  limiterNow = 1_000_000;
  C.joinLimiter.setClock(() => limiterNow);
});

test('만들기: 만든 사람은 instructor, 그 사람 목록에만 보이고 기본 채널 3개가 생긴다', () => {
  const c = C.createCourse('t1', basic);
  expect(c.name).toBe('딥러닝 입문');
  const mine = C.listCourses('t1');
  expect(mine.map((x) => x.id)).toContain(c.id);
  expect(mine.find((x) => x.id === c.id)).toMatchObject({ title: '딥러닝 입문', role: 'instructor', teacher: '김강사', start: '2026.11.02', end: '11.20' });
  expect(C.listCourses('t2').map((x) => x.id)).not.toContain(c.id);
  const chs = getDb().select().from(schema.channels).where(eq(schema.channels.courseId, c.id)).all();
  expect(chs.map((x) => [x.name, x.posting]).sort()).toEqual([['공지사항', 'staff'], ['자유', 'all'], ['질문-답변', 'all']].sort());
});

test('강사 계정이 아니면 과정을 만들 수 없다(403) — 함수와 POST 둘 다', async () => {
  expect(() => C.createCourse('s1', basic)).toThrowError(expect.objectContaining({ status: 403 }));
  as('anon1', 'anonymous');
  expect((await listRoute.POST(req('/api/courses', 'POST', basic))).status).toBe(403);
  as(null);
  expect((await listRoute.POST(req('/api/courses', 'POST', basic))).status).toBe(401);
  as('t1');
  expect((await listRoute.POST(req('/api/courses', 'POST', { ...basic, endDate: '2026-11-01' }))).status).toBe(400);
  const ok = await listRoute.POST(req('/api/courses', 'POST', { ...basic, ide: 'VS Code' }));
  expect(ok.status).toBe(201);
  const body = await ok.json();
  expect(body.course).toMatchObject({ title: '딥러닝 입문', ide: 'VS Code', role: 'instructor' });
});

test('다른 사용자는 getCourseForViewer 가 null, API 는 403', async () => {
  const c = C.createCourse('t1', basic);
  expect(C.getCourseForViewer(c.id, 't2')).toBeNull();
  expect(C.getCourseForViewer(c.id, 't1')?.role).toBe('instructor');
  as('t2');
  expect((await oneRoute.GET(req(`/api/courses/${c.id}`), ctx(c.id))).status).toBe(403);
  expect((await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { basic: { name: 'x' } }), ctx(c.id))).status).toBe(403);
});

test('같은 PIN 을 두 과정에 저장하면 409', async () => {
  const a = C.createCourse('t1', basic);
  const b = C.createCourse('t1', { ...basic, name: '두 번째' });
  await C.updateCourse(a.id, { entry: { pin: '123456', password: '1234' } });
  await expect(C.updateCourse(b.id, { entry: { pin: '123456' } })).rejects.toThrowError(expect.objectContaining({ status: 409 }));
  as('t1');
  const res = await oneRoute.PATCH(req(`/api/courses/${b.id}`, 'PATCH', { entry: { pin: '123456' } }), ctx(b.id));
  expect(res.status).toBe(409);
  // 형식이 틀린 PIN·비밀번호는 400
  expect((await oneRoute.PATCH(req(`/api/courses/${b.id}`, 'PATCH', { entry: { pin: '12345' } }), ctx(b.id))).status).toBe(400);
  expect((await oneRoute.PATCH(req(`/api/courses/${b.id}`, 'PATCH', { entry: { password: '12a4' } }), ctx(b.id))).status).toBe(400);
});

test('입장 비밀번호는 해시로 저장하고 GET 으로 돌려주지 않는다', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '222333', password: '4321' } });
  const row = getDb().select().from(schema.courses).where(eq(schema.courses.id, c.id)).get()!;
  // 해시 모양(scrypt$<salt 16바이트 hex>$<32바이트 hex>) — 짧은 숫자가 무작위 hex 에 우연히 들어갈 수 있어 부분 문자열로는 보지 않는다
  expect(row.entryPasswordHash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  expect(row.entryPasswordHash).not.toBe('4321');
  as('t1');
  const res = await oneRoute.GET(req(`/api/courses/${c.id}`), ctx(c.id));
  const text = await res.text();
  expect(text).not.toContain(row.entryPasswordHash!);
  // 응답의 어떤 값도 평문 비밀번호가 아니고, 비밀번호·해시 칸이 없다(id 같은 hex 에 우연히 숫자가 들어갈 수 있어 값 단위로 본다)
  const values: unknown[] = [];
  JSON.parse(text, (k, v) => (values.push(v), v));
  expect(values).not.toContain('4321');
  expect(text).not.toMatch(/"(entryPassword|entryPasswordHash|password)"/);
  expect(JSON.parse(text).course).toMatchObject({ pin: '222333', hasEntryPassword: true });
});

test('새 PIN 생성(regenPin)은 겹치지 않는 6자리를 저장한다 — 입장 비밀번호가 없으면 400', async () => {
  const c = C.createCourse('t1', basic);
  await expect(C.updateCourse(c.id, { entry: { regenPin: true } })).rejects.toThrowError(expect.objectContaining({ status: 400, message: C.ENTRY_PASSWORD_REQUIRED }));
  // 같은 요청에 비밀번호가 있으면 된다
  const out = await C.updateCourse(c.id, { entry: { regenPin: true, password: '1234' } });
  expect(out.pin).toMatch(/^\d{6}$/);
  // 이미 비밀번호가 있으면 PIN 만 바꿔도 된다
  expect((await C.updateCourse(c.id, { entry: { regenPin: true } })).pin).toMatch(/^\d{6}$/);
});

test('입장 비밀번호 없이 PIN 만 저장하면 400 (함수·API)', async () => {
  const c = C.createCourse('t1', basic);
  await expect(C.updateCourse(c.id, { entry: { pin: '909090' } })).rejects.toThrowError(expect.objectContaining({ status: 400 }));
  as('t1');
  const r = await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { entry: { pin: '909090' } }), ctx(c.id));
  expect(r.status).toBe(400);
  expect(await r.json()).toEqual({ error: C.ENTRY_PASSWORD_REQUIRED });
  expect(C.getCourseForViewer(c.id, 't1')?.course.pin).toMatch(/^\d{6}$/);
  const ok = await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { entry: { pin: '909090', password: '1212' } }), ctx(c.id));
  expect(ok.status).toBe(200);
});

test('joinByPin 성공 → learner 로 목록에 보이고, 익명 사용자는 닉네임이 이름이 된다', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '555666', password: '0007' } });
  as('anon1', 'anonymous');
  const res = await joinRoute.POST(req('/api/courses/join', 'POST', { pin: '555666', password: '0007', nick: '  용감한 수달 ' }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ courseId: c.id });
  const mine = C.listCourses('anon1').find((x) => x.id === c.id);
  expect(mine?.role).toBe('learner');
  expect(C.getCourseForViewer(c.id, 'anon1')?.role).toBe('learner');
  const u = getDb().select().from(schema.users).where(eq(schema.users.id, 'anon1')).get()!;
  expect(u.name).toBe('용감한 수달');
  // 계정 사용자는 닉네임으로 이름이 바뀌지 않는다
  await C.joinByPin('s1', '555666', '0007', '바뀐이름', { ip: '1.1.1.1' });
  expect(getDb().select().from(schema.users).where(eq(schema.users.id, 's1')).get()!.name).toBe('학생계정');
  // 이미 강사인 과정에 PIN 으로 들어와도 역할은 그대로
  await C.joinByPin('t1', '555666', '0007', '', { ip: '1.1.1.1' });
  expect(C.getCourseForViewer(c.id, 't1')?.role).toBe('instructor');
});

test('없는 PIN·꺼진 PIN·틀린 비밀번호는 모두 같은 403·같은 본문, 로그인 안 했으면 401', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '777888', password: '1111' } });
  as('anon1', 'anonymous');
  const unknown = await joinRoute.POST(req('/api/courses/join', 'POST', { pin: '000001', password: '1111', nick: 'a' }));
  const wrong = await joinRoute.POST(req('/api/courses/join', 'POST', { pin: '777888', password: '2222', nick: 'a' }));
  expect(unknown.status).toBe(403);
  expect(wrong.status).toBe(403);
  const body = await unknown.text();
  expect(await wrong.text()).toBe(body);
  await C.updateCourse(c.id, { entry: { pinEnabled: false } });
  const off = await joinRoute.POST(req('/api/courses/join', 'POST', { pin: '777888', password: '1111', nick: 'a' }));
  expect(off.status).toBe(403);
  expect(await off.text()).toBe(body);
  as(null);
  expect((await joinRoute.POST(req('/api/courses/join', 'POST', { pin: '777888', password: '1111', nick: 'a' }))).status).toBe(401);
});

async function withTrustProxy<T>(fn: () => Promise<T>): Promise<T> {
  process.env.AXLAB_TRUST_PROXY = 'true';
  try {
    return await fn();
  } finally {
    delete process.env.AXLAB_TRUST_PROXY;
  }
}
const join = (pin: string, password: string, headers: Record<string, string> = {}) =>
  joinRoute.POST(req('/api/courses/join', 'POST', { pin, password, nick: 'a' }, headers));
// 실패만 일으킬 때는 DB 에 없는 사용자 id 도 된다(사용자 확인은 PIN·비밀번호가 맞은 뒤)
const joinAs = (userId: string, pin: string, password: string, headers: Record<string, string> = {}) => {
  as(userId, 'anonymous');
  return join(pin, password, headers);
};

test('IP 를 모르면(AXLAB_TRUST_PROXY 없음, 헤더를 바꿔 보내도 local) PIN·IP 한도는 쓰지 않고, 한 PIN 50회 실패 뒤 51회째 429, 10분 뒤 풀린다', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '313131', password: '9999' } });
  for (let i = 0; i < 50; i++) {
    // 사용자마다 한 번씩(사용자 한도 20 아래) — 헤더는 바꿔도 무시된다
    const r = await joinAs(`spoof${i}`, '313131', '0000', { 'x-forwarded-for': `203.0.113.${i}`, 'cf-connecting-ip': `192.0.2.${i}` });
    expect(r.status).toBe(403);
  }
  as('anon1', 'anonymous');
  expect((await join('313131', '9999', { 'x-forwarded-for': '203.0.113.99', 'cf-connecting-ip': '192.0.2.99' })).status).toBe(429);
  limiterNow += 10 * 60 * 1000;
  expect((await join('313131', '9999')).status).toBe(200);
});

test('한 사용자가 PIN 21개를 돌아가며 실패하면 21회째는 429 (다른 사용자는 된다)', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '121212', password: '3434' } });
  for (let i = 0; i < 20; i++) expect((await joinAs('walker', String(400000 + i), '0000')).status).toBe(403);
  // 21번째 — 다른(맞는) PIN·맞는 비밀번호여도 막힌다
  expect((await joinAs('walker', '121212', '3434')).status).toBe(429);
  as('anon1', 'anonymous');
  expect((await join('121212', '3434')).status).toBe(200);
});

test('AXLAB_TRUST_PROXY=true: 한 IP 에서 여러 사용자가 PIN 31개째 실패하면 429, 다른 IP 는 된다', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '151515', password: '5656' } });
  await withTrustProxy(async () => {
    const ip = { 'cf-connecting-ip': '192.0.2.77' };
    for (let i = 0; i < 30; i++) expect((await joinAs(`u${i}`, String(500000 + i), '0000', ip)).status).toBe(403);
    expect((await joinAs('fresh', '151515', '5656', ip)).status).toBe(429);
    as('anon1', 'anonymous');
    expect((await join('151515', '5656', { 'cf-connecting-ip': '192.0.2.78' })).status).toBe(200);
  });
});

test('AXLAB_TRUST_PROXY=true: cf-connecting-ip 별로 따로 세지만, 한 PIN 에 50회 실패하면 51회째는 429(10분 잠금)', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '646464', password: '2468' } });
  await withTrustProxy(async () => {
    // IP 하나당 9회(PIN·IP 한도 10 미만), 사용자는 매번 다르게(사용자 한도 20 미만)
    let n = 0;
    for (let ip = 0; n < 50; ip++) {
      for (let k = 0; k < 9 && n < 50; k++, n++) {
        expect((await joinAs(`p${n}`, '646464', '0000', { 'cf-connecting-ip': `192.0.2.${ip}` })).status).toBe(403);
      }
    }
    as('anon1', 'anonymous');
    // 처음 보는 IP·맞는 비밀번호여도 PIN 이 잠겼다
    expect((await join('646464', '2468', { 'cf-connecting-ip': '192.0.2.200' })).status).toBe(429);
    // 다른 PIN 은 영향 없음
    const other = C.createCourse('t1', { ...basic, name: '다른 과정' });
    await C.updateCourse(other.id, { entry: { pin: '757575', password: '1111' } });
    expect((await join('757575', '1111', { 'cf-connecting-ip': '192.0.2.200' })).status).toBe(200);
    limiterNow += 10 * 60 * 1000;
    expect((await join('646464', '2468', { 'cf-connecting-ip': '192.0.2.200' })).status).toBe(200);
  });
});

test('AXLAB_TRUST_PROXY=true: 한 IP 가 10회 실패해도 다른 IP 의 입장은 된다(한도 아래)', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '868686', password: '3579' } });
  as('anon1', 'anonymous');
  await withTrustProxy(async () => {
    for (let i = 0; i < 10; i++) expect((await join('868686', '0000', { 'cf-connecting-ip': '192.0.2.1' })).status).toBe(403);
    expect((await join('868686', '3579', { 'cf-connecting-ip': '192.0.2.1' })).status).toBe(429);
    expect((await join('868686', '3579', { 'cf-connecting-ip': '192.0.2.2' })).status).toBe(200);
    // 맨 오른쪽 x-forwarded-for 값으로 센다(앞쪽은 클라이언트가 붙일 수 있다)
    expect((await join('868686', '3579', { 'x-forwarded-for': '192.0.2.1, 192.0.2.3' })).status).toBe(200);
  });
});

test('clientIp: 기본은 전달 헤더를 무시하고 local, AXLAB_TRUST_PROXY=true 면 cf-connecting-ip → x-forwarded-for 맨 오른쪽', async () => {
  const h = new Headers({ 'x-forwarded-for': ' 1.2.3.4 , 5.6.7.8', 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': '7.7.7.7' });
  expect(C.clientIp(h)).toBe('local');
  await withTrustProxy(async () => {
    expect(C.clientIp(h)).toBe('7.7.7.7');
    expect(C.clientIp(new Headers({ 'x-forwarded-for': ' 1.2.3.4 , 5.6.7.8' }))).toBe('5.6.7.8');
    expect(C.clientIp(new Headers({ 'x-real-ip': '9.9.9.9' }))).toBe('local');
    expect(C.clientIp(new Headers())).toBe('local');
  });
});

test('learner 가 과정을 고치면 403 (함수·API)', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '424242', password: '1212' } });
  await C.joinByPin('s1', '424242', '1212', '', { ip: 'local' });
  expect(() => C.requireCourseRole(c.id, 's1', ['instructor'])).toThrowError(expect.objectContaining({ status: 403 }));
  as('s1');
  const res = await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { basic: { name: '바꿈' } }), ctx(c.id));
  expect(res.status).toBe(403);
  // learner 의 GET 에는 PIN 이 없다
  const got = await (await oneRoute.GET(req(`/api/courses/${c.id}`), ctx(c.id))).json();
  expect(got.course.pin).toBeNull();
  expect(got.role).toBe('learner');
});

test('PATCH: 기본 정보·기능·편집기 저장, 기능을 모두 끄거나 입장 방식을 모두 끄면 400', async () => {
  const c = C.createCourse('t1', basic);
  as('t1');
  const r = await oneRoute.PATCH(
    req(`/api/courses/${c.id}`, 'PATCH', { basic: { name: ' 새 이름 ', startDate: '2026-11-03', endDate: '2026-11-30' }, features: { quiz: false }, ide: 'vscode' }),
    ctx(c.id),
  );
  expect(r.status).toBe(200);
  const { course } = await r.json();
  expect(course).toMatchObject({ name: '새 이름', startDate: '2026-11-03', endDate: '2026-11-30', ide: 'vscode' });
  expect(course.features.quiz).toBe(false);
  expect(course.features.slides).toBe(true);
  const allOff = { slides: false, practice: false, quiz: false, files: false, chat: false };
  expect((await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { features: allOff }), ctx(c.id))).status).toBe(400);
  expect((await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { entry: { pinEnabled: false, accountEnabled: false } }), ctx(c.id))).status).toBe(400);
});

test('PATCH: course 프레임이 달라지는 변경(실습 기능 켜기/끄기·IDE)만 앉은 자리에 다시 알린다', async () => {
  const c = C.createCourse('t1', basic);
  notify.mockClear();
  await C.updateCourse(c.id, { features: { quiz: false } });
  expect(notify).not.toHaveBeenCalled();
  await C.updateCourse(c.id, { features: { practice: false } });
  expect(notify).toHaveBeenLastCalledWith(c.id);
  expect(notify).toHaveBeenCalledTimes(1);
  await C.updateCourse(c.id, { features: { practice: false, chat: false } });
  expect(notify).toHaveBeenCalledTimes(1);
  await C.updateCourse(c.id, { features: { practice: true } });
  expect(notify).toHaveBeenCalledTimes(2);
  await C.updateCourse(c.id, { ide: 'vscode' });
  expect(notify).toHaveBeenCalledTimes(3);
});

// ── 특성 고정(리팩터링 전후 같아야 한다) ─────────────────────────────────────

test('입장 비밀번호 해시 형식 scrypt$<salt 32hex>$<hash 64hex>, 예전 방식(scryptSync)으로 만든 해시도 입장된다', async () => {
  const { randomBytes, scryptSync } = await import('node:crypto');
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '303030', password: '4455' } });
  const row = getDb().select().from(schema.courses).where(eq(schema.courses.id, c.id)).get()!;
  expect(row.entryPasswordHash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  // 예전 코드가 저장한 해시(같은 형식) — 그대로 확인돼야 한다
  const salt = randomBytes(16);
  const legacy = `scrypt$${salt.toString('hex')}$${scryptSync('8899', salt, 32).toString('hex')}`;
  getDb().update(schema.courses).set({ entryPasswordHash: legacy }).where(eq(schema.courses.id, c.id)).run();
  as('anon1', 'anonymous');
  expect((await join('303030', '8898')).status).toBe(403);
  expect((await join('303030', '8899')).status).toBe(200);
});

test('동시에 몰린 실패 입장도 한도를 넘지 않는다(한 사용자 22건 동시 → 20건 403, 2건 429)', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '919191', password: '1357' } });
  as('burst', 'anonymous');
  const res = await Promise.all(Array.from({ length: 22 }, () => join('919191', '0000')));
  const statuses = res.map((r) => r.status);
  expect(statuses.filter((s) => s === 403)).toHaveLength(20);
  expect(statuses.filter((s) => s === 429)).toHaveLength(2);
});

test('POST /api/courses 응답의 course 는 목록(GET)의 같은 과정 항목과 같은 모양·값이다', async () => {
  as('t2');
  const res = await listRoute.POST(req('/api/courses', 'POST', { ...basic, name: '모양 확인', ide: 'jupyter' }));
  expect(res.status).toBe(201);
  const body = await res.json();
  expect(Object.keys(body)).toEqual(['course']);
  const listed = await (await listRoute.GET()).json();
  expect(body.course).toEqual(listed.courses.find((x: { id: string }) => x.id === body.course.id));
  expect(body.course).toMatchObject({ title: '모양 확인', teacher: '박강사', role: 'instructor', learners: 0, ide: 'Jupyter' });
});

// 없는 PIN 도 scrypt 를 한 번 돌려, 응답 시간으로 PIN 이 있는지 알 수 없게 한다(2026-11-08 보안 점검 — 예전엔 없는 PIN 이 즉시 403).
test('PIN 입장: 없는 PIN·꺼진 PIN·틀린 비밀번호는 모두 같은 403 이고, 없는 PIN 도 해시 비용을 치른다', async () => {
  const c = C.createCourse('t1', basic);
  await C.updateCourse(c.id, { entry: { pin: '314159', password: '2468' } });
  const fail = async (pin: string, pw: string) => {
    const t = performance.now();
    const err = (await C.joinByPin('s1', pin, pw, undefined, { ip: 'local', limiter: C.createJoinLimiter() }).catch((e: unknown) => e)) as { status?: number; message?: string };
    return { ms: performance.now() - t, status: err.status, message: err.message };
  };
  const wrong = await fail('314159', '0000'); // 있는 PIN, 틀린 비밀번호
  const missing = await fail('271828', '0000'); // 없는 PIN
  expect(wrong.status).toBe(403);
  expect(missing.status).toBe(403);
  expect(missing.message).toBe(wrong.message);
  // 꺼진 PIN
  getDb().update(schema.courses).set({ pinEnabled: false }).where(eq(schema.courses.id, c.id)).run();
  const off = await fail('314159', '2468');
  expect(off.status).toBe(403);
  expect(off.message).toBe(wrong.message);
  // 없는 PIN 도 scrypt 한 번(수십 ms)은 쓴다 — 즉시 거절(수 ms 미만)이면 PIN 존재 여부가 시간으로 드러난다
  const samples: number[] = [];
  for (let i = 0; i < 3; i++) samples.push((await fail('271828', '0000')).ms);
  expect(Math.min(...samples)).toBeGreaterThan(5);
});

test('만들기: PIN 을 비우면 6자리 무작위, 넣으면 그 번호, 잘못되거나 겹치면 400·409', () => {
  const auto = C.createCourse('t1', { ...basic, name: '자동 PIN 과정' });
  expect(auto.pin).toMatch(/^\d{6}$/);
  const chosen = C.createCourse('t1', { ...basic, name: '지정 PIN 과정', pin: '246810' });
  expect(chosen.pin).toBe('246810');
  const blank = C.createCourse('t1', { ...basic, name: '빈칸 PIN 과정', pin: '' });
  expect(blank.pin).toMatch(/^\d{6}$/);
  expect(() => C.createCourse('t1', { ...basic, name: '겹침', pin: '246810' })).toThrowError(expect.objectContaining({ status: 409 }));
  for (const bad of ['12345', '1234567', 'abcdef', 123456]) {
    expect(() => C.createCourse('t1', { ...basic, name: '잘못된 PIN', pin: bad })).toThrowError(expect.objectContaining({ status: 400 }));
  }
  // 실패한 만들기는 과정을 남기지 않는다
  expect(C.listCourses('t1').some((x) => x.title === '겹침' || x.title === '잘못된 PIN')).toBe(false);
});
