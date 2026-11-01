import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 첫 설정(/setup): 강사 계정이 하나도 없을 때만, 서버가 시작할 때 출력한 설정 코드로 첫 강사를 만든다.
const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: async () => new Headers(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
}));

const BASE = 'http://10.0.0.5:3000';
let tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
delete process.env.AXLAB_SECRET;
delete process.env.AXLAB_ALLOW_SIGNUP;
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'log').mockImplementation(() => {});

const S = await import('@/server/setup');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const { getViewerOrNull } = await import('@/server/viewer');
const { markPeerHeaderSet } = await import('@/server/peer');
const setupRoute = await import('@/app/api/setup/route');
const LoginPage = (await import('@/app/login/page')).default;
const SetupPage = (await import('@/app/setup/page')).default;
const CoursesPage = (await import('@/app/courses/page')).default;
const { eq } = await import('drizzle-orm');

afterAll(() => {
  delete process.env.AXLAB_PUBLIC_URL;
  tmp.cleanup();
});
beforeEach(() => {
  S.setupLimiter.reset();
  jar.clear();
});
afterEach(() => {
  markPeerHeaderSet(false);
  delete process.env.AXLAB_SETUP_CODE;
});

function fresh() {
  tmp.cleanup();
  tmp = withTempDb();
}

