import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { markPeerHeaderSet, normalizePeer, PEER_HEADER, setPeerHeader } from '@/server/peer';
import { clientIp } from '@/server/courses';

// 커스텀 서버(server.ts)는 요청마다 setPeerHeader 로 실제 소켓 주소를 x-axlab-peer 에 넣는다 — 교육장 LAN(프록시 없음)에서도 PIN 입장 IP 한도가 돈다.

afterEach(() => {
  delete process.env.AXLAB_TRUST_PROXY;
  markPeerHeaderSet(false);
});

test('normalizePeer: IPv4-mapped IPv6 접두사를 뗀다', () => {
  expect(normalizePeer('::ffff:10.0.0.7')).toBe('10.0.0.7');
  expect(normalizePeer('::FFFF:192.168.0.3')).toBe('192.168.0.3');
  expect(normalizePeer('10.0.0.7')).toBe('10.0.0.7');
  expect(normalizePeer('::1')).toBe('::1');
  expect(normalizePeer(undefined)).toBe('');
});

test('실제 HTTP 서버: 클라이언트가 보낸 x-axlab-peer 는 지워지고 소켓 주소로 바뀐다 → clientIp 가 그 주소를 쓴다', async () => {
  markPeerHeaderSet();
  const seen: Array<{ peer: unknown; raw: string[]; ip: string }> = [];
  const server = createServer((req, res) => {
    setPeerHeader(req);
    const h = new Headers();
    for (let i = 0; i < req.rawHeaders.length; i += 2) h.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
    seen.push({ peer: req.headers[PEER_HEADER], raw: req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === PEER_HEADER), ip: clientIp(h) });
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-axlab-peer': '203.0.113.9' } });
    await fetch(`http://127.0.0.1:${port}/`);
  } finally {
    await new Promise((r) => server.close(r));
  }
  for (const s of seen) {
    expect(s.peer).toBe('127.0.0.1');
    expect(s.raw).toHaveLength(1);
    expect(s.ip).toBe('127.0.0.1');
  }
});

test('clientIp: server.ts 표시가 없으면(next 단독 실행) 클라이언트가 보낸 x-axlab-peer 를 믿지 않는다 → local', () => {
  expect(clientIp(new Headers({ 'x-axlab-peer': '10.1.2.3' }))).toBe('local');
  expect(clientIp(new Headers({ 'x-axlab-peer': '10.9.9.9' }))).toBe('local');
});

test('clientIp: (server.ts 표시) AXLAB_TRUST_PROXY 가 없으면 x-axlab-peer(없으면 local), 있으면 전달 헤더만(peer 무시)', () => {
  markPeerHeaderSet();
  const h = new Headers({ 'x-axlab-peer': '10.1.2.3', 'x-forwarded-for': '1.1.1.1' });
  expect(clientIp(h)).toBe('10.1.2.3');
  expect(clientIp(new Headers({ 'x-forwarded-for': '1.1.1.1' }))).toBe('local');
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect(clientIp(h)).toBe('1.1.1.1');
  expect(clientIp(new Headers({ 'x-axlab-peer': '10.1.2.3' }))).toBe('local');
});

