import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 가짜 OAuth2 공급자: /token 은 아무 code 나 받고, /me 는 지금 설정된 프로필을 돌려준다.
let profile: Record<string, unknown> = {};
const idp = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url?.startsWith('/token')) res.end(JSON.stringify({ access_token: 'at', token_type: 'Bearer' }));
  else if (req.url?.startsWith('/me')) res.end(JSON.stringify(profile));
  else {
    res.statusCode = 404;
    res.end('{}');
  }
});
await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
const IDP = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;

const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
delete process.env.AXLAB_SECRET;
process.env.AXLAB_OIDC_PROVIDERS = JSON.stringify([
  { id: 'fake', name: '가짜 공급자', type: 'oauth2', authorizationUrl: `${IDP}/authorize`, tokenUrl: `${IDP}/token`, userInfoUrl: `${IDP}/me`, clientId: 'cid', clientSecret: 'csecret' },
]);

const { getAuth, createLearnerAccount } = await import('@/server/auth');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const route = await import('@/app/api/auth/[...all]/route');
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

afterAll(async () => {
  await new Promise((r) => idp.close(r));
  tmp.cleanup();
});

// 브라우저처럼 로그인 시작 → 공급자에서 돌아오는 콜백. 콜백 Response(리다이렉트)를 돌려준다.
async function externalLogin(): Promise<Response> {
  const start = await route.POST(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ provider: 'fake', callbackURL: '/courses', errorCallbackURL: '/login' }),
    }),
  );
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get('state')!;
  expect(url.startsWith(`${IDP}/authorize`)).toBe(true);
  const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return route.GET(new Request(`${BASE}/api/auth/callback/fake?code=abc&state=${state}`, { headers: { cookie } }));
}

const usersWithEmail = (email: string) => getDb().select().from(schema.users).all().filter((u) => u.email === email);
const accountsOf = (userId: string) => getDb().select().from(schema.accounts).all().filter((a) => a.userId === userId);

test('설정한 공급자로 로그인 시작 → 공급자 인증 주소로 안내(콜백 경로는 /api/auth/callback/<id>)', async () => {
  const start = await route.POST(
    new Request(`${BASE}/api/auth/sign-in/social`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ provider: 'fake', callbackURL: '/courses' }) }),
  );
  const { url } = (await start.json()) as { url: string };
  expect(new URL(url).searchParams.get('redirect_uri')).toBe(`${BASE}/api/auth/callback/fake`);
});

test('새 이메일의 외부 로그인 → 계정이 생기고 accountKind 는 learner', async () => {
  profile = { id: 'sub-1', email: 'new@example.com', email_verified: true, name: '새사람' };
  const res = await externalLogin();
  expect(res.headers.get('location')).toBe('/courses');
  const [u] = usersWithEmail('new@example.com');
  expect(u).toBeTruthy();
  expect(u.accountKind).toBe('learner');
  expect(accountsOf(u.id).map((a) => a.providerId)).toEqual(['fake']);
  // 같은 사람이 다시 로그인하면 같은 계정으로 들어간다(연결된 외부 계정은 그대로 동작)
  const again = await externalLogin();
  expect(again.headers.get('location')).toBe('/courses');
  expect(usersWithEmail('new@example.com')).toHaveLength(1);
  // 감사: 첫 로그인은 auth.external_first_login + auth.login, 다시 들어오면 auth.login 만(서버 범위 — 과정 없음)
  const { sql } = await import('drizzle-orm');
  const audit = getDb().select().from(schema.auditEvents).orderBy(sql`rowid`).all().filter((r) => r.targetId === u.id);
  expect(audit.map((r) => r.action)).toEqual(['auth.external_first_login', 'auth.login', 'auth.login']);
  expect(audit[0]).toMatchObject({ actorUserId: u.id, actorLabel: '새사람', actorKind: 'learner', courseId: null });
  expect(JSON.parse(audit[0].meta!)).toEqual({ provider: 'fake' });
  expect(JSON.parse(audit[1].meta!)).toEqual({ method: 'external' });
});

test('명단 계정과 이메일이 같은 외부 로그인 → 연결하지 않고 account_not_linked 로 실패', async () => {
  const learner = await createLearnerAccount({ email: 'x@y.com', name: '수강생', password: 'secret1' });
  expect(learner.emailVerified).toBe(false);
  profile = { id: 'sub-attacker', email: 'x@y.com', email_verified: true, name: '다른 사람' };
  const res = await externalLogin();
  const loc = new URL(res.headers.get('location')!, BASE);
  expect(loc.pathname).toBe('/login');
  expect(loc.searchParams.get('error')).toBe('account_not_linked');
  expect(res.headers.getSetCookie().some((c) => c.startsWith('better-auth.session_token'))).toBe(false);
  // 계정이 늘지도, 외부 계정이 붙지도 않았다
  expect(usersWithEmail('x@y.com')).toHaveLength(1);
  expect(accountsOf(learner.id).map((a) => a.providerId)).toEqual(['credential']);
});

