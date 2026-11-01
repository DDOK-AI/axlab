import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 가입 동의: axlab.yaml 의 legal.terms_url·privacy_url·min_age 가 있으면 스스로 계정을 만드는 경로(첫 설정·강사 가입·외부 로그인 첫 로그인)는
// 동의 없이는 계정을 만들지 않고, 동의 시각·주소·판·나이를 계정에 남긴다. 강사가 만든 명단 계정·PIN 익명 입장은 대상이 아니다.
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
delete process.env.AXLAB_CONFIG;
process.env.AXLAB_OIDC_PROVIDERS = JSON.stringify([
  { id: 'fake', name: '가짜', type: 'oauth2', authorizationUrl: `${IDP}/authorize`, tokenUrl: `${IDP}/token`, userInfoUrl: `${IDP}/me`, clientId: 'cid', clientSecret: 'cs' },
]);
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});
vi.spyOn(console, 'log').mockImplementation(() => {});

const consent = await import('@/server/consent');
const { resetSiteConfigForTests } = await import('@/server/config');
const { getAuth, createLearnerAccount } = await import('@/server/auth');
const S = await import('@/server/setup');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const authRoute = await import('@/app/api/auth/[...all]/route');
const consentRoute = await import('@/app/api/consent/route');
const setupRoute = await import('@/app/api/setup/route');
const { eq } = await import('drizzle-orm');

const TERMS = 'https://op.example/terms';
const PRIVACY = 'https://op.example/privacy';
function writeConfig(yaml: string) {
  writeFileSync(join(tmp.dir, 'axlab.yaml'), yaml);
  resetSiteConfigForTests();
}
const FULL = `legal:\n  terms_url: "${TERMS}"\n  privacy_url: "${PRIVACY}"\n  version: "v3"\n  min_age: 14\n`;
const ALL = { terms: true, privacy: true, age: true };

afterAll(async () => {
  await new Promise((r) => idp.close(r));
  resetSiteConfigForTests();
  delete process.env.AXLAB_OIDC_PROVIDERS;
  tmp.cleanup();
});
beforeEach(() => {
  writeConfig(FULL);
  delete process.env.AXLAB_ALLOW_SIGNUP;
});

const userByEmail = (email: string) => getDb().select().from(schema.users).where(eq(schema.users.email, email)).get();

describe('checkConsent', () => {
  const legal = { termsUrl: TERMS, privacyUrl: PRIVACY, minAge: 14, version: 'v3' };
  test('설정이 없으면 필요 없음(null)', () => {
    expect(consent.consentRequired({})).toBe(false);
    expect(consent.checkConsent(undefined, {})).toBeNull();
  });
  test('하나라도 빠지면 400 Consent required', () => {
    for (const input of [undefined, {}, { terms: true, privacy: true }, { terms: true, age: true }, { privacy: true, age: true }, { terms: 'yes', privacy: true, age: true }]) {
      expect(() => consent.checkConsent(input, legal)).toThrow(expect.objectContaining({ status: 400, message: consent.CONSENT_REQUIRED }));
    }
  });
  test('모두 동의하면 기록(시각·주소·판·나이)', () => {
    const r = consent.checkConsent(ALL, legal, 1_800_000_000_000)!;
    expect(r).toEqual({ consentAt: new Date(1_800_000_000_000), consentTermsUrl: TERMS, consentPrivacyUrl: PRIVACY, consentMinAge: 14, consentVersion: 'v3' });
  });
  test('나이만 설정돼 있으면 나이 확인만', () => {
    expect(consent.checkConsent({ age: true }, { minAge: 14 })).toMatchObject({ consentMinAge: 14, consentTermsUrl: null, consentPrivacyUrl: null });
    expect(() => consent.checkConsent({ terms: true, privacy: true }, { minAge: 14 })).toThrow();
  });
  test('동의 쿠키: 서명·만료·설정 변경을 확인한다', () => {
    const rec = consent.checkConsent(ALL, legal)!;
    const value = consent.signConsent(rec, Date.now());
    expect(consent.verifyConsent(value, legal)).toMatchObject({ consentTermsUrl: TERMS, consentMinAge: 14 });
    expect(consent.verifyConsent(value.slice(0, -2) + 'xx', legal)).toBeNull();
    expect(consent.verifyConsent(consent.signConsent(rec, Date.now() - 11 * 60_000), legal)).toBeNull();
    // 동의한 뒤 운영자가 약관 주소를 바꾸면 다시 동의해야 한다
    expect(consent.verifyConsent(value, { ...legal, termsUrl: 'https://op.example/terms-v4' })).toBeNull();
  });
});