function post(body: unknown, ip = '10.0.0.7', extra: Record<string, string> = {}) {
  return setupRoute.POST(
    new Request(`${BASE}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, 'x-axlab-peer': ip, ...extra },
      body: JSON.stringify(body),
    }),
  );
}
function keepCookies(res: Response) {
  for (const sc of res.headers.getSetCookie()) {
    const [pair] = sc.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
const instructors = () => getDb().select().from(schema.users).where(eq(schema.users.accountKind, 'instructor')).all();
const codeFile = () => join(tmp.dir, 'setup-code');
const good = (code: string) => ({ name: '김강사', email: 'Kim@Example.com', password: 'longpass1', code });

// redirect() 는 NEXT_REDIRECT 오류를 던진다 — 그 대상 주소
async function redirectOf(p: Promise<unknown> | unknown): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const d = (e as { digest?: string }).digest ?? '';
    if (!d.startsWith('NEXT_REDIRECT')) throw e;
    return d.split(';')[2] ?? null;
  }
}

test('설정 코드: 8자(XXXX-XXXX, 헷갈리는 글자 없음), AXLAB_DATA_DIR/setup-code 0600, 다시 불러도 같은 코드', () => {
  expect(S.isSetupPending()).toBe(true);
  const code = S.ensureSetupCode();
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  expect(readFileSync(codeFile(), 'utf8').trim()).toBe(code);
  expect(statSync(codeFile()).mode & 0o777).toBe(0o600);
  expect(S.ensureSetupCode()).toBe(code);
});

test('AXLAB_SETUP_CODE 가 있으면 그 값 — 영문·숫자가 없으면 무시하고 파일 코드', () => {
  process.env.AXLAB_SETUP_CODE = 'my-own-code';
  expect(S.ensureSetupCode()).toBe('my-own-code');
  process.env.AXLAB_SETUP_CODE = '----';
  expect(S.ensureSetupCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
});

test('코드 없음·틀린 코드 → 403, IP 당 10회 틀리면 맞는 코드도 429', async () => {
  markPeerHeaderSet();
  const code = S.ensureSetupCode()!;
  const { code: _omit, ...noCode } = good(code);
  void _omit;
  expect((await post(noCode)).status).toBe(403);
  for (let i = 0; i < 9; i++) expect((await post(good('AAAA-AAAA'))).status).toBe(403);
  expect((await post(good(code))).status).toBe(429);
  // 다른 IP 는 막히지 않는다(여기서는 입력 오류 400 으로 확인 — 계정은 만들지 않는다)
  expect((await post({ ...good(code), password: 'short' }, '10.0.0.8')).status).toBe(400);
  expect(instructors()).toHaveLength(0);
});

test('맞는 코드 → 강사 생성(이메일 확인됨), 세션 쿠키, 코드 파일 삭제 · 두 번째 설정은 409', async () => {
  const code = S.ensureSetupCode()!;
  // 대소문자·하이픈은 무시하고 비교한다
  const res = await post(good(code.toLowerCase().replace('-', '')));
  expect(res.status).toBe(200);
  keepCookies(res);
  const v = await getViewerOrNull();
  expect(v).toMatchObject({ name: '김강사', kind: 'account' });
  const [u] = instructors();
  expect(u).toMatchObject({ email: 'kim@example.com', emailVerified: true, accountKind: 'instructor', isOwner: true });
  expect(existsSync(codeFile())).toBe(false);
  expect(S.isSetupPending()).toBe(false);
  expect(S.ensureSetupCode()).toBeNull();

  expect((await post(good(code))).status).toBe(409);
  expect(instructors()).toHaveLength(1);
});

test('서버 PC 의 localhost 표시(x-axlab-local)가 있으면 코드 없이 설정 — 표시 없음·프록시 신뢰면 403', async () => {
  fresh();
  markPeerHeaderSet();
  S.ensureSetupCode();
  const { code: _omit, ...noCode } = good('');
  void _omit;
  const local = { 'x-axlab-local': '1', host: 'localhost:3000', origin: 'http://localhost:3000' };
  // 공개 주소(10.0.0.5 — 이 PC 아님)로 운영 중이면 표시가 있어도 코드가 필요하다
  expect((await post(noCode, '127.0.0.1', local)).status).toBe(403);
  process.env.AXLAB_PUBLIC_URL = 'http://localhost:3000';
  expect((await post(noCode, '127.0.0.1')).status).toBe(403);
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect((await post(noCode, '127.0.0.1', local)).status).toBe(403);
  delete process.env.AXLAB_TRUST_PROXY;
  expect(instructors()).toHaveLength(0);
  expect((await post(noCode, '127.0.0.1', local)).status).toBe(200);
  process.env.AXLAB_PUBLIC_URL = BASE;
  expect(instructors()).toHaveLength(1);
  expect(existsSync(codeFile())).toBe(false);
});

test('localhost 우회는 POST 에 loopback Origin 이 있을 때만 — Origin 없는 POST 는 표시가 있어도 코드가 필요하다', async () => {
  fresh();
  markPeerHeaderSet();
  S.ensureSetupCode();
  const { code: _omit, ...noCode } = good('');
  void _omit;
  delete process.env.AXLAB_PUBLIC_URL;
  try {
    const noOrigin = await setupRoute.POST(
      new Request('http://localhost:3000/api/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'localhost:3000', 'x-axlab-peer': '127.0.0.1', 'x-axlab-local': '1' },
        body: JSON.stringify(noCode),
      }),
    );
    expect(noOrigin.status).toBe(403);
    expect(instructors()).toHaveLength(0);
    const withOrigin = await post(noCode, '127.0.0.1', { 'x-axlab-local': '1', host: 'localhost:3000', origin: 'http://localhost:3000' });
    expect(withOrigin.status).toBe(200);
    expect(instructors()).toHaveLength(1);
  } finally {
    process.env.AXLAB_PUBLIC_URL = BASE;
  }
});

test('입력 검사: 이름·이메일·비밀번호(8자 이상) — 400, 계정은 만들지 않는다', async () => {
  fresh();
  const code = S.ensureSetupCode()!;
  expect((await post({ ...good(code), name: '' })).status).toBe(400);
  expect((await post({ ...good(code), email: 'not-an-email' })).status).toBe(400);
  expect((await post({ ...good(code), password: 'seven77' })).status).toBe(400);
  expect(instructors()).toHaveLength(0);
});

test('동시에 두 번 설정해도 강사는 하나', async () => {
  fresh();
  const code = S.ensureSetupCode()!;
  const [a, b] = await Promise.all([post(good(code)), post({ ...good(code), email: 'other@example.com' })]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  expect(instructors()).toHaveLength(1);
});

test('설정 전: /login·/courses → /setup · 설정 후: /setup → /login', async () => {
  fresh();
  expect(await redirectOf(LoginPage({ searchParams: Promise.resolve({}) }))).toBe('/setup');
  expect(await redirectOf(CoursesPage())).toBe('/setup');
  // /setup 은 그대로 보이고(코드가 없으면 만든다)
  expect(await redirectOf(SetupPage())).toBeNull();
  expect(existsSync(codeFile())).toBe(true);

  const res = await post(good(S.ensureSetupCode()!));
  expect(res.status).toBe(200);
  expect(await redirectOf(SetupPage())).toBe('/login');
  expect(await redirectOf(LoginPage({ searchParams: Promise.resolve({}) }))).toBeNull();
});

test('이미 수강생 계정이 쓰는 이메일 → 409, 강사는 생기지 않는다', async () => {
  fresh();
  const { createLearnerAccount } = await import('@/server/auth');
  await createLearnerAccount({ email: 'taken@example.com', name: '수강생', password: 'abc123' });
  const code = S.ensureSetupCode()!;
  expect((await post({ ...good(code), email: 'taken@example.com' })).status).toBe(409);
  expect(instructors()).toHaveLength(0);
  expect(existsSync(codeFile())).toBe(true);
});