test('강사(이메일 가입, 인증 전)와 이메일이 같아도 연결하지 않는다', async () => {
  process.env.AXLAB_ALLOW_SIGNUP = 'true';
  const su = await getAuth()
    .api.signUpEmail({ body: { name: '강사', email: 'teacher@example.com', password: 'secret1' } })
    .finally(() => delete process.env.AXLAB_ALLOW_SIGNUP);
  profile = { id: 'sub-t', email: 'teacher@example.com', email_verified: true, name: '강사' };
  const res = await externalLogin();
  expect(new URL(res.headers.get('location')!, BASE).searchParams.get('error')).toBe('account_not_linked');
  expect(accountsOf(su.user.id).map((a) => a.providerId)).toEqual(['credential']);
});

test('설정이 틀리면 getAuth() 가 바로 오류로 멈춘다(비밀은 담기지 않는다)', async () => {
  const saved = process.env.AXLAB_OIDC_PROVIDERS;
  process.env.AXLAB_OIDC_PROVIDERS = JSON.stringify([{ id: 'bad', name: 'x', type: 'oidc', clientId: 'c', clientSecret: 'TOPSECRET' }]);
  const g = globalThis as unknown as { __axlabAuth?: unknown };
  const cached = g.__axlabAuth;
  g.__axlabAuth = undefined;
  try {
    expect(() => getAuth()).toThrow(/AXLAB_OIDC_PROVIDERS\[0\] \(id "bad"\)/);
    try { getAuth(); } catch (e) { expect(String(e)).not.toContain('TOPSECRET'); }
  } finally {
    process.env.AXLAB_OIDC_PROVIDERS = saved;
    g.__axlabAuth = cached;
  }
});

// ── 외부 로그인 전용 계정을 과정에 붙이기 ────────────────────────────────────────
const C = await import('@/server/courses');
const R = await import('@/server/roster');
const newCourse = () => C.createCourse('inst1', { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
const memberRole = (courseId: string, userId: string) =>
  getDb().select().from(schema.courseMembers).all().find((m) => m.courseId === courseId && m.userId === userId)?.role;

test('확인된 이메일의 외부 계정은 이메일로 수강생·보조강사로 붙일 수 있고 비밀번호는 만들어지지 않는다', async () => {
  const now = new Date();
  getDb().insert(schema.users).values({ id: 'inst1', name: '강사', email: 'inst1@example.com', createdAt: now, updatedAt: now, accountKind: 'instructor' }).run();
  profile = { id: 'sub-v', email: 'verified@example.com', email_verified: true, name: '외부사람' };
  await externalLogin();
  const [u] = usersWithEmail('verified@example.com');
  const c1 = newCourse();
  const r = await R.addLearner(c1, { name: '외부사람', email: 'verified@example.com', password: 'whatever1' }, 'inst1');
  expect(r.existing).toBe(true);
  expect(memberRole(c1, u.id)).toBe('learner');
  expect(accountsOf(u.id).map((a) => a.providerId)).toEqual(['fake']); // credential 이 생기지 않았다
  // 소유 과정이 없으니 비밀번호 초기화는 403
  await expect(R.resetLearnerPassword(c1, u.id, 'hijack1', 'inst1')).rejects.toMatchObject({ status: 403 });
  expect(accountsOf(u.id).map((a) => a.providerId)).toEqual(['fake']);

  // 보조강사로 (강사가 된 뒤의 학습자로는 못 붙이지만 보조강사 추가는 가능)
  profile = { id: 'sub-v2', email: 'verified2@example.com', email_verified: true, name: '외부2' };
  await externalLogin();
  const [u2] = usersWithEmail('verified2@example.com');
  const c2 = newCourse();
  const a = await R.addAssistant(c2, { name: '외부2', email: 'verified2@example.com', perms: ['students'], password: 'unused1' }, 'inst1');
  expect(a.existing).toBe(true);
  expect(memberRole(c2, u2.id)).toBe('assistant');
  expect(accountsOf(u2.id).map((x) => x.providerId)).toEqual(['fake']);
});

test('확인되지 않은 이메일(email_verified false)의 외부 계정은 붙일 수 없다(409)', async () => {
  profile = { id: 'sub-u', email: 'unverified@example.com', email_verified: false, name: '미확인' };
  const res = await externalLogin();
  expect(res.headers.get('location')).toBe('/courses'); // 새 계정 생성은 된다
  const [u] = usersWithEmail('unverified@example.com');
  expect(u.emailVerified).toBe(false);
  const c = newCourse();
  await expect(R.addLearner(c, { name: '미확인', email: 'unverified@example.com', password: 'whatever1' }, 'inst1')).rejects.toMatchObject({ status: 409 });
  await expect(R.addAssistant(c, { name: '미확인', email: 'unverified@example.com', perms: ['students'], password: 'unused1' }, 'inst1')).rejects.toMatchObject({ status: 409 });
  expect(memberRole(c, u.id)).toBeUndefined();
});