describe('첫 설정(/setup)', () => {
  const post = (body: unknown) =>
    setupRoute.POST(
      new Request(`${BASE}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, 'x-axlab-peer': '10.0.0.7' }, body: JSON.stringify(body) }),
    );
  test('동의 없이는 400 이고 강사가 생기지 않는다 → 동의하면 만들고 기록한다', async () => {
    const code = S.ensureSetupCode({ quiet: true })!;
    const base = { name: '김강사', email: 'kim@example.com', password: 'longpass1', code };
    const r1 = await post(base);
    expect(r1.status).toBe(400);
    expect(await r1.json()).toEqual({ error: consent.CONSENT_REQUIRED });
    const r2 = await post({ ...base, consent: { terms: true, privacy: true } });
    expect(r2.status).toBe(400);
    expect(userByEmail('kim@example.com')).toBeUndefined();
    expect(S.isSetupPending()).toBe(true);
    const r3 = await post({ ...base, consent: ALL });
    expect(r3.status).toBe(200);
    const u = userByEmail('kim@example.com')!;
    expect(u.accountKind).toBe('instructor');
    expect(u.consentAt).toBeInstanceOf(Date);
    expect(u).toMatchObject({ consentTermsUrl: TERMS, consentPrivacyUrl: PRIVACY, consentMinAge: 14, consentVersion: 'v3' });
  });
});

describe('강사 이메일 가입(/sign-up/email)', () => {
  const signUp = (body: Record<string, unknown>) =>
    authRoute.POST(new Request(`${BASE}/api/auth/sign-up/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body) }));

  test('동의 없이는 거부, 동의하면 기록', async () => {
    process.env.AXLAB_ALLOW_SIGNUP = 'true';
    const body = { name: '이강사', email: 'lee@example.com', password: 'secret12' };
    const r1 = await signUp(body);
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as { code?: string }).code).toBe('CONSENT_REQUIRED');
    expect(userByEmail('lee@example.com')).toBeUndefined();
    const r2 = await signUp({ ...body, consent: ALL });
    expect(r2.status).toBe(200);
    expect(userByEmail('lee@example.com')).toMatchObject({ accountKind: 'instructor', consentTermsUrl: TERMS, consentMinAge: 14 });
  });

  test('클라이언트가 동의 칸(consentAt 등)을 직접 넣을 수 없다', async () => {
    process.env.AXLAB_ALLOW_SIGNUP = 'true';
    const r = await signUp({ name: '박', email: 'park@example.com', password: 'secret12', consentAt: 1, consentTermsUrl: 'x' });
    expect(r.status).toBe(400);
    expect(userByEmail('park@example.com')).toBeUndefined();
  });

  test('설정이 없으면 체크 없이 가입되고 동의 기록은 비어 있다', async () => {
    writeConfig('');
    process.env.AXLAB_ALLOW_SIGNUP = 'true';
    const r = await signUp({ name: '최', email: 'choi@example.com', password: 'secret12' });
    expect(r.status).toBe(200);
    expect(userByEmail('choi@example.com')).toMatchObject({ consentAt: null, consentTermsUrl: null });
  });
});

describe('강사가 만든 계정·PIN 익명은 동의 대상이 아니다', () => {
  test('명단 계정은 체크 없이 만들어진다(강사 책임)', async () => {
    const u = await createLearnerAccount({ email: 'learner@example.com', name: '수강생', password: 'secret1' });
    expect(userByEmail('learner@example.com')).toMatchObject({ id: u.id, consentAt: null });
  });
  test('익명 로그인은 그대로', async () => {
    const r = await getAuth().api.signInAnonymous({ headers: new Headers({ origin: BASE }) });
    expect(r?.user.id).toBeTruthy();
  });
});

describe('외부 로그인 첫 로그인', () => {
  async function externalLogin(extraCookie = ''): Promise<Response> {
    const start = await authRoute.POST(
      new Request(`${BASE}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE },
        body: JSON.stringify({ provider: 'fake', callbackURL: '/courses', errorCallbackURL: '/login' }),
      }),
    );
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    const cookie = [...start.headers.getSetCookie().map((c) => c.split(';')[0]), extraCookie].filter(Boolean).join('; ');
    return authRoute.GET(new Request(`${BASE}/api/auth/callback/fake?code=abc&state=${state}`, { headers: { cookie } }));
  }
  async function consentCookie(body: unknown): Promise<{ res: Response; cookie: string }> {
    const res = await consentRoute.POST(new Request(`${BASE}/api/consent`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body) }));
    return { res, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
  }

  test('동의 쿠키 없이 처음 들어오면 계정을 만들지 않고 /login?error=consent_required', async () => {
    profile = { id: 'sub-1', email: 'ext@example.com', email_verified: true, name: '외부' };
    const res = await externalLogin();
    const loc = new URL(res.headers.get('location')!, BASE);
    expect(loc.pathname).toBe('/login');
    expect(loc.searchParams.get('error')).toBe('consent_required');
    expect(userByEmail('ext@example.com')).toBeUndefined();
  });

  test('/api/consent: 빠진 동의는 400, 모두 동의하면 쿠키 → 첫 로그인이 계정을 만들고 기록한다. 다시 로그인할 때는 쿠키가 필요 없다', async () => {
    expect((await consentCookie({ terms: true })).res.status).toBe(400);
    const { res, cookie } = await consentCookie(ALL);
    expect(res.status).toBe(204);
    const sc = res.headers.getSetCookie()[0];
    expect(sc).toMatch(/^axlab_consent=/);
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
    expect(sc).toMatch(/Max-Age=600/);
    profile = { id: 'sub-2', email: 'ext2@example.com', email_verified: true, name: '외부2' };
    const r = await externalLogin(cookie);
    expect(r.headers.get('location')).toBe('/courses');
    expect(userByEmail('ext2@example.com')).toMatchObject({ accountKind: 'learner', consentTermsUrl: TERMS, consentPrivacyUrl: PRIVACY, consentMinAge: 14 });
    const again = await externalLogin();
    expect(again.headers.get('location')).toBe('/courses');
  });

  test('/api/consent 는 다른 출처를 막는다', async () => {
    const res = await consentRoute.POST(new Request(`${BASE}/api/consent`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' }, body: JSON.stringify(ALL) }));
    expect(res.status).toBe(403);
  });
});
