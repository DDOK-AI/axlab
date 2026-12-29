import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 로그인·로그아웃·가입·비밀번호 변경·첫 설정 → 서버 범위 감사 기록(과정 없음). 실제 Better Auth 라우트로 부른다.
const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
delete process.env.AXLAB_SECRET;
vi.spyOn(console, 'warn').mockImplementation(() => {});

const { createLearnerAccount } = await import('@/server/auth');
const { runSetup, createSetupLimiter, ensureSetupCode } = await import('@/server/setup');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const route = await import('@/app/api/auth/[...all]/route');
const { sql } = await import('drizzle-orm');

afterAll(() => tmp.cleanup());

const rows = () => getDb().select().from(schema.auditEvents).orderBy(sql`rowid`).all();
beforeEach(() => getDb().delete(schema.auditEvents).run());

const jar = new Map<string, string>();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
async function call(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const res = await route.POST(
    new Request(`${BASE}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, ...(jar.size ? { cookie: cookieHeader() } : {}), ...headers },
      body: JSON.stringify(body),
    }),
  );
  for (const sc of res.headers.getSetCookie()) {
    const [pair, ...attrs] = sc.split(';');
    const i = pair.indexOf('=');
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) jar.delete(name);
    else jar.set(name, value);
  }
  return res;
}

let ownerId = '';

test('첫 설정 → setup.first 한 건(강사 가입으로 따로 남지 않음), 서버 범위·IP', async () => {
  const h = await runSetup({ name: '관리자', email: 'owner@example.com', password: 'longpass1', code: ensureSetupCode()! }, { ip: '10.0.0.7', limiter: createSetupLimiter() });
  expect(h).toBeInstanceOf(Headers);
  const r = rows();
  expect(r.map((x) => x.action)).toEqual(['setup.first']);
  ownerId = r[0].actorUserId!;
  expect(r[0]).toMatchObject({ actorLabel: '관리자', actorKind: 'instructor', courseId: null, ip: '10.0.0.7', targetType: 'user', targetId: ownerId });
  expect(JSON.stringify(r)).not.toContain('longpass1');
});

test('이메일 로그인 성공 → auth.login, 틀린 비밀번호 → auth.login_failed(있는 계정이면 그 계정 이름·targetId, 입력값 없음)', async () => {
  jar.clear();
  // 대소문자가 달라도 Better Auth 처럼 소문자로 맞춰 계정을 찾는다
  expect((await call('/sign-in/email', { email: 'Owner@Example.com', password: 'wrong-pass' })).status).toBe(401);
  expect((await call('/sign-in/email', { email: 'owner@example.com', password: 'longpass1' })).status).toBe(200);
  const r = rows();
  expect(r.map((x) => x.action)).toEqual(['auth.login_failed', 'auth.login']);
  expect(r[0]).toMatchObject({ actorUserId: null, actorLabel: '관리자', actorKind: 'anonymous', courseId: null, targetId: ownerId });
  expect(JSON.parse(r[0].meta!)).toEqual({ method: 'email', known: true });
  expect(JSON.stringify(r[0])).not.toMatch(/Owner@Example|owner@example/);
  expect(r[1]).toMatchObject({ actorUserId: ownerId, actorKind: 'instructor', targetId: ownerId });
  expect(JSON.parse(r[1].meta!)).toEqual({ method: 'email' });
  expect(JSON.stringify(r)).not.toMatch(/wrong-pass|longpass1/);
});

test('비밀번호 바꾸기(본인) 성공만 auth.password_change, 로그아웃 → auth.logout', async () => {
  expect((await call('/change-password', { currentPassword: 'nope-nope', newPassword: 'longpass2' })).status).toBe(400);
  expect(rows()).toEqual([]);
  expect((await call('/change-password', { currentPassword: 'longpass1', newPassword: 'longpass2' })).status).toBe(200);
  expect((await call('/sign-out', {})).status).toBe(200);
  const r = rows();
  expect(r.map((x) => [x.action, x.actorUserId])).toEqual([
    ['auth.password_change', ownerId],
    ['auth.logout', ownerId],
  ]);
  expect(JSON.stringify(r)).not.toMatch(/longpass/);
});

test('없는 아이디(아이디 칸에 비밀번호를 친 경우 포함)는 "알 수 없는 사용자" — 입력값은 어디에도 남지 않는다', async () => {
  jar.clear();
  expect((await call('/sign-in/email', { email: 'MyS3cretPass!@x.io', password: 'whatever1' })).status).toBeGreaterThanOrEqual(400);
  expect((await call('/sign-in/username', { username: 'hunter2-real-password', password: 'whatever1' })).status).toBe(401);
  const r = rows();
  expect(r.map((x) => [x.action, x.actorLabel, x.targetId])).toEqual([
    ['auth.login_failed', '알 수 없는 사용자', null],
    ['auth.login_failed', '알 수 없는 사용자', null],
  ]);
  expect(JSON.parse(r[1].meta!)).toEqual({ method: 'username', known: false });
  expect(JSON.stringify(r)).not.toMatch(/MyS3cretPass|hunter2|whatever1/);
});

test('username 로그인 실패는 그 계정으로, PIN 익명 로그인 자체는 남지 않는다', async () => {
  jar.clear();
  await createLearnerAccount({ username: '홍길동', name: '홍길동', password: 'secret1' });
  expect((await call('/sign-in/username', { username: '홍길동', password: 'bad-bad' })).status).toBe(401);
  expect((await call('/sign-in/username', { username: '홍길동', password: 'secret1' })).status).toBe(200);
  jar.clear();
  expect((await call('/sign-in/anonymous', {})).status).toBe(200);
  const r = rows();
  expect(r.map((x) => [x.action, x.actorLabel, x.actorUserId])).toEqual([
    ['auth.login_failed', '홍길동', null],
    ['auth.login', '홍길동', r[1].targetId],
  ]);
  expect(r[0].targetId).toBe(r[1].targetId);
  expect(r[1].actorKind).toBe('learner');
});

test('강사 이메일 가입(AXLAB_ALLOW_SIGNUP) → auth.instructor_signup', async () => {
  jar.clear();
  process.env.AXLAB_ALLOW_SIGNUP = 'true';
  try {
    expect((await call('/sign-up/email', { email: 'kim@example.com', password: 'secret1', name: '김강사' })).status).toBe(200);
  } finally {
    delete process.env.AXLAB_ALLOW_SIGNUP;
  }
  const r = rows();
  expect(r.map((x) => [x.action, x.actorLabel, x.actorKind])).toEqual([['auth.instructor_signup', '김강사', 'instructor']]);
});

test('비밀번호 바꾸기(revokeOtherSessions): 다른 기기의 세션은 끊기고 지금 세션은 남는다', async () => {
  const ADDR = 'sess@example.com';
  await createLearnerAccount({ email: ADDR, name: '세션', password: 'pw-first1' });
  const session = async (cookie: string) => {
    const res = await route.GET(new Request(`${BASE}/api/auth/get-session`, { headers: { cookie } }));
    return (await res.json().catch(() => null)) as { user?: { email: string } } | null;
  };
  jar.clear();
  expect((await call('/sign-in/email', { email: ADDR, password: 'pw-first1' })).status).toBe(200);
  const other = cookieHeader();
  jar.clear();
  expect((await call('/sign-in/email', { email: ADDR, password: 'pw-first1' })).status).toBe(200);
  expect((await session(other))?.user?.email).toBe(ADDR);
  expect((await call('/change-password', { currentPassword: 'pw-first1', newPassword: 'pw-second2', revokeOtherSessions: true })).status).toBe(200);
  expect((await session(other))?.user).toBeFalsy();
  expect((await session(cookieHeader()))?.user?.email).toBe(ADDR);
});
