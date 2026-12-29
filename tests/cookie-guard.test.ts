import { once } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioc } from 'socket.io-client';
import { afterAll, afterEach, expect, test } from 'vitest';
import { withTempDb } from './helpers/db';

// 같은 사이트 실습 화면의 쿠키 던지기 방어(src/server/cookie-guard.ts) + https 공개 주소의 __Host- 인증 쿠키(src/server/auth.ts)
const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const G = await import('@/server/cookie-guard');
const { buildAuth } = await import('@/server/auth');
const { attachSocket } = await import('@/server/socket');

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  delete process.env.AXLAB_PUBLIC_URL;
  delete process.env.AXLAB_ALLOW_SIGNUP;
});

type Resp = { status: number; headers: IncomingMessage['headers']; body: string };
function get(port: number, path: string, headers: Record<string, string>): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// LMS 대역: server.ts 처럼 가드 → (앱) 자기 Set-Cookie 를 setHeader 로 덮어쓰기, 또는 writeHead 객체로
type Mode = 'setHeader' | 'writeHead' | 'writeHeadArray' | 'writeHeadPairs';
async function lms(mode: Mode): Promise<number> {
  const s = createServer({ maxHeaderSize: G.MAX_HEADER_SIZE }, (req, res) => {
    if (G.guardLmsCookies(req, res)) return;
    const body = JSON.stringify(req.headers.cookie ?? null);
    if (mode === 'setHeader') {
      res.setHeader('set-cookie', 'app=1; Path=/');
      res.end(body);
    } else if (mode === 'writeHead') res.writeHead(200, { 'Set-Cookie': ['app=1; Path=/'] }).end(body);
    else if (mode === 'writeHeadArray') {
      // 앱이 setHeader 로 쿠키를 심고, writeHead 는 다른 머리글만 배열로(Node: 배열에 든 이름만 덮어쓴다)
      res.setHeader('set-cookie', 'app=1; Path=/');
      res.writeHead(200, ['Content-Type', 'application/json']).end(body);
    } else res.writeHead(200, [['Set-Cookie', 'app=1; Path=/'], ['Content-Type', 'application/json']] as unknown as string[]).end(body);
  });
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  servers.push(s);
  return (s.address() as AddressInfo).port;
}

test('겹친 인증 쿠키 이름 찾기 · 경로 상위 · 도메인 변형', () => {
  expect(G.duplicateAuthCookies('better-auth.session_token=a; x=1; better-auth.session_token=b; __Host-better-auth.session_token=c')).toEqual(['better-auth.session_token']);
  expect(G.duplicateAuthCookies('better-auth.session_token=a; _xsrf=1; _xsrf=2')).toEqual([]);
  expect(G.pathPrefixes('/courses/abc/learn')).toEqual(['/', '/courses', '/courses/', '/courses/abc', '/courses/abc/', '/courses/abc/learn', '/courses/abc/learn/']);
  expect(G.domainVariants(['lms.example.com'])).toEqual([null, 'lms.example.com', 'example.com']);
  expect(G.domainVariants(['10.0.0.5', 'localhost', '[::1]'])).toEqual([null]);
  // 진짜 자리(host-only, Path=/)는 남기고, __Host- 이름은 지울 다른 자리가 없다
  const lines = G.expireLines(['better-auth.session_token', '__Host-better-auth.session_token'], '/a', ['lms.example.com'], true);
  expect(lines).not.toContain('better-auth.session_token=; Max-Age=0; Path=/');
  expect(lines).toContain('better-auth.session_token=; Max-Age=0; Path=/; Domain=example.com');
  expect(lines).toContain('better-auth.session_token=; Max-Age=0; Path=/a/');
  expect(lines.some((l) => l.startsWith('__Host-'))).toBe(false);
  expect(lines).toHaveLength(3 * 3 - 1);
});

