import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// Better Auth 내장 빈도 제한을 켠(운영과 같은) 인스턴스로 확인한다. IP 는 라우트와 같은 withAuthClientIp(clientIp()) 로 정한다.
const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
process.env.AXLAB_ALLOW_SIGNUP = 'true';
delete process.env.AXLAB_SECRET;
vi.spyOn(console, 'warn').mockImplementation(() => {});

const { buildAuth, withAuthClientIp, AUTH_IP_HEADER, createLearnerAccount } = await import('@/server/auth');
const { markPeerHeaderSet } = await import('@/server/peer');
const { loginThrottle } = await import('@/server/login-throttle');
const auth = buildAuth({ rateLimit: true });

afterEach(() => {
  markPeerHeaderSet(false);
  delete process.env.AXLAB_TRUST_PROXY;
});
afterAll(() => {
  delete process.env.AXLAB_PUBLIC_URL;
  delete process.env.AXLAB_ALLOW_SIGNUP;
  tmp.cleanup();
});

function post(path: string, body: unknown, headers: Record<string, string>) {
  loginThrottle.clear(); // 이 파일은 IP 단위 제한을 본다 — 계정 단위 잠금(login-throttle.test.ts)은 끈다
  const req = new Request(`${BASE}/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, ...headers },
    body: JSON.stringify(body),
  });
  return auth.handler(withAuthClientIp(req));
}

test('withAuthClientIp: 클라이언트가 보낸 x-axlab-client-ip 는 버리고 clientIp() 값만 넣는다', async () => {
  const forged = new Request(`${BASE}/x`, { method: 'POST', headers: { [AUTH_IP_HEADER]: '6.6.6.6', 'x-axlab-peer': '10.0.0.9' }, body: '{"a":1}' });
  const noMark = withAuthClientIp(forged);
  expect(noMark.headers.get(AUTH_IP_HEADER)).toBeNull();
  expect(await noMark.text()).toBe('{"a":1}');
  markPeerHeaderSet();
  const r = withAuthClientIp(new Request(`${BASE}/x`, { headers: { [AUTH_IP_HEADER]: '6.6.6.6', 'x-axlab-peer': '10.0.0.9' } }));
  expect(r.headers.get(AUTH_IP_HEADER)).toBe('10.0.0.9');
});

test('withAuthClientIp: 다른 런타임의 Request(이 런타임 Request 의 내부 상태가 없는 객체)도 복제한다 — Node 25 의 #state 오류 방지', async () => {
  // Next 가 넘기는 요청은 다른 undici 의 Request 일 수 있다 — new Request(req, …) 는 이 런타임 Request 의 비공개 상태를 읽다가 터진다
  const real = new Request(`${BASE}/x?q=1`, { method: 'POST', headers: { 'content-type': 'application/json', [AUTH_IP_HEADER]: '6.6.6.6' }, body: '{"b":2}' });
  const foreign = { url: real.url, method: real.method, headers: real.headers, body: real.body, signal: real.signal, redirect: real.redirect } as unknown as Request;
  const r = withAuthClientIp(foreign);
  expect(r).toBeInstanceOf(Request);
  expect(r.url).toBe(`${BASE}/x?q=1`);
  expect(r.method).toBe('POST');
  expect(r.headers.get('content-type')).toBe('application/json');
  expect(r.headers.get(AUTH_IP_HEADER)).toBeNull();
  expect(await r.text()).toBe('{"b":2}');
  const get = withAuthClientIp({ url: `${BASE}/g`, method: 'GET', headers: new Headers(), body: null } as unknown as Request);
  expect(get.method).toBe('GET');
  expect(get.body).toBeNull();
});

test('수업 시작: 서로 다른 IP(x-axlab-peer) 30명이 몇 초 안에 익명 로그인 → 모두 200', async () => {
  markPeerHeaderSet();
  const res = await Promise.all(Array.from({ length: 30 }, (_, i) => post('/sign-in/anonymous', {}, { 'x-axlab-peer': `10.1.0.${i + 1}` })));
  expect(res.map((r) => r.status)).toEqual(Array(30).fill(200));
});

test('NAT IP 하나 뒤 교육장: 한 IP 에서 1초 안에 익명 로그인 40회 → 모두 200, 분당 120회를 넘으면 429', async () => {
  markPeerHeaderSet();
  const t0 = Date.now();
  const res = await Promise.all(Array.from({ length: 40 }, () => post('/sign-in/anonymous', {}, { 'x-axlab-peer': '10.2.0.1' })));
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(res.map((r) => r.status)).toEqual(Array(40).fill(200));
  const more: number[] = [];
  for (let i = 0; i < 81; i++) more.push((await post('/sign-in/anonymous', {}, { 'x-axlab-peer': '10.2.0.1' })).status);
  expect(more.slice(0, 80).every((s) => s === 200)).toBe(true);
  expect(more[80]).toBe(429);
});

test('한 IP 의 비밀번호 추측(/sign-in/username)은 결국 429 — x-forwarded-for·x-axlab-client-ip 를 바꿔 보내도 피하지 못한다', async () => {
  await createLearnerAccount({ username: '홍길동', name: '홍길동', password: 'secret1' });
  markPeerHeaderSet();
  const st: number[] = [];
  for (let i = 0; i < 15; i++) {
    const r = await post('/sign-in/username', { username: '홍길동', password: 'wrong' + i }, { 'x-axlab-peer': '10.3.0.1', 'x-forwarded-for': `203.0.113.${i}`, [AUTH_IP_HEADER]: `198.51.100.${i}` });
    st.push(r.status);
  }
  expect(st.slice(0, 10).every((s) => s === 401)).toBe(true);
  expect(st.slice(10)).toEqual(Array(5).fill(429));
  // 다른 IP 는 영향 없음
  expect((await post('/sign-in/username', { username: '홍길동', password: 'secret1' }, { 'x-axlab-peer': '10.3.0.2' })).status).toBe(200);
});

test('AXLAB_TRUST_PROXY=true: cf-connecting-ip 별로 센다(서로 다른 IP 는 각자 칸)', async () => {
  process.env.AXLAB_TRUST_PROXY = 'true';
  const a: number[] = [];
  for (let i = 0; i < 11; i++) a.push((await post('/sign-in/username', { username: 'nobody', password: 'x' + i }, { 'cf-connecting-ip': '192.0.2.10' })).status);
  expect(a.at(-1)).toBe(429);
  expect((await post('/sign-in/username', { username: 'nobody', password: 'y' }, { 'cf-connecting-ip': '192.0.2.11' })).status).toBe(401);
});

test('믿을 IP 가 없으면(server.ts 아님·프록시 아님) 모두가 한 칸을 나눠 쓰지 않는다 — 30명 연속 익명 로그인 200', async () => {
  const st: number[] = [];
  for (let i = 0; i < 30; i++) st.push((await post('/sign-in/anonymous', {}, { 'x-forwarded-for': '10.9.9.9' })).status);
  expect(st).toEqual(Array(30).fill(200));
});

test('/sign-up/email 은 그대로 엄격(Better Auth 기본 10초 3회, IP 별)', async () => {
  markPeerHeaderSet();
  const st: number[] = [];
  for (let i = 0; i < 4; i++) st.push((await post('/sign-up/email', { email: `su${i}@example.com`, password: 'secret1', name: '강사' + i }, { 'x-axlab-peer': '10.4.0.1' })).status);
  expect(st).toEqual([200, 200, 200, 429]);
});
