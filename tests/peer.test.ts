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

test('clientIp: AXLAB_TRUST_PROXY_HEADER 로 믿을 헤더를 하나만 정한다 — 다른 헤더의 위조 값은 읽지 않는다', () => {
  markPeerHeaderSet();
  process.env.AXLAB_TRUST_PROXY = 'true';
  try {
    const forged = new Headers({ 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '6.6.6.7, 203.0.113.9' });
    // nginx·Traefik 등 Cloudflare 아닌 프록시 뒤: x-forwarded-for 의 맨 오른쪽(프록시가 붙인 값)만. cf-connecting-ip 위조는 무시
    process.env.AXLAB_TRUST_PROXY_HEADER = 'x-forwarded-for';
    expect(clientIp(forged)).toBe('203.0.113.9');
    expect(clientIp(new Headers({ 'cf-connecting-ip': '6.6.6.6' }))).toBe('local');
    // Cloudflare 뒤: cf-connecting-ip 만(x-forwarded-for 는 보지 않음)
    process.env.AXLAB_TRUST_PROXY_HEADER = 'CF-Connecting-IP';
    expect(clientIp(forged)).toBe('6.6.6.6');
    expect(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4' }))).toBe('local');
    // 정하지 않거나 모르는 값이면 예전 순서(cf-connecting-ip → x-forwarded-for) — 시작 때 경고가 나온다
    for (const v of [undefined, '', 'x-real-ip']) {
      if (v === undefined) delete process.env.AXLAB_TRUST_PROXY_HEADER;
      else process.env.AXLAB_TRUST_PROXY_HEADER = v;
      expect(clientIp(forged)).toBe('6.6.6.6');
      expect(clientIp(new Headers({ 'x-forwarded-for': '9.9.9.9' }))).toBe('9.9.9.9');
    }
  } finally {
    delete process.env.AXLAB_TRUST_PROXY_HEADER;
  }
});

test('setPeerHeader 는 소켓 주소만 붙이고 "이 PC" 표시는 만들지 않는다 — 클라이언트가 보낸 x-axlab-local 같은 값은 아무도 읽지 않는다', async () => {
  const { setPeerHeader, PEER_HEADER } = await import('@/server/peer');
  const mk = (addr: string, headers: Record<string, string> = {}) => {
    const raw: string[] = [];
    for (const [k, v] of Object.entries(headers)) raw.push(k, v);
    const req = { headers: { ...headers }, rawHeaders: raw, socket: { remoteAddress: addr } } as unknown as import('node:http').IncomingMessage;
    setPeerHeader(req);
    return req;
  };
  const r = mk('127.0.0.1', { host: 'localhost:3000', origin: 'http://localhost:3000', 'x-axlab-local': '1' });
  expect(r.headers[PEER_HEADER]).toBe('127.0.0.1');
  // 소켓 주소는 클라이언트가 보낸 값이 아니라 실제 소켓 값으로 덮인다
  expect(mk('10.0.0.7', { [PEER_HEADER]: '127.0.0.1' }).headers[PEER_HEADER]).toBe('10.0.0.7');
});
