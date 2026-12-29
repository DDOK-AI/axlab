import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// OpenRouter 관리 키·학습자 키(spec F2): 가짜 OpenRouter(AXLAB_OPENROUTER_API)로 발급 이름·한도·회수 순서·오류 문구·
// 암호문 저장·응답/로그/감사에 키 없음·권한·감사·OpenAI 호환 이름.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
const notify = vi.fn();
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: (id: string) => notify(id) }));

const tmp = withTempDb();

// ── 가짜 OpenRouter ──────────────────────────────────────────────────────────
const MGMT = ['sk-or', 'v1-management-secret-0001'].join('-');
type Req = { method: string; path: string; auth: string; body: Record<string, unknown> | null };
const calls: Req[] = [];
const fake = {
  acceptedMgmt: MGMT,
  patchStatus: 200,
  deleteStatus: 200,
  createStatus: 200,
  getStatus: 200,
  getDelay: 0,
  postDelay: 0,
  inflight: 0,
  maxInflight: 0,
  usage: new Map<string, { usage: number; limit: number; disabled: boolean }>(),
  seq: 0,
  // 병렬 발급(CONCURRENCY=4)의 도착 순서와 무관하게 s1→h1, s2→h2 로 고정한다 — 이후 시험이 'S1 의 키 = h1' 을 가정하는데, 차가운 첫 실행에서는
  // 두 POST 의 도착 순서가 바뀌어 h1·h2 가 뒤바뀌며 깨졌다(공개 저장소의 깨끗한 러너에서 첫 시험이 매번 실패). 한 번 쓰면 지운다.
  pin: new Map<string, number>(),
};
let server: Server;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((res) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => res(s));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const path = (req.url ?? '').replace(/^\/api\/v1/, '');
    const auth = String(req.headers.authorization ?? '');
    calls.push({ method: req.method ?? '', path, auth, body: raw ? JSON.parse(raw) : null });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (auth !== `Bearer ${fake.acceptedMgmt}`) return send(401, { error: { message: 'bad key' } });
    if (req.method === 'GET' && path === '/keys') return send(200, { data: [] });
    if (req.method === 'POST' && path === '/keys') {
      if (fake.postDelay) await new Promise((r) => setTimeout(r, fake.postDelay));
      if (fake.createStatus !== 200) return send(fake.createStatus, { error: {} });
      const b = JSON.parse(raw);
      const pinned = fake.pin.get(String(b.name));
      if (pinned !== undefined) fake.pin.delete(String(b.name));
      const n = pinned ?? ++fake.seq;
      if (pinned !== undefined) fake.seq = Math.max(fake.seq, pinned);
      fake.usage.set('h' + n, { usage: 0, limit: b.limit, disabled: false });
      return send(200, { data: { hash: 'h' + n, name: b.name, limit: b.limit }, key: `sk-or-v1-learner-secret-${String(n).padStart(4, '0')}` });
    }
    const m = /^\/keys\/([^/]+)$/.exec(path);
    if (m) {
      const u = fake.usage.get(m[1]);
      if (req.method === 'GET' && fake.getStatus !== 200) return send(fake.getStatus, {});
      if (req.method === 'GET' && fake.getDelay) {
        fake.maxInflight = Math.max(fake.maxInflight, ++fake.inflight);
        await new Promise((r) => setTimeout(r, fake.getDelay));
        fake.inflight--;
      }
      if (req.method === 'GET') return u ? send(200, { data: { usage: u.usage, limit: u.limit, disabled: u.disabled } }) : send(404, {});
      if (req.method === 'PATCH') return fake.patchStatus === 200 ? (u && (u.disabled = true), send(200, { data: {} })) : send(fake.patchStatus, {});
      if (req.method === 'DELETE') return fake.deleteStatus === 200 ? (fake.usage.delete(m[1]), send(200, {})) : send(fake.deleteStatus, {});
    }
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.AXLAB_OPENROUTER_API = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  delete process.env.AXLAB_OPENROUTER_API;
  tmp.cleanup();
});

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const K = await import('@/server/learner-keys');
fake.pin.set(K.learnerKeyName('c1', 's1'), 1);
fake.pin.set(K.learnerKeyName('c1', 's2'), 2);
const { CourseError } = await import('@/server/courses');
const keysRoute = await import('@/app/api/courses/[id]/keys/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner' = 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
const member = (courseId: string, userId: string, role: 'instructor' | 'assistant' | 'learner') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('a1', '보조');
addUser('s1', 'Kim Min');
addUser('s2', '이학생');
addUser('s3', 'Park Jun');
getDb().insert(schema.courses).values({ id: 'c1', name: 'AI Basics 2026', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
getDb().insert(schema.courses).values({ id: 'c2', name: 'other', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
for (const s of ['s1', 's2', 's3']) member('c1', s, 'learner');
member('c2', 't2', 'instructor');

const V = (userId: string, name = userId) => ({ userId, name, kind: 'account' as const });
const T1 = V('t1', '김강사');
const A1 = V('a1', '보조');
const S1 = V('s1');
const T2 = V('t2');
const status = async (fn: () => unknown): Promise<number | 'ok'> => {
  try {
    await fn();
    return 'ok';
  } catch (e) {
    if (e instanceof CourseError) return e.status;
    throw e;
  }
};
const messageOf = async (fn: () => unknown): Promise<string> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof CourseError) return e.message;
    throw e;
  }
  return '';
};
const auditRows = (action: string) => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const { flushLog } = await import('@/server/log');
const logText = async () => {
  await flushLog(); // 파일 쓰기는 비동기 스트림
  const f = join(tmp.dir, 'logs', 'axlab.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) =>
  new Request('http://localhost/api/courses/c1/keys', { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  calls.length = 0;
  notify.mockClear();
  fake.acceptedMgmt = MGMT;
  fake.patchStatus = 200;
  fake.deleteStatus = 200;
  fake.createStatus = 200;
  fake.getStatus = 200;
  fake.getDelay = 0;
  fake.postDelay = 0;
  fake.maxInflight = 0;
  current = { userId: 't1', name: '김강사', kind: 'account' };
});

describe('관리 키', () => {
  test('잘못된 키는 저장하지 않고 안내 문구, 올바른 키는 목록 호출로 확인한 뒤 암호문으로 저장', async () => {
    expect(await messageOf(() => K.saveManagementKey(T1, 'c1', 'sk-or-v1-wrong-key-00000'))).toBe(K.BAD_MANAGEMENT_KEY);
    expect(await status(() => K.saveManagementKey(T1, 'c1', 'sk-or-v1-wrong-key-00000'))).toBe(400);
    expect(getDb().select().from(schema.courseKeys).all()).toHaveLength(0);

    const st = await K.saveManagementKey(T1, 'c1', ` ${MGMT} `);
    expect(st).toMatchObject({ hasKey: true, last4: '0001', unreadable: false });
    expect(calls.at(-1)).toMatchObject({ method: 'GET', path: '/keys', auth: `Bearer ${MGMT}` });
    const row = getDb().select().from(schema.courseKeys).get()!;
    expect(row.keyEnc).not.toContain(MGMT);
    expect(row.keyEnc.startsWith('v1:')).toBe(true);
    expect(JSON.stringify(st)).not.toContain(MGMT);
    const a = auditRows('keys.admin_save');
    expect(a).toHaveLength(1);
    expect(JSON.stringify(a)).not.toContain(MGMT);
  });

  test('형식이 틀린 키 400, 연결 안 되면 502 + 연결 문구', async () => {
    expect(await status(() => K.saveManagementKey(T1, 'c1', 'short'))).toBe(400);
    expect(await status(() => K.saveManagementKey(T1, 'c1', 123))).toBe(400);
    const prev = process.env.AXLAB_OPENROUTER_API;
    process.env.AXLAB_OPENROUTER_API = 'http://127.0.0.1:1/api/v1';
    try {
      expect(await status(() => K.testManagementKey(T1, 'c1', MGMT))).toBe(502);
      expect(await messageOf(() => K.testManagementKey(T1, 'c1', MGMT))).toBe(K.OPENROUTER_UNREACHABLE);
    } finally {
      process.env.AXLAB_OPENROUTER_API = prev;
    }
  });

  test('testManagementKey: 입력한 키/저장된 키 확인, 저장은 안 바꿈', async () => {
    await expect(K.testManagementKey(T1, 'c1', MGMT)).resolves.toEqual({ ok: true });
    expect(await messageOf(() => K.testManagementKey(T1, 'c1', 'sk-or-v1-wrong-key-00000'))).toBe(K.BAD_MANAGEMENT_KEY);
    await expect(K.testManagementKey(T1, 'c1')).resolves.toEqual({ ok: true });
  });

  test('권한: 강사만 저장·확인·삭제, 보조강사는 상태만, 학습자·다른 과정 강사 403', async () => {
    for (const who of [A1, S1, T2]) {
      expect(await status(() => K.saveManagementKey(who, 'c1', MGMT))).toBe(403);
      expect(await status(() => K.testManagementKey(who, 'c1', MGMT))).toBe(403);
      expect(await status(() => K.removeManagementKey(who, 'c1'))).toBe(403);
    }
    expect(K.getManagementKeyState(A1, 'c1').hasKey).toBe(true);
    expect(await status(() => K.getManagementKeyState(S1, 'c1'))).toBe(403);
  });
});

describe('발급·한도·회수', () => {
  test('관리 키 없으면 409 + 문구(발급·회수)', async () => {
    K.removeManagementKey(T1, 'c1');
    expect(auditRows('keys.admin_delete')).toHaveLength(1);
    expect(await status(() => K.issueLearnerKeys(T1, 'c1', ['s1'], 5))).toBe(409);
    expect(await messageOf(() => K.issueLearnerKeys(T1, 'c1', ['s1'], 5))).toBe(K.NO_MANAGEMENT_KEY);
    expect(await messageOf(() => K.revokeLearnerKey(T1, 'c1', 's1'))).toBe('Key not found');
    await K.saveManagementKey(T1, 'c1', MGMT);
  });

  test('관리 키가 거부되면 발급 실패 전부 BAD_MANAGEMENT_KEY, 저장 없음', async () => {
    fake.acceptedMgmt = 'other-key-value-0000';
    const r = await K.issueLearnerKeys(T1, 'c1', ['s1', 's2'], 5);
    expect(r.issued).toEqual([]);
    expect(r.failed.map((f) => f.error)).toEqual([K.BAD_MANAGEMENT_KEY, K.BAD_MANAGEMENT_KEY]);
    expect(getDb().select().from(schema.learnerKeys).all()).toHaveLength(0);
    expect(auditRows('keys.learner_issue')).toHaveLength(0);
  });

  test('발급: 이름 axlab-<과정>-<사람>·한도 전달, 암호문 저장, 건너뛰기, 응답·감사·로그에 키 없음', async () => {
    const r = await K.issueLearnerKeys(T1, 'c1', ['s1', 's2'], 5);
    expect(r.issued.sort()).toEqual(['s1', 's2']);
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(2);
    // 과정·사람 이름은 OpenRouter 로 보내지 않는다 — id 해시 앞 8자리만
    for (const p of posts) expect(p.body!.name).toMatch(/^axlab-[0-9a-f]{8}-[0-9a-f]{8}$/);
    expect(JSON.stringify(calls)).not.toMatch(/Kim|Min|AI Basics|ai-basics|이학생|s1|s2/);
    expect(posts.every((p) => p.body!.limit === 5)).toBe(true);
    expect(posts.every((p) => p.auth === `Bearer ${MGMT}`)).toBe(true);
    expect(notify).toHaveBeenCalledWith('c1');

    const rows = getDb().select().from(schema.learnerKeys).all();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.keyEnc).not.toMatch(/learner-secret/);
      expect(row.state).toBe('active');
      expect(row.limitUsd).toBe(5);
    }
    // 이미 쓰는 키가 있는 사람은 건너뛴다
    calls.length = 0;
    const again = await K.issueLearnerKeys(T1, 'c1', 'all', 3);
    expect(again.skipped.sort()).toEqual(['s1', 's2']);
    expect(again.issued).toEqual(['s3']);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);

    const audits = auditRows('keys.learner_issue');
    expect(audits).toHaveLength(2);
    const blob = JSON.stringify([r, again, audits, await logText()]);
    expect(blob).not.toMatch(/learner-secret|management-secret/);
  });

  test('한도 검증: 0·음수·너무 큼·숫자 아님 400, 모르는 사람 404', async () => {
    for (const bad of [0, -1, 1001, NaN, '5', null]) expect(await status(() => K.issueLearnerKeys(T1, 'c1', ['s1'], bad))).toBe(400);
    expect(await status(() => K.issueLearnerKeys(T1, 'c1', ['nobody'], 5))).toBe(404);
    expect(await status(() => K.issueLearnerKeys(T1, 'c1', ['t1'], 5))).toBe(404);
  });

  test('권한: 발급·회수는 강사만', async () => {
    for (const who of [A1, S1, T2]) {
      expect(await status(() => K.issueLearnerKeys(who, 'c1', ['s1'], 5))).toBe(403);
      expect(await status(() => K.revokeLearnerKey(who, 'c1', 's1'))).toBe(403);
    }
  });

  test('목록: 사용량·한도·마지막 4자리·상태, 30초 캐시, 한도 도달 표시', async () => {
    fake.usage.get('h1')!.usage = 1.5;
    calls.length = 0;
    const t0 = Date.now() + 10 * 60_000;
    const list = await K.listLearnerKeys(T1, 'c1', { now: t0 });
    const s1 = list.find((x) => x.userId === 's1')!;
    expect(s1).toMatchObject({ name: 'Kim Min', state: 'active', limitUsd: 5, usageUsd: 1.5 });
    expect(s1.last4).toMatch(/^\d{4}$/);
    expect(JSON.stringify(list)).not.toMatch(/secret/);
    const gets = calls.filter((c) => c.method === 'GET').length;
    expect(gets).toBe(3);
    // 30초 안: 다시 묻지 않는다
    fake.usage.get('h1')!.usage = 5;
    await K.listLearnerKeys(T1, 'c1', { now: t0 + 29_000 });
    expect(calls.filter((c) => c.method === 'GET').length).toBe(gets);
    // 30초 뒤: 새 값 + 한도 도달
    const later = await K.listLearnerKeys(A1, 'c1', { now: t0 + 31_000 });
    expect(later.find((x) => x.userId === 's1')).toMatchObject({ usageUsd: 5, state: 'exhausted' });
    expect(await status(() => K.listLearnerKeys(S1, 'c1'))).toBe(403);
  });

  test('회수: PATCH disabled 로 비활성, 안 되면 DELETE, 둘 다 안 되면 502 + 그대로', async () => {
    calls.length = 0;
    await K.revokeLearnerKey(T1, 'c1', 's1');
    expect(calls.map((c) => c.method)).toEqual(['PATCH']);
    expect(calls[0].body).toEqual({ disabled: true });
    expect(calls[0].path).toBe('/keys/h1');
    expect(getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, 's1')).get()!.state).toBe('revoked');
    expect(auditRows('keys.learner_revoke')).toHaveLength(1);
    expect(await status(() => K.revokeLearnerKey(T1, 'c1', 's1'))).toBe(404);

    fake.patchStatus = 500;
    calls.length = 0;
    await K.revokeLearnerKey(T1, 'c1', 's2');
    expect(calls.map((c) => c.method)).toEqual(['PATCH', 'DELETE']);
    expect(getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, 's2')).get()!.state).toBe('revoked');

    fake.deleteStatus = 500;
    expect(await status(() => K.revokeLearnerKey(T1, 'c1', 's3'))).toBe(502);
    expect(getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, 's3')).get()!.state).toBe('active');
    expect(auditRows('keys.learner_revoke')).toHaveLength(2);
    expect(await logText()).not.toMatch(/learner-secret|management-secret/);
  });

  test('회수 뒤 다시 발급하면 새 키로 바뀐다', async () => {
    const before = getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, 's1')).get()!;
    const r = await K.issueLearnerKeys(T1, 'c1', ['s1'], 2);
    expect(r.issued).toEqual(['s1']);
    const after = getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, 's1')).get()!;
    expect(after.hash).not.toBe(before.hash);
    expect(after).toMatchObject({ state: 'active', limitUsd: 2 });
  });

  test('발급 실패(OpenRouter 5xx)는 사람별 실패로 돌려주고 나머지는 계속', async () => {
    addUser('s4', '넷째');
    member('c1', 's4', 'learner');
    fake.createStatus = 500;
    const r = await K.issueLearnerKeys(T1, 'c1', ['s4'], 5);
    expect(r.issued).toEqual([]);
    expect(r.failed).toEqual([{ userId: 's4', error: K.OPENROUTER_UNREACHABLE }]);
  });
});