test('인증 쿠키 이름이 겹치면 이 요청은 로그아웃 상태(인증 쿠키를 빼고 넘김) + 끼워 넣은 자리를 지우는 Set-Cookie(앱 Set-Cookie 도 남는다)', async () => {
  for (const mode of ['setHeader', 'writeHead', 'writeHeadArray', 'writeHeadPairs'] as const) {
    const port = await lms(mode);
    const r = await get(port, '/courses/abc', { host: 'lms.example.com', cookie: 'better-auth.session_token=VICTIM; theme=x; better-auth.session_token=ATTACKER' });
    expect(JSON.parse(r.body)).toBe('theme=x');
    const sc = [r.headers['set-cookie'] ?? []].flat();
    expect(sc).toContain('app=1; Path=/');
    expect(sc).toContain('better-auth.session_token=; Max-Age=0; Path=/courses/; Domain=example.com');
    expect(sc).toContain('better-auth.session_token=; Max-Age=0; Path=/courses');
    expect(sc).not.toContain('better-auth.session_token=; Max-Age=0; Path=/');
    // 겹치지 않으면 손대지 않는다
    const ok = await get(port, '/courses/abc', { host: 'lms.example.com', cookie: 'better-auth.session_token=VICTIM; theme=x' });
    expect(JSON.parse(ok.body)).toBe('better-auth.session_token=VICTIM; theme=x');
    expect([ok.headers['set-cookie']].flat()).toEqual(['app=1; Path=/']);
  }
});

test('Cookie 16KB 초과: 앱으로 넘기지 않고 LMS 소유가 아닌 이름을 지우는 431 화면(GET 은 한 번만 다시 열기) · 64KB 머리글까지 받는다', async () => {
  const port = await lms('setHeader');
  const junk = Array.from({ length: 40 }, (_, i) => `junk${i}=${'x'.repeat(500)}`).join('; ');
  const cookie = `better-auth.session_token=keep; ${junk}`;
  const r = await get(port, '/courses', { host: '10.0.0.5:3000', cookie });
  expect(r.status).toBe(431);
  const sc = [r.headers['set-cookie']].flat() as string[];
  expect(sc).toContain('junk0=; Max-Age=0; Path=/');
  expect(sc).toContain('junk39=; Max-Age=0; Path=/courses/');
  expect(sc.some((l) => l.startsWith('better-auth.'))).toBe(false);
  expect(r.body).toContain('url=/courses?axlab_cookie_reset=1');
  const again = await get(port, '/courses?axlab_cookie_reset=1', { host: '10.0.0.5:3000', cookie });
  expect(again.status).toBe(431);
  expect(again.body).not.toContain('http-equiv="refresh"');
  // 경로에 넣은 따옴표·꺾쇠는 화면에 그대로 나오지 않는다
  const xss = await get(port, '/a"><script>', { host: '10.0.0.5:3000', cookie });
  expect(xss.body).not.toContain('<script>');
  // 새로고침 주소는 슬래시 하나로 시작한다 — '//다른사이트' 모양이면 meta refresh 가 사이트 밖으로 나간다(열린 리디렉션)
  for (const path of ['/.//evil.example/x', '//evil.example/x', '/%2e//evil.example']) {
    const o = await get(port, path, { host: '10.0.0.5:3000', cookie });
    expect(o.status).toBe(431);
    const m = /url=([^"'>\s]+)/.exec(o.body);
    if (m) expect(m[1]).toMatch(/^\/(?!\/)/); // 새로고침이 있으면 반드시 '/x' 꼴(앞에 // 없음)
  }
});

test('socket.io 핸드셰이크: 인증 쿠키 이름이 겹치면 진짜 세션이 있어도 거부', async () => {
  process.env.AXLAB_PUBLIC_URL = 'http://127.0.0.1';
  process.env.AXLAB_ALLOW_SIGNUP = 'true';
  const auth = buildAuth({ rateLimit: false });
  const up = await auth.handler(
    new Request('http://127.0.0.1/api/auth/sign-up/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' }, body: JSON.stringify({ email: 'g@x.cd', password: 'secret12', name: 'G' }) }),
  );
  const cookie = up.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const http = createServer();
  servers.push(http);
  const io = attachSocket(http);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const tryConnect = (c: string) =>
    new Promise<string>((resolve) => {
      const s = ioc(url, { path: '/socket.io', transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { cookie: c } });
      s.once('connect', () => (s.disconnect(), resolve('ok')));
      s.once('connect_error', (e) => (s.disconnect(), resolve(e.message)));
    });
  expect(await tryConnect(cookie)).toBe('ok');
  expect(await tryConnect(`${cookie}; better-auth.session_token=tossed`)).toBe('Unauthorized');
  io.close();
});

