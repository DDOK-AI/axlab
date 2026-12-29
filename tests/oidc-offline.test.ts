import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 연결은 받지만 응답하지 않는 서버 — 닿지 않는 주소(10.255.255.1 같은)의 timeout 없는 대기를 결정적으로 흉내 낸다
// 뒤 시험에서 up 을 켜면 discovery 문서를 준다(늦게 살아난 SSO 서버)
let up = false;
const hang = createServer((_req, res) => {
  if (!up) return;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ issuer: HANG, authorization_endpoint: `${HANG}/authorize`, token_endpoint: `${HANG}/token`, userinfo_endpoint: `${HANG}/userinfo` }));
});
await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
const HANG = `http://127.0.0.1:${(hang.address() as AddressInfo).port}`;

const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
delete process.env.AXLAB_SECRET;
// 이메일 강사 가입은 AXLAB_ALLOW_SIGNUP=true 일 때만
process.env.AXLAB_ALLOW_SIGNUP = 'true';
process.env.AXLAB_OIDC_PROVIDERS = JSON.stringify([
  { id: 'sso', name: '사내', type: 'oidc', discoveryUrl: `${HANG}/.well-known/openid-configuration`, clientId: 'c', clientSecret: 's' },
]);
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

const route = await import('@/app/api/auth/[...all]/route');
afterAll(() => {
  hang.closeAllConnections();
  hang.close();
  delete process.env.AXLAB_ALLOW_SIGNUP;
  tmp.cleanup();
});

test('discovery 가 닿지 않아도 로컬 이메일 가입·로그인이 3초 안에 끝난다', async () => {
  const post = (path: string, body: unknown) =>
    route.POST(new Request(`${BASE}/api/auth${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body) }));
  const t0 = Date.now();
  expect((await post('/sign-up/email', { name: '강사', email: 'a@b.com', password: 'secret1' })).status).toBe(200);
  expect((await post('/sign-in/email', { email: 'a@b.com', password: 'secret1' })).status).toBe(200);
  expect(Date.now() - t0).toBeLessThan(3000);
}, 15000);

test('시작 때 닿지 않던 공급자도 살아난 뒤 로그인하면 discovery 를 다시 읽어 로그인 주소를 준다', async () => {
  up = true;
  const res = await route.POST(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ provider: 'sso', callbackURL: '/', disableRedirect: true }),
    }),
  );
  expect(res.status).toBe(200);
  const url = new URL(((await res.json()) as { url: string }).url);
  expect(`${url.origin}${url.pathname}`).toBe(`${HANG}/authorize`);
  expect(url.searchParams.get('client_id')).toBe('c');
}, 15000);