describe('learnerEnv · OpenAI 호환 이름', () => {
  test('OPENROUTER_API_KEY 만, 호환을 켜면 OPENAI_* 도, 회수·없는 사람은 빈 값', async () => {
    const e = K.learnerEnv('c1', 's3');
    expect(Object.keys(e)).toEqual(['OPENROUTER_API_KEY']);
    expect(e.OPENROUTER_API_KEY).toMatch(/^sk-or-v1-learner-secret-/);

    K.setOpenaiCompat(T1, 'c1', true);
    const e2 = K.learnerEnv('c1', 's3');
    expect(e2.OPENAI_API_KEY).toBe(e2.OPENROUTER_API_KEY);
    expect(e2.OPENAI_BASE_URL).toBe(process.env.AXLAB_OPENROUTER_API);
    expect(notify).toHaveBeenCalledWith('c1');
    expect(auditRows('course.settings').some((a) => a.summary.includes('OpenAI 호환'))).toBe(true);

    expect(K.learnerEnv('c1', 's2')).toEqual({}); // 회수됨
    expect(K.learnerEnv('c1', 'nobody')).toEqual({});
    expect(K.learnerEnv('c2', 's3')).toEqual({});
    K.setOpenaiCompat(T1, 'c1', false);
    expect(Object.keys(K.learnerEnv('c1', 's3'))).toEqual(['OPENROUTER_API_KEY']);
  });

  test('이미 저장된 OPENAI_* 환경 변수가 있으면 켜지 않고 이름을 알려 준다', async () => {
    getDb().insert(schema.courseEnv).values([
      { courseId: 'c1', name: 'OPENAI_ORG', valueEnc: 'x', position: 0 },
      { courseId: 'c1', name: 'OPENAI_MODEL', valueEnc: 'x', position: 1 },
      { courseId: 'c1', name: 'MY_VAR', valueEnc: 'x', position: 2 },
    ]).run();
    expect(await status(() => K.setOpenaiCompat(T1, 'c1', true))).toBe(409);
    const msg = await messageOf(() => K.setOpenaiCompat(T1, 'c1', true));
    expect(msg).toContain('OPENAI_ORG');
    expect(msg).toContain('OPENAI_MODEL');
    expect(msg).not.toContain('MY_VAR');
    expect(K.getOpenaiCompat('c1')).toBe(false);
    expect(await status(() => K.setOpenaiCompat(A1, 'c1', false))).toBe(403);
    expect(await status(() => K.setOpenaiCompat(T1, 'c1', 'yes'))).toBe(400);
    getDb().delete(schema.courseEnv).where(eq(schema.courseEnv.courseId, 'c1')).run();
    expect(K.setOpenaiCompat(T1, 'c1', true)).toEqual({ openaiCompat: true });
    K.setOpenaiCompat(T1, 'c1', false);
  });
});

