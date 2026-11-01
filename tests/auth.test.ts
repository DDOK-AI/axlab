import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// getViewerOrNull() 은 next/headers 로 요청 쿠키를 읽는다 — 테스트는 아래 쿠키 jar 를 그 요청으로 쓴다.
const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: async () => new Headers(jar.size ? { cookie: cookieHeader() } : {}),
}));

const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
delete process.env.AXLAB_SECRET;

const { getAuth } = await import('@/server/auth');
const { getViewerOrNull, requireViewerWithUiRole } = await import('@/server/viewer');
const route = await import('@/app/api/auth/[...all]/route');

afterAll(() => tmp.cleanup());
// 거부 경로에서 Better Auth 가 남기는 경고(예: Password is too short)는 기대된 것 — 출력만 막는다
vi.spyOn(console, 'warn').mockImplementation(() => {});
beforeAll(() => jar.clear());

function cookieHeader(): string {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

// 브라우저처럼: Origin 을 붙여 /api/auth/* 라우트로 보내고, 응답 Set-Cookie 를 jar 에 반영한다.
async function call(path: string, body?: unknown): Promise<Response> {
  const handler = body === undefined ? route.GET : route.POST;
  const res = await handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, ...(jar.size ? { cookie: cookieHeader() } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  for (const sc of res.headers.getSetCookie()) {
    const [pair, ...attrs] = sc.split(';');
    const i = pair.indexOf('=');
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    const expired = !value || attrs.some((a) => /max-age=0\b/i.test(a.trim()));
    if (expired) jar.delete(name);
    else jar.set(name, value);
  }
  return res;
}

// 이메일 강사 가입은 AXLAB_ALLOW_SIGNUP=true 일 때만(첫 강사는 /setup)
async function withSignupAllowed<T>(fn: () => Promise<T>): Promise<T> {
  process.env.AXLAB_ALLOW_SIGNUP = 'true';
  try {
    return await fn();
  } finally {
    delete process.env.AXLAB_ALLOW_SIGNUP;
  }
}

test('강사 가입은 AXLAB_ALLOW_SIGNUP=true 일 때만 — 강사가 아직 없어도 닫혀 있다(첫 강사는 /setup)', async () => {
  const { isSignupOpen } = await import('@/server/auth');
  jar.clear();
  expect(isSignupOpen()).toBe(false);
  expect((await call('/sign-up/email', { email: 'first@example.com', password: 'secret1', name: '선착순' })).status).toBe(403);
});

test('강사: 이메일 가입 → 이메일 로그인, 세션 이름 일치, 계정 종류 instructor', async () => {
  jar.clear();
  const up = await withSignupAllowed(() => call('/sign-up/email', { email: 'kim@example.com', password: 'secret1', name: '김강사' }));
  expect(up.status).toBe(200);
  jar.clear();
  const res = await call('/sign-in/email', { email: 'kim@example.com', password: 'secret1' });
  expect(res.status).toBe(200);
  const v = await getViewerOrNull();
  expect(v).toMatchObject({ name: '김강사', kind: 'account' });
  expect((await requireViewerWithUiRole()).uiRole).toBe('staff');
});

test('강사가 이미 있으면 가입은 닫힌다(403), AXLAB_ALLOW_SIGNUP=true 면 열린다', async () => {
  const { isSignupOpen } = await import('@/server/auth');
  expect(isSignupOpen()).toBe(false);
  jar.clear();
  expect((await call('/sign-up/email', { email: 'park@example.com', password: 'secret1', name: '박강사' })).status).toBe(403);
  jar.clear();
  await withSignupAllowed(async () => {
    expect(isSignupOpen()).toBe(true);
    expect((await call('/sign-up/email', { email: 'park@example.com', password: 'secret1', name: '박강사' })).status).toBe(200);
  });
});

test('가입 요청에 username 을 넣으면 400 (username 선점 방지)', async () => {
  jar.clear();
  await withSignupAllowed(async () => {
    expect((await call('/sign-up/email', { email: 'sq@example.com', password: 'secret1', name: '선점', username: '홍길동' })).status).toBe(400);
    expect((await call('/sign-up/email', { email: 'sq@example.com', password: 'secret1', name: '선점', displayUsername: '홍길동' })).status).toBe(400);
  });
});

test('강사 가입은 클라이언트가 보낸 계정 종류를 무시한다', async () => {
  jar.clear();
  await withSignupAllowed(async () => {
  const up = await call('/sign-up/email', { email: 'lee@example.com', password: 'secret1', name: '이강사', accountKind: 'learner' });
  // input:false 필드라 무시되고, 이메일 가입이므로 instructor 로 만들어진다
  expect(up.status).toBe(200);
  expect((await requireViewerWithUiRole()).uiRole).toBe('staff');
  });
});

test('강사 가입 비밀번호는 MIN_PW(6) 이상', async () => {
  jar.clear();
  const up = await withSignupAllowed(() => call('/sign-up/email', { email: 'short@example.com', password: 'abc12', name: '짧은' }));
  expect(up.status).toBe(400);
});

test('수강생: 서버 admin.createUser(한글 username) → username 로그인, 6자 미만 거부', async () => {
  const auth = getAuth();
  const created = await auth.api.createUser({
    body: { email: 'learner-1@axlab.invalid', password: 'abc123', name: '홍길동', data: { username: '홍길동' } },
  });
  expect(created.user.name).toBe('홍길동');

  await expect(
    auth.api.createUser({
      body: { email: 'learner-2@axlab.invalid', password: 'abc12', name: '김짧음', data: { username: '김짧음' } },
    }),
  ).rejects.toThrow();

  jar.clear();
  const res = await call('/sign-in/username', { username: '홍길동', password: 'abc123' });
  expect(res.status).toBe(200);
  const v = await getViewerOrNull();
  expect(v).toMatchObject({ name: '홍길동', kind: 'account' });
  expect((await requireViewerWithUiRole()).uiRole).toBe('student');
});

test('createLearnerAccount: 이메일 없이 한글 실명 계정, 공백 trim·제어문자·길이 검증', async () => {
  const { createLearnerAccount } = await import('@/server/auth');
  const u = await createLearnerAccount({ username: '  박민수 ', name: '박민수', password: 'pw1234' });
  expect(u.username).toBe('박민수');
  await expect(createLearnerAccount({ username: '박', name: '박', password: 'pw1234' })).rejects.toThrow();
  await expect(createLearnerAccount({ username: '박\u0007민', name: '박민', password: 'pw1234' })).rejects.toThrow();
  await expect(createLearnerAccount({ username: '가'.repeat(41), name: 'x', password: 'pw1234' })).rejects.toThrow();
  await expect(createLearnerAccount({ username: '박민수', name: '박민수', password: 'pw1234' })).rejects.toThrow();

  jar.clear();
  expect((await call('/sign-in/username', { username: '박민수', password: 'pw1234' })).status).toBe(200);
});

test('HTTP 로는 admin 엔드포인트를 쓸 수 없다', async () => {
  jar.clear();
  await call('/sign-in/email', { email: 'kim@example.com', password: 'secret1' });
  const res = await call('/admin/create-user', { email: 'x@axlab.invalid', password: 'abc123', name: 'x' });
  expect(res.status).toBe(404);
  expect((await call('/admin/list-users')).status).toBe(404);
});

test('계정 사용자는 이름·username 을 바꿀 수 없다, 이상한 이름은 500 이 아니라 400', async () => {
  jar.clear();
  expect((await call('/sign-in/username', { username: '홍길동', password: 'abc123' })).status).toBe(200);
  expect((await call('/update-user', { name: '김강사(강사)'.padEnd(5000, 'x') })).status).toBe(400);
  expect((await call('/update-user', { name: '홍길순' })).status).toBe(400);
  expect((await call('/update-user', { username: '새아이디' })).status).toBe(400);
  expect((await call('/update-user', { displayUsername: '새아이디' })).status).toBe(400);
  expect((await call('/update-user', { name: { a: 1 } })).status).toBe(400);
  expect((await call('/update-user', { image: 'http://x/y.png' })).status).toBe(400);
  expect(await getViewerOrNull()).toMatchObject({ name: '홍길동' });
  jar.clear();
  expect((await call('/sign-in/username', { username: '홍길동', password: 'abc123' })).status).toBe(200);
  // 강사도 마찬가지
  jar.clear();
  await call('/sign-in/email', { email: 'kim@example.com', password: 'secret1' });
  expect((await call('/update-user', { name: '다른이름' })).status).toBe(400);
});

test('PIN 익명 사용자: username 은 못 정하고, 닉네임은 검증·trim 후 저장', async () => {
  jar.clear();
  expect((await call('/sign-in/anonymous', {})).status).toBe(200);
  expect((await call('/update-user', { username: '박민수' })).status).toBe(400);
  expect((await call('/update-user', { name: { a: 1 } })).status).toBe(400);
  expect((await call('/update-user', { name: '   ' })).status).toBe(400);
  expect((await call('/update-user', { name: '가'.repeat(41) })).status).toBe(400);
  expect((await call('/update-user', { name: '판\u0007다' })).status).toBe(400);
  expect((await call('/update-user', { name: '  씩씩한 판다  ' })).status).toBe(200);
  expect(await getViewerOrNull()).toMatchObject({ kind: 'anonymous', name: '씩씩한 판다' });
});

test('PIN: 익명 로그인 → kind anonymous, 닉네임이 표시 이름', async () => {
  jar.clear();
  expect((await call('/sign-in/anonymous', {})).status).toBe(200);
  expect((await call('/update-user', { name: '용감한 판다' })).status).toBe(200);
  const v = await getViewerOrNull();
  expect(v).toMatchObject({ kind: 'anonymous', name: '용감한 판다' });
  expect((await requireViewerWithUiRole()).uiRole).toBe('student');
});

test('공용 PC: A 로그인 → signOut → 같은 쿠키 jar 로 세션 없음', async () => {
  jar.clear();
  await call('/sign-in/email', { email: 'kim@example.com', password: 'secret1' });
  const before = cookieHeader();
  expect(await getViewerOrNull()).not.toBeNull();
  expect((await call('/sign-out', {})).status).toBe(200);
  expect(await getViewerOrNull()).toBeNull();
  // 지워지기 전 쿠키를 그대로 다시 보내도 서버 세션이 없어 null
  jar.clear();
  for (const p of before.split('; ')) {
    const i = p.indexOf('=');
    jar.set(p.slice(0, i), p.slice(i + 1));
  }
  expect(await getViewerOrNull()).toBeNull();
});

test('세션 쿠키: http 공개 주소면 Secure 아님', async () => {
  jar.clear();
  const res = await call('/sign-in/email', { email: 'kim@example.com', password: 'secret1' });
  const sc = res.headers.getSetCookie().join('\n');
  expect(sc).toMatch(/session_token=/);
  expect(sc).not.toMatch(/;\s*Secure/i);
  expect(sc).not.toMatch(/__Secure-/);
});

test('AXLAB_SECRET 이 없으면 데이터 폴더에 0600 으로 한 번 만들어 재사용한다', async () => {
  const { statSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { resolveSecret } = await import('@/server/auth');
  const p = join(tmp.dir, 'secret');
  const s1 = resolveSecret();
  expect(statSync(p).mode & 0o777).toBe(0o600);
  expect(readFileSync(p, 'utf8').trim()).toBe(s1);
  expect(resolveSecret()).toBe(s1);
  expect(s1.length).toBeGreaterThanOrEqual(32);
});

test('교육장 IPv4 로 접속해도 같은 출처면 로그인되고, 다른 출처는 막힌다', async () => {
  // 쿠키가 있는 요청(이미 로그인한 브라우저)에서 Better Auth 가 출처를 검사한다
  const signIn = (host: string, origin: string) =>
    route.POST(
      new Request(`http://${host}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host, origin, cookie: 'x=1' },
        body: JSON.stringify({ email: 'kim@example.com', password: 'secret1' }),
      }),
    );
  expect((await signIn('192.168.0.7:3000', 'http://192.168.0.7:3000')).status).toBe(200);
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await signIn('192.168.0.7:3000', 'http://evil.example')).status).toBe(403);
  err.mockRestore();
});