test('https 공개 주소: Better Auth 쿠키 이름은 __Host- (Secure·Path=/·Domain 없음) · 다른 이름(접두 없음·__Secure-)으로는 세션이 아니다', async () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  process.env.AXLAB_ALLOW_SIGNUP = 'true';
  const auth = buildAuth({ rateLimit: false });
  const base = { origin: 'https://lms.example.com', host: 'lms.example.com' };
  const up = await auth.handler(
    new Request('https://lms.example.com/api/auth/sign-up/email', { method: 'POST', headers: { 'content-type': 'application/json', ...base }, body: JSON.stringify({ email: 'h@x.cd', password: 'secret12', name: 'H' }) }),
  );
  expect(up.status).toBe(200);
  const sc = up.headers.getSetCookie();
  expect(sc).toHaveLength(1);
  expect(sc[0]).toMatch(/^__Host-better-auth\.session_token=/);
  expect(sc[0]).toContain('Path=/');
  expect(sc[0]).toContain('Secure');
  expect(sc[0]).not.toMatch(/Domain=/i);
  const cookie = sc[0].split(';')[0];
  expect((await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user).toBeTruthy();
  expect(await auth.api.getSession({ headers: new Headers({ cookie: cookie.replace('__Host-', '') }) })).toBeNull();
  expect(await auth.api.getSession({ headers: new Headers({ cookie: cookie.replace('__Host-', '__Secure-') }) })).toBeNull();
  const out = await auth.handler(new Request('https://lms.example.com/api/auth/sign-out', { method: 'POST', headers: { ...base, cookie } }));
  expect(out.headers.getSetCookie().every((l) => l.startsWith('__Host-better-auth.') && l.includes('Max-Age=0'))).toBe(true);
});

const headerBytes = (lines: string[]) => lines.reduce((n, l) => n + 'Set-Cookie: '.length + l.length + 2, 0);

test('https: __Host- 세션은 겹친 다른 이름(better-auth.* — 하위 도메인이 던질 수 있다) 때문에 로그아웃되지 않는다 — 그 이름은 지우기만', async () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  expect(G.signOutDuplicates('__Host-better-auth.session_token=REAL; better-auth.session_token=a; better-auth.session_token=b')).toEqual([]);
  expect(G.signOutDuplicates('__Host-better-auth.session_token=REAL; __Host-better-auth.session_token=X')).toEqual(['__Host-better-auth.session_token']);
  const port = await lms('setHeader');
  const r = await get(port, '/courses/abc', { host: 'lms.example.com', cookie: '__Host-better-auth.session_token=REAL; better-auth.session_token=a; better-auth.session_token=b' });
  // 세션 쿠키는 그대로 앱으로
  expect(JSON.parse(r.body)).toBe('__Host-better-auth.session_token=REAL; better-auth.session_token=a; better-auth.session_token=b');
  const sc = [r.headers['set-cookie'] ?? []].flat();
  expect(sc).toContain('app=1; Path=/');
  // https 에서 LMS 는 접두 없는 이름을 쓰지 않는다 → host-only·Path=/ 자리도 지운다(Secure)
  expect(sc).toContain('better-auth.session_token=; Max-Age=0; Path=/; Secure');
  expect(sc).toContain('better-auth.session_token=; Max-Age=0; Path=/; Domain=example.com; Secure');
  expect(sc.some((l) => l.startsWith('__Host-'))).toBe(false);
  // __Host- 이름이 겹치면(이론상 같은 호스트만 가능) 예전처럼 로그아웃 상태
  const dup = await get(port, '/', { host: 'lms.example.com', cookie: '__Host-better-auth.session_token=REAL; __Host-better-auth.session_token=X; theme=1' });
  expect(JSON.parse(dup.body)).toBe('theme=1');
});

test('깊은 경로(8마디 넘게)에 끼워 넣은 쿠키도 그 경로에서 지운다', () => {
  const deep = '/a/b/c/d/e/f/g/h/i/j';
  expect(G.pathPrefixes(deep)).toContain(deep);
  expect(G.pathPrefixes(deep)).toContain(deep + '/');
  const lines = G.expireLines(['better-auth.session_token'], deep, ['lms.example.com'], true);
  expect(lines).toContain(`better-auth.session_token=; Max-Age=0; Path=${deep}; Domain=example.com`);
  // 아주 긴 경로(머리글 64KB 까지 올 수 있다): 쿠키 Path 가 될 수 있는 1024 바이트까지만 만든다(요청마다 큰 메모리를 쓰지 않게)
  const huge = G.pathPrefixes('/x'.repeat(30000));
  expect(huge.length).toBeLessThanOrEqual(1024);
  expect(Math.max(...huge.map((p) => p.length))).toBeLessThanOrEqual(1024);
});