describe('라우트', () => {
  test('GET 응답에 키 값이 없고 권한이 맞다', async () => {
    const res = await keysRoute.GET(req('GET'), ctx('c1'));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/secret/);
    const j = JSON.parse(text);
    expect(j.management).toMatchObject({ hasKey: true, last4: '0001' });
    expect(j.learners.length).toBeGreaterThan(0);
    expect(res.headers.get('cache-control')).toBe('no-store');

    current = { userId: 's1', name: 'Kim Min', kind: 'account' };
    expect((await keysRoute.GET(req('GET'), ctx('c1'))).status).toBe(403);
    current = null;
    expect((await keysRoute.GET(req('GET'), ctx('c1'))).status).toBe(401);
  });

  test('PUT 가 잘못된 키면 400 + 문구', async () => {
    const res = await keysRoute.PUT(req('PUT', { key: 'sk-or-v1-wrong-key-00000' }), ctx('c1'));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(K.BAD_MANAGEMENT_KEY);
  });
});

// ── 1차 수정 ────────────────────────────────────────────────────────────────
describe('1차 수정', () => {
  const C = 'c3';
  const users = ['an1', ...Array.from({ length: 9 }, (_, i) => 'u' + i)];
  const row = (u: string) => getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, u)).get();
  const routeL = () => import('@/app/api/courses/[id]/keys/learners/route');
  const routeR = () => import('@/app/api/courses/[id]/keys/learners/[userId]/route');
  const rctx = (id: string, userId: string) => ({ params: Promise.resolve({ id, userId }) });
  const post = (body: unknown) => new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const del = () => new Request('http://localhost/x', { method: 'DELETE' });

  beforeAll(async () => {
    getDb().insert(schema.courses).values({ id: C, name: '비공개 과정명', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
    member(C, 't1', 'instructor');
    const now = new Date();
    getDb().insert(schema.users).values({ id: 'an1', name: '익명 손님', email: 'an1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'learner', isAnonymous: true }).run();
    member(C, 'an1', 'learner');
    for (const u of users.slice(1)) {
      addUser(u, 'Learner ' + u);
      member(C, u, 'learner');
    }
    current = { userId: 't1', name: '김강사', kind: 'account' };
    await K.saveManagementKey(T1, C, MGMT);
  });

  test('익명 입장자도 목록에 나오고 발급된다, 이름은 밖으로 안 나간다', async () => {
    const list = await K.listLearnerKeys(T1, C);
    expect(list.map((x) => x.userId)).toContain('an1');
    expect(list.every((x) => x.state === 'none')).toBe(true);
    calls.length = 0;
    const r = await K.issueLearnerKeys(T1, C, 'all', 5);
    expect(r.issued.sort()).toEqual([...users].sort());
    expect(JSON.stringify(calls)).not.toMatch(/익명|비공개|Learner/);
  });

  test('목록 조회는 동시에 4개까지', async () => {
    fake.getDelay = 20;
    await K.listLearnerKeys(T1, C, { now: Date.now() + 3_600_000 });
    expect(fake.maxInflight).toBeGreaterThan(1);
    expect(fake.maxInflight).toBeLessThanOrEqual(4);
  });

  test('OpenRouter 가 안 될 때: 실패도 30초 캐시(목록마다 다시 묻지 않음), 목록은 성공', async () => {
    fake.getStatus = 500;
    const t = Date.now() + 7_200_000;
    calls.length = 0;
    const l1 = await K.listLearnerKeys(T1, C, { now: t });
    expect(l1).toHaveLength(users.length);
    const n = calls.filter((c) => c.method === 'GET').length;
    expect(n).toBe(users.length);
    await K.listLearnerKeys(T1, C, { now: t + 5_000 });
    expect(calls.filter((c) => c.method === 'GET').length).toBe(n);
    await K.listLearnerKeys(T1, C, { now: t + 31_000 });
    expect(calls.filter((c) => c.method === 'GET').length).toBe(2 * n);
  });

  test('OpenRouter 쪽에서 꺼진 키는 우리 상태도 회수됨으로 맞추고, 재발급이 된다', async () => {
    const hash = row('u0')!.hash;
    fake.usage.get(hash)!.disabled = true;
    const list = await K.listLearnerKeys(T1, C, { now: Date.now() + 9_000_000 });
    expect(list.find((x) => x.userId === 'u0')!.state).toBe('revoked');
    expect(row('u0')!.state).toBe('revoked');
    const r = await K.issueLearnerKeys(T1, C, ['u0'], 4);
    expect(r.issued).toEqual(['u0']);
    expect(row('u0')).toMatchObject({ state: 'active', limitUsd: 4 });
  });

  test('회수: DELETE 가 404(이미 없음)여도 회수됨', async () => {
    fake.patchStatus = 500;
    fake.deleteStatus = 404;
    await K.revokeLearnerKey(T1, C, 'u1');
    expect(row('u1')!.state).toBe('revoked');
  });

  test('회수: PATCH 401 은 DELETE 로 넘어가지 않고 안내, 상태 그대로', async () => {
    fake.patchStatus = 401;
    calls.length = 0;
    expect(await messageOf(() => K.revokeLearnerKey(T1, C, 'u2'))).toBe(K.BAD_MANAGEMENT_KEY);
    expect(calls.map((c) => c.method)).toEqual(['PATCH']);
    expect(row('u2')!.state).toBe('active');
  });

  test('저장된 관리 키가 변조·재키로 풀리지 않으면 분명한 오류, 다시 저장하면 복구', async () => {
    const orig = getDb().select().from(schema.courseKeys).where(eq(schema.courseKeys.courseId, C)).get()!.keyEnc;
    getDb().update(schema.courseKeys).set({ keyEnc: orig.slice(0, -4) + 'AAAA' }).where(eq(schema.courseKeys.courseId, C)).run();
    expect(K.getManagementKeyState(T1, C).unreadable).toBe(true);
    expect(await status(() => K.issueLearnerKeys(T1, C, ['u3'], 5))).toBe(409);
    expect(await messageOf(() => K.issueLearnerKeys(T1, C, ['u3'], 5))).toBe(K.UNREADABLE_MANAGEMENT_KEY);
    expect(await messageOf(() => K.revokeLearnerKey(T1, C, 'u3'))).toBe(K.UNREADABLE_MANAGEMENT_KEY);
    expect(await messageOf(() => K.testManagementKey(T1, C))).toBe(K.UNREADABLE_MANAGEMENT_KEY);
    const l = await K.listLearnerKeys(T1, C);
    expect(l.length).toBe(users.length);
    await K.saveManagementKey(T1, C, MGMT);
    expect(K.getManagementKeyState(T1, C).unreadable).toBe(false);
  });

  test('발급 중 다시 발급하면 409 ISSUE_BUSY', async () => {
    fake.postDelay = 150;
    addUser('b1', 'busy one');
    addUser('b2', 'busy two');
    member(C, 'b1', 'learner');
    member(C, 'b2', 'learner');
    const first = K.issueLearnerKeys(T1, C, ['b1'], 5);
    await new Promise((r) => setTimeout(r, 30));
    expect(await messageOf(() => K.issueLearnerKeys(T1, C, ['b2'], 5))).toBe(K.ISSUE_BUSY);
    expect((await first).issued).toEqual(['b1']);
    // 끝나면 다시 된다
    expect((await K.issueLearnerKeys(T1, C, ['b2'], 5)).issued).toEqual(['b2']);
  });

  test('라우트: 발급 POST·회수 DELETE — 응답에 키 없음, 401·403·잘못된 입력', async () => {
    addUser('r1', 'route one');
    member(C, 'r1', 'learner');
    const L = await routeL();
    const R = await routeR();
    const res = await L.POST(post({ userIds: ['r1'], limitUsd: 3 }), ctx(C));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ issued: ['r1'], skipped: [], failed: [] });
    expect(text).not.toMatch(/secret/);
    expect((await L.POST(post({ userIds: ['r1'], limitUsd: 0 }), ctx(C))).status).toBe(400);
    expect((await L.POST(new Request('http://localhost/x', { method: 'POST', body: 'nope' }), ctx(C))).status).toBe(400);

    current = { userId: 'a1', name: '보조', kind: 'account' };
    expect((await L.POST(post({ userIds: ['r1'], limitUsd: 3 }), ctx(C))).status).toBe(403);
    expect((await R.DELETE(del(), rctx(C, 'r1'))).status).toBe(403);
    current = null;
    expect((await L.POST(post({ userIds: ['r1'], limitUsd: 3 }), ctx(C))).status).toBe(401);
    expect((await R.DELETE(del(), rctx(C, 'r1'))).status).toBe(401);

    current = { userId: 't1', name: '김강사', kind: 'account' };
    const ok = await R.DELETE(del(), rctx(C, 'r1'));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(row('r1')!.state).toBe('revoked');
    expect((await R.DELETE(del(), rctx(C, 'r1'))).status).toBe(404);
  });

  test('오류 경로 로그에도 관리 키·학습자 키가 없다 (저장 실패 → 고아 키 삭제 + log.error)', async () => {
    addUser('e1', 'err one');
    member(C, 'e1', 'learner');
    const client = (getDb() as unknown as { $client: { exec: (s: string) => void } }).$client;
    client.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON learner_keys BEGIN SELECT RAISE(ABORT, 'boom'); END");
    calls.length = 0;
    let r;
    try {
      r = await K.issueLearnerKeys(T1, C, ['e1'], 5);
    } finally {
      client.exec('DROP TRIGGER fail_insert');
    }
    expect(r.issued).toEqual([]);
    expect(r.failed).toEqual([{ userId: 'e1', error: K.OPENROUTER_FAILED }]);
    // 만들어진 키는 지워졌다
    expect(calls.map((c) => c.method)).toEqual(['POST', 'DELETE']);
    const text = await logText();
    expect(text).toContain('learner key issue failed');
    expect(text).not.toMatch(/learner-secret|management-secret/);
    expect(row('e1')).toBeUndefined();
  });
});

