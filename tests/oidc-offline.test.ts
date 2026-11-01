import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 연결은 받지만 응답하지 않는 서버 — 닿지 않는 주소(10.255.255.1 같은)의 timeout 없는 대기를 결정적으로 흉내 낸다
const hang = createServer(() => {});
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