test('지우는 Set-Cookie 는 머리글 바이트 예산 안(프록시 한도) — 깊은 경로·많은 이름에서도, 큰 쿠키부터', async () => {
  const deep = '/' + Array.from({ length: 40 }, (_, i) => `seg${i}`).join('/');
  const many = Array.from({ length: 50 }, (_, i) => `n${i}`);
  expect(headerBytes(G.expireLines(many, deep, ['a.b.lms.example.com'], false))).toBeLessThanOrEqual(G.SET_COOKIE_BUDGET);
  expect(G.SET_COOKIE_BUDGET).toBeLessThanOrEqual(16 * 1024);
  // 431 화면: 크기 큰 이름을 먼저 지운다
  const port = await lms('setHeader');
  const small = Array.from({ length: 150 }, (_, i) => `s${i}=1`).join('; ');
  const cookie = `${small}; big=${'x'.repeat(17000)}`;
  const r = await get(port, deep, { host: 'a.b.lms.example.com', cookie });
  expect(r.status).toBe(431);
  const sc = [r.headers['set-cookie']].flat() as string[];
  expect(headerBytes(sc)).toBeLessThanOrEqual(G.SET_COOKIE_BUDGET);
  expect(sc[0]).toMatch(/^big=/);
  // 겹친 인증 쿠키를 지우는 줄(앱 Set-Cookie 에 덧붙는다)도 예산 안
  const dupR = await get(port, deep, { host: 'a.b.lms.example.com', cookie: 'better-auth.session_token=a; better-auth.session_token=b; better-auth.state=1; better-auth.state=2' });
  const dsc = ([dupR.headers['set-cookie']].flat() as string[]).filter((l) => l !== 'app=1; Path=/');
  expect(dsc.length).toBeGreaterThan(0);
  expect(headerBytes(dsc)).toBeLessThanOrEqual(G.SET_COOKIE_BUDGET);
});

test('리뷰 1차: 세션 이름은 정확한 대소문자만 — __HOST-·BETTER-AUTH. 같은 변형은 남이 심은 것(로그아웃시키지 않고 모든 자리에서 지움)', async () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  const tossed = '__Host-better-auth.session_token=REAL; __HOST-better-auth.session_token=a; __HOST-better-auth.session_token=b';
  expect(G.signOutDuplicates(tossed)).toEqual([]);
  const port = await lms('setHeader');
  const r = await get(port, '/courses/abc', { host: 'lms.example.com', cookie: tossed });
  expect(JSON.parse(r.body)).toBe(tossed);
  const sc = [r.headers['set-cookie'] ?? []].flat();
  expect(sc).toContain('__HOST-better-auth.session_token=; Max-Age=0; Path=/; Secure');
  expect(sc).toContain('__HOST-better-auth.session_token=; Max-Age=0; Path=/; Domain=example.com; Secure');
  expect(sc.some((l) => l.startsWith('__Host-'))).toBe(false);
  // http: 세션 이름은 정확히 better-auth.*
  process.env.AXLAB_PUBLIC_URL = 'http://lms.example.com';
  const http = 'better-auth.session_token=V; BETTER-AUTH.session_token=a; BETTER-AUTH.session_token=b';
  expect(G.signOutDuplicates(http)).toEqual([]);
  const r2 = await get(port, '/', { host: 'lms.example.com', cookie: http });
  expect(JSON.parse(r2.body)).toBe(http);
  expect([r2.headers['set-cookie'] ?? []].flat()).toContain('BETTER-AUTH.session_token=; Max-Age=0; Path=/');
});

test('리뷰 1차: 예산이 모자라도 모든 이름의 Path=/ 자리부터 지운다(깊은 주소에서 얕은 자리가 굶지 않게)', () => {
  const deep = '/' + Array.from({ length: 40 }, (_, i) => `seg${i}`).join('/');
  const many = Array.from({ length: 30 }, (_, i) => `n${i}`);
  const lines = G.expireLines(many, deep, ['a.b.lms.example.com'], false);
  expect(headerBytes(lines)).toBeGreaterThan(G.SET_COOKIE_BUDGET - 200); // 예산이 찼다(깊은 자리는 다 못 지움)
  for (const n of many) expect(lines).toContain(`${n}=; Max-Age=0; Path=/; Domain=example.com`);
});