describe('명단에서 빼면 학습자 키 자동 회수', () => {
  const C = 'c9';
  const row = (u: string) => getDb().select().from(schema.learnerKeys).where(eq(schema.learnerKeys.userId, u)).get();
  const metaOf = (r: { meta: string | null }) => (r.meta ? JSON.parse(r.meta) : {}) as { reason?: string; pending?: boolean };
  const removedAudits = () => auditRows('keys.learner_revoke').filter((r) => metaOf(r).reason === 'removed');

  beforeAll(async () => {
    getDb().insert(schema.courses).values({ id: C, name: 'removal', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
    member(C, 't1', 'instructor');
    const now = new Date();
    getDb().insert(schema.users).values({ id: 'rm-anon', name: '익명 입장자', email: 'rm-anon@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'learner', isAnonymous: true }).run();
    member(C, 'rm-anon', 'learner');
    for (const u of ['rm1', 'rm2', 'rm3']) {
      addUser(u, 'Removed ' + u);
      member(C, u, 'learner');
    }
    current = { userId: 't1', name: '김강사', kind: 'account' };
    await K.saveManagementKey(T1, C, MGMT);
    await K.issueLearnerKeys(T1, C, 'all', 3);
  });

  test('명단 계정을 빼면 OpenRouter 에서 끄고 회수됨, .env 로 더 안 나가고 목록에서 사라진다(감사 한 줄)', async () => {
    const { removeMember } = await import('@/server/roster');
    const before = removedAudits().length;
    calls.length = 0;
    removeMember(C, 'rm1', 'instructor', { actor: T1 });
    expect(row('rm1')!.state).toBe('revoke_pending'); // 동기로 먼저 — 그 사이 프레임에도 키가 안 나간다
    expect(K.learnerEnv(C, 'rm1')).toEqual({});
    await vi.waitFor(() => expect(row('rm1')!.state).toBe('revoked'));
    expect(calls.map((c) => c.method + ' ' + c.path)).toContain('PATCH /keys/' + row('rm1')!.hash);
    expect(removedAudits().length).toBe(before + 1);
    expect((await K.listLearnerKeys(T1, C)).map((x) => x.userId)).not.toContain('rm1');
  });

  test('익명 입장자를 빼도 같은 길로 회수된다', async () => {
    const { removeMember } = await import('@/server/roster');
    removeMember(C, 'rm-anon', 'instructor', { actor: T1 });
    await vi.waitFor(() => expect(row('rm-anon')!.state).toBe('revoked'));
  });

  test('OpenRouter 가 안 받으면 회수 대기로 남아 목록에 보이고, 다시 회수하면 회수됨 — 그동안 재발급은 거절', async () => {
    const { removeMember } = await import('@/server/roster');
    fake.patchStatus = 500;
    fake.deleteStatus = 500;
    removeMember(C, 'rm2', 'instructor', { actor: T1 });
    await vi.waitFor(() => expect(removedAudits().some((r) => r.targetId === 'rm2' && metaOf(r).pending)).toBe(true));
    expect(row('rm2')!.state).toBe('revoke_pending');
    expect(K.learnerEnv(C, 'rm2')).toEqual({});
    const list = await K.listLearnerKeys(T1, C);
    expect(list.find((x) => x.userId === 'rm2')).toMatchObject({ state: 'revoke_pending', removed: true, name: 'Removed rm2' });
    // 다시 명단에 넣어도 옛 키를 회수하기 전에는 새로 발급하지 않는다(덮어쓰면 옛 키를 회수할 길이 없다)
    member(C, 'rm2', 'learner');
    const r = await K.issueLearnerKeys(T1, C, ['rm2'], 3);
    expect(r.failed).toEqual([{ userId: 'rm2', error: K.REVOKE_PENDING_FIRST }]);
    getDb().delete(schema.courseMembers).where(eq(schema.courseMembers.userId, 'rm2')).run();
    fake.patchStatus = 200;
    await K.revokeLearnerKey(T1, C, 'rm2');
    expect(row('rm2')!.state).toBe('revoked');
    expect((await K.listLearnerKeys(T1, C)).map((x) => x.userId)).not.toContain('rm2');
  });

  test('관리 키가 없으면 회수 대기로 남는다', async () => {
    const { removeMember } = await import('@/server/roster');
    K.removeManagementKey(T1, C);
    removeMember(C, 'rm3', 'instructor', { actor: T1 });
    await vi.waitFor(() => expect(removedAudits().some((r) => r.targetId === 'rm3')).toBe(true));
    expect(row('rm3')!.state).toBe('revoke_pending');
  });
});