test('LOCAL_HEADER: 소켓이 127.x·::1 이고 전달 헤더가 없을 때만 server 가 붙인다(클라이언트 값은 지움) · isLoopbackRequest 는 그 표시 + 프록시 신뢰 꺼짐', async () => {
  const { isLoopbackRequest, LOCAL_HEADER } = await import('@/server/peer');
  const req = (addr: string, extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { host: 'localhost:3000', ...extra };
    const r = { socket: { remoteAddress: addr }, headers: { ...headers }, rawHeaders: Object.entries(headers).flat() } as unknown as import('node:http').IncomingMessage;
    setPeerHeader(r);
    return new Headers(r.headers as Record<string, string>);
  };
  expect(req('127.0.0.1').get(LOCAL_HEADER)).toBe('1');
  expect(req('::1').get(LOCAL_HEADER)).toBe('1');
  expect(req('::ffff:127.0.0.1').get(LOCAL_HEADER)).toBe('1');
  expect(req('10.0.0.7').get(LOCAL_HEADER)).toBeNull();
  expect(req('10.0.0.7', { [LOCAL_HEADER]: '1' }).get(LOCAL_HEADER)).toBeNull();
  for (const k of ['x-forwarded-for', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip'])
    expect(req('127.0.0.1', { [k]: '1.2.3.4' }).get(LOCAL_HEADER)).toBeNull();

  // DNS 리바인딩: 소켓은 127.0.0.1 이지만 Host·Origin 이 남의 도메인
  expect(req('127.0.0.1', { host: 'evil.example:3000' }).get(LOCAL_HEADER)).toBeNull();
  expect(req('127.0.0.1', { origin: 'http://evil.example:3000' }).get(LOCAL_HEADER)).toBeNull();
  expect(req('127.0.0.1', { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }).get(LOCAL_HEADER)).toBe('1');
  expect(req('::1', { host: '[::1]:3000', origin: 'http://[::1]:3000' }).get(LOCAL_HEADER)).toBe('1');

  const local = req('127.0.0.1');
  // server.ts 표시가 없으면 믿지 않는다
  expect(isLoopbackRequest(local)).toBe(false);
  markPeerHeaderSet();
  expect(isLoopbackRequest(local)).toBe(true);
  expect(isLoopbackRequest(req('10.0.0.7'))).toBe(false);
  // 표시가 있어도 요청 Host·Origin 이 이 PC 가 아니면 false
  expect(isLoopbackRequest(new Headers({ ...Object.fromEntries(local), host: 'evil.example' }))).toBe(false);
  expect(isLoopbackRequest(new Headers({ ...Object.fromEntries(local), origin: 'http://evil.example' }))).toBe(false);
  // 공개 주소로 운영하면 false, localhost 공개 주소는 그대로
  process.env.AXLAB_PUBLIC_URL = 'https://app.example.com';
  expect(isLoopbackRequest(local)).toBe(false);
  process.env.AXLAB_PUBLIC_URL = 'http://localhost:3000';
  expect(isLoopbackRequest(local)).toBe(true);
  delete process.env.AXLAB_PUBLIC_URL;
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect(isLoopbackRequest(local)).toBe(false);
});

test('isLoopbackRequest requireOrigin: POST /api/setup 우회는 loopback Origin 이 있을 때만(Origin 없음·이 PC 아닌 Origin 은 false)', async () => {
  const { isLoopbackRequest, isLoopbackOrigin, LOCAL_HEADER } = await import('@/server/peer');
  markPeerHeaderSet();
  const h = (extra: Record<string, string>) => new Headers({ host: 'localhost:3000', [LOCAL_HEADER]: '1', ...extra });
  // 같은 출처 GET(내비게이션)은 Origin 이 없다 — 화면(GET /setup)은 그대로 true
  expect(isLoopbackRequest(h({}))).toBe(true);
  // POST 판단: Origin 이 없으면 코드 필요
  expect(isLoopbackRequest(h({}), { requireOrigin: true })).toBe(false);
  expect(isLoopbackRequest(h({ origin: 'http://localhost:3000' }), { requireOrigin: true })).toBe(true);
  expect(isLoopbackRequest(h({ origin: 'http://127.0.0.1:3000' }), { requireOrigin: true })).toBe(true);
  expect(isLoopbackRequest(h({ origin: 'http://[::1]:3000' }), { requireOrigin: true })).toBe(true);
  expect(isLoopbackRequest(h({ origin: 'null' }), { requireOrigin: true })).toBe(false);
  expect(isLoopbackRequest(h({ origin: 'https://localhost:3000' }), { requireOrigin: true })).toBe(false);
  expect(isLoopbackRequest(h({ origin: 'http://evil.example' }), { requireOrigin: true })).toBe(false);

  expect(isLoopbackOrigin(undefined)).toBe(true);
  expect(isLoopbackOrigin(null, { allowMissing: false })).toBe(false);
  expect(isLoopbackOrigin('http://localhost:3000', { allowMissing: false })).toBe(true);
});
