import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { TunnelHub, stripHopByHop, type HubOptions } from '@/server/tunnel/hub';
import {
  CHUNK_BYTES,
  CLIENT_FRAME_KINDS,
  CLOSE,
  MAX_CONN_INFLIGHT,
  MAX_CONTROL_BYTES,
  MAX_FRAME_BYTES,
  MAX_STATS_BYTES,
  MAX_PATH,
  MAX_STREAMS,
  MAX_WS_MESSAGE_BYTES,
  MAX_WS_SINGLE_BYTES,
  MAX_WS_STREAMS,
  WS_PART_BYTES,
  wsParts,
  MAX_STREAM_ID,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  ProtocolError,
  REQUEST_IDLE_MS,
  STATS_MIN_INTERVAL_MS,
  STREAM_WINDOW,
  TUNNEL_PATH,
  decodeControl,
  decodeData,
  encodeControl,
  encodeData,
  type ControlFrame,
} from '@/server/tunnel/protocol';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/tunnel-frames.json', import.meta.url), 'utf8'));

describe('공유 문자열 모양 — 골든 픽스처(작업 폴더 이름·페어 주소)', () => {
  it('server 가 만드는 작업 폴더 이름·페어 주소가 픽스처 모양이고, 예시가 모양대로 갈린다', async () => {
    const { userSlugOf, courseSlugOf, pairPath } = await import('@/server/devices');
    const slug = new RegExp(fixtures.formats.workspaceSlug);
    const pair = new RegExp(fixtures.formats.pairPath);
    for (const id of ['u1', '사용자', 'x'.repeat(200)]) {
      expect(userSlugOf(id)).toMatch(slug);
      expect(courseSlugOf(id)).toMatch(slug);
    }
    expect(pairPath('ABCD2345')).toMatch(pair);
    for (const x of fixtures.formats.examples.workspaceSlug) expect(x).toMatch(slug);
    for (const x of fixtures.formats.examples.notWorkspaceSlug) expect(x).not.toMatch(slug);
    for (const x of fixtures.formats.examples.pairPath) expect(x).toMatch(pair);
    for (const x of fixtures.formats.examples.notPairPath) expect(x).not.toMatch(pair);
  });

  it('착석 고지 문장이 픽스처와 같다(페어 화면·/join 스크립트 — Python client 도 같은 픽스처로 확인)', async () => {
    const { SEAT_REMOTE_ACCESS_NOTICE } = await import('@/lib/seats');
    expect(SEAT_REMOTE_ACCESS_NOTICE).toBe(fixtures.formats.remoteAccessNotice);
    expect(SEAT_REMOTE_ACCESS_NOTICE).toContain('강사·보조강사');
  });
});

describe('터널 프로토콜 — 골든 프레임', () => {
  it('상수가 픽스처와 같다', () => {
    expect(fixtures.protocol).toBe(PROTOCOL_VERSION);
    expect(fixtures.constants).toEqual({
      maxFrameBytes: MAX_FRAME_BYTES,
      streamWindow: STREAM_WINDOW,
      maxWsSingleBytes: MAX_WS_SINGLE_BYTES,
      wsPartBytes: WS_PART_BYTES,
      maxWsMessageBytes: MAX_WS_MESSAGE_BYTES,
      chunkBytes: CHUNK_BYTES,
      maxStreams: MAX_STREAMS,
      maxWsStreams: MAX_WS_STREAMS,
      maxConnInflight: MAX_CONN_INFLIGHT,
      maxPath: MAX_PATH,
      pingIntervalMs: PING_INTERVAL_MS,
      requestIdleMs: REQUEST_IDLE_MS,
      maxStreamId: MAX_STREAM_ID,
      tunnelPath: TUNNEL_PATH,
      maxControlBytes: MAX_CONTROL_BYTES,
      maxStatsBytes: MAX_STATS_BYTES,
      statsMinIntervalMs: STATS_MIN_INTERVAL_MS,
    });
    expect([...CLIENT_FRAME_KINDS].sort()).toEqual([...fixtures.clientFrameKinds].sort());
    expect(fixtures.closeCodes).toEqual(CLOSE);
    expect(Object.keys(fixtures.closeCodesDoc).map(Number).sort()).toEqual(Object.values(CLOSE).sort());
  });

  it('받는 쪽 정규화(헤더 소문자·모르는 필드 버림·stats 그대로·한계값 허용)', () => {
    for (const c of fixtures.normalize) expect(decodeControl(c.text), c.name).toEqual(c.frame);
  });

  it('순서 예시의 프레임이 모두 해석된다', () => {
    const { textMessage, binaryMessage, creditWindow } = fixtures.sequences;
    expect(decodeControl(textMessage.frames[0].text)).toEqual({ t: 'ws-msg', id: 7, binary: false });
    expect(decodeData(Buffer.from(textMessage.frames[1].hex, 'hex')).payload.toString()).toBe('hi');
    expect(decodeData(Buffer.from(binaryMessage.frames[0].hex, 'hex'))).toMatchObject({ id: 7 });
    let w = STREAM_WINDOW;
    for (const st of creditWindow.steps) {
      if (st.send === 'data') {
        expect(w).toBeGreaterThan(0);
        expect(st.bytes).toBeLessThanOrEqual(CHUNK_BYTES);
        w -= st.bytes;
      }
      if (st.recv) w += (decodeControl(st.recv) as Extract<ControlFrame, { t: 'credit' }>).bytes;
      if (st.window !== undefined) expect(w).toBe(st.window);
    }
  });

  it('제어 프레임 인코딩·디코딩이 픽스처와 같다', () => {
    for (const c of fixtures.control) {
      expect(encodeControl(c.frame), c.name).toBe(c.text);
      expect(decodeControl(c.text), c.name).toEqual(c.frame);
    }
  });

  it('바이너리 프레임 [4B id][payload] 이 픽스처와 같다', () => {
    for (const d of fixtures.data) {
      const payload = Buffer.from(d.payloadHex, 'hex');
      expect(encodeData(d.id, payload).toString('hex'), d.name).toBe(d.frameHex);
      const back = decodeData(Buffer.from(d.frameHex, 'hex'));
      expect(back.id).toBe(d.id);
      expect(back.payload.toString('hex')).toBe(d.payloadHex);
    }
  });

  it('깨진 프레임은 ProtocolError', () => {
    for (const t of fixtures.malformedText) expect(() => decodeControl(t), t).toThrow(ProtocolError);
    for (const h of fixtures.malformedBinaryHex) expect(() => decodeData(Buffer.from(h, 'hex')), h).toThrow(ProtocolError);
  });

  it('홉 단위 헤더와 Connection 에 적힌 헤더를 뺀다', () => {
    const out = stripHopByHop({ connection: 'keep-alive, X-Hop', 'keep-alive': 'timeout=5', 'x-hop': '1', te: 'trailers', 'transfer-encoding': 'chunked', upgrade: 'h2c', 'proxy-authorization': 'Basic x', 'x-keep': 'y', 'Set-Cookie': ['a', 'b'] });
    expect(out).toEqual({ 'x-keep': 'y', 'set-cookie': ['a', 'b'] });
  });
});

// ── 허브 통합: 실제 http 서버 + 가짜 client(ws) + 브라우저 쪽 http/ws ──

const TOKENS: Record<string, string> = { 'tok-a': 'dev-a', 'tok-b': 'dev-b' };

type Ctx = { hub: TunnelHub; server: Server; port: number };
const open: Array<{ close(): void }> = [];

afterEach(async () => {
  for (const o of open.splice(0)) o.close();
});

async function startHub(opts: HubOptions = {}): Promise<Ctx> {
  const hub = new TunnelHub({ authenticate: async (t) => (TOKENS[t] ? { deviceId: TOKENS[t] } : null), ...opts });
  const server = createServer((req, res) => {
    const m = /\/lab\/([^/]+)\//.exec(req.url ?? '');
    if (!m) return void res.writeHead(404).end();
    hub.request(m[1], req, res);
  });
  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === TUNNEL_PATH) return void hub.handleUpgrade(req, socket, head);
    const m = /\/lab\/([^/]+)\//.exec(req.url ?? '');
    if (m) return hub.openWs(m[1], req, socket, head);
    socket.destroy();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  open.push({
    close: () => {
      hub.close();
      server.closeAllConnections();
      server.close();
    },
  });
  return { hub, server, port: (server.address() as AddressInfo).port };
}

type Stream = { id: number; frame: ControlFrame; body: Buffer[]; ended: boolean; nextText: boolean; window: number };

// 프로토콜을 지키는 가짜 client. 받은 제어 프레임을 모아 두고, 스트림별 바디·창을 관리한다.
class FakeClient extends EventEmitter {
  readonly streams = new Map<number, Stream>();
  readonly controls: ControlFrame[] = [];
  /** 업로드를 받을 때 credit 을 돌려줄지(false 면 창 위반을 재현할 수 있다) */
  autoCredit = true;
  constructor(readonly ws: WebSocket) {
    super();
    ws.on('message', (data: Buffer, isBinary) => {
      if (isBinary) {
        const { id, payload } = decodeData(data);
        const s = this.streams.get(id);
        if (!s) return;
        s.body.push(Buffer.from(payload));
        const text = s.nextText;
        s.nextText = false;
        if (this.autoCredit) this.control({ t: 'credit', id, bytes: payload.byteLength });
        this.emit('data', s, payload, text);
        return;
      }
      const f = decodeControl(data.toString());
      this.controls.push(f);
      if (f.t === 'req' || f.t === 'ws-open') this.streams.set(f.id, { id: f.id, frame: f, body: [], ended: false, nextText: false, window: STREAM_WINDOW });
      const s = 'id' in f ? this.streams.get(f.id as number) : undefined;
      if (s && f.t === 'end') s.ended = true;
      if (s && f.t === 'ws-msg') s.nextText = !f.binary;
      if (s && f.t === 'credit') s.window += f.bytes;
      this.emit('control', f, s);
      if (f.t !== 'credit') this.emit(f.t, f, s);
    });
  }
  control(f: ControlFrame): void {
    this.ws.send(encodeControl(f));
  }
  data(id: number, payload: Uint8Array): void {
    this.ws.send(encodeData(id, payload));
  }
  // 창을 지키며 바디를 보낸다
  async sendBody(id: number, body: Buffer): Promise<void> {
    const s = this.streams.get(id)!;
    for (let off = 0; off < body.length; off += CHUNK_BYTES) {
      while (s.window <= 0) await once(this, 'control');
      const chunk = body.subarray(off, off + CHUNK_BYTES);
      s.window -= chunk.length;
      this.data(id, chunk);
    }
  }
  async respond(id: number, status: number, headers: Record<string, string | string[]>, body?: Buffer): Promise<void> {
    this.control({ t: 'res', id, status, headers });
    if (body) await this.sendBody(id, body);
    this.control({ t: 'end', id });
  }
  next<T extends ControlFrame['t']>(t: T): Promise<[Extract<ControlFrame, { t: T }>, Stream | undefined]> {
    return once(this, t) as Promise<[Extract<ControlFrame, { t: T }>, Stream | undefined]>;
  }
}

async function connectClient(port: number, token: string, opts: { wsOpts?: WebSocket.ClientOptions } = {}): Promise<FakeClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/tunnel`, { headers: { authorization: `Bearer ${token}` }, perMessageDeflate: false, ...opts.wsOpts });
  const c = new FakeClient(ws);
  const cfg = c.next('cfg');
  await once(ws, 'open');
  await cfg;
  open.push({ close: () => ws.terminate() });
  return c;
}

// 연결이 거부될 때 HTTP 상태
function rejectStatus(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('open', () => reject(new Error('opened')));
    ws.on('error', () => {});
  });
}

type Resp = { status: number; headers: IncomingMessage['headers']; body: Buffer };
function browserGet(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: Buffer } = {}): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('TunnelHub — 연결 인증', () => {
  it('토큰 없음·틀린 토큰은 401, 브라우저(Origin) 연결은 403, 기본 허브는 모두 거부', async () => {
    const { port } = await startHub();
    expect(await rejectStatus(port, '/tunnel')).toBe(401);
    expect(await rejectStatus(port, '/tunnel?token=nope')).toBe(401);
    // 맞는 토큰이라도 URL 로는 받지 않는다(접속 로그에 남음) — Bearer 만
    expect(await rejectStatus(port, '/tunnel?token=tok-a')).toBe(401);
    expect(await rejectStatus(port, '/tunnel?token=tok-a', { authorization: 'Bearer nope' })).toBe(401);
    expect(await rejectStatus(port, '/tunnel', { authorization: 'Bearer nope' })).toBe(401);
    expect(await rejectStatus(port, '/tunnel', { authorization: 'Bearer tok-a', origin: 'http://evil.example' })).toBe(403);
    const plain = await startHub({ authenticate: undefined });
    expect(await rejectStatus(plain.port, '/tunnel', { authorization: 'Bearer tok-a' })).toBe(401);
  });

  it('Bearer 토큰으로 붙고, 연결 직후 cfg 를 보낸다', async () => {
    const { hub, port } = await startHub({ config: (d) => ({ labOrigin: 'https://lab.example', ide: d.deviceId === 'dev-a' ? 'jupyter' : null }) });
    const a = await connectClient(port, 'tok-a');
    expect(a.controls[0]).toEqual({ t: 'cfg', labOrigin: 'https://lab.example', ide: 'jupyter', protocol: PROTOCOL_VERSION });
    const b = await connectClient(port, 'tok-b');
    expect(b.controls[0]).toEqual({ t: 'cfg', labOrigin: 'https://lab.example', ide: null, protocol: PROTOCOL_VERSION });
    expect(hub.isOnline('dev-a') && hub.isOnline('dev-b')).toBe(true);
    expect(hub.isOnline('dev-c')).toBe(false);
  });

  it('같은 device 의 새 연결은 이전 연결을 4000 으로 끊는다', async () => {
    const { hub, port } = await startHub();
    const first = await connectClient(port, 'tok-a');
    const closed = once(first.ws, 'close');
    await connectClient(port, 'tok-a');
    const [code] = await closed;
    expect(code).toBe(4000);
    expect(hub.isOnline('dev-a')).toBe(true);
  });

  it('ping 에 답하지 않는 client 는 끊는다', async () => {
    const { hub, port } = await startHub({ pingIntervalMs: 30 });
    const c = await connectClient(port, 'tok-a', { wsOpts: { autoPong: false } });
    await once(c.ws, 'close');
    await tick();
    expect(hub.isOnline('dev-a')).toBe(false);
  });

  it('seat 제공자가 있으면 cfg 다음에 지금 착석을 보낸다(재연결해도 누가 앉았는지 안다)', async () => {
    const seat = { userId: 'u1', courseId: 'c1', userSlug: 'u-1', courseSlug: 'c-1' };
    const { port } = await startHub({ seat: (d) => (d.deviceId === 'dev-a' ? seat : null) });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/tunnel`, { headers: { authorization: 'Bearer tok-a' }, perMessageDeflate: false });
    open.push({ close: () => ws.terminate() });
    const c = new FakeClient(ws);
    await c.next('seat');
    expect(c.controls.map((f) => f.t)).toEqual(['cfg', 'seat']);
    expect(c.controls[1]).toEqual({ t: 'seat', seat });
    const b = await connectClient(port, 'tok-b');
    const [f] = await (b.controls[1] ? Promise.resolve([b.controls[1]]) : b.next('seat'));
    expect(f).toEqual({ t: 'seat', seat: null });
  });

  it('course 제공자: 앉은 자리에만 seat 다음에, refreshCourse 는 그 과정 자리만, 인코딩이 제어 프레임 상한을 넘으면 env: null 로 보낸다', async () => {
    const env: Record<string, string> = { A: '1' };
    const seatA = { userId: 'u1', courseId: 'c1', userSlug: 'u-1', courseSlug: 'c-1' };
    const { hub, port } = await startHub({
      seat: (d) => (d.deviceId === 'dev-a' ? seatA : null),
      course: (s) => ({ t: 'course', env: { ...env, WHO: s.userId }, materials: null, practice: { preset: 'base', packages: ['ipykernel==7.4.0'] } }),
    });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/tunnel`, { headers: { authorization: 'Bearer tok-a' }, perMessageDeflate: false });
    open.push({ close: () => ws.terminate() });
    const a = new FakeClient(ws);
    await a.next('course');
    expect(a.controls.map((f) => f.t)).toEqual(['cfg', 'seat', 'course']);
    const b = await connectClient(port, 'tok-b');
    await tick(20);
    expect(b.controls.map((f) => f.t)).toEqual(['cfg', 'seat']);
    expect(hub.refreshCourse('c2')).toBe(0);
    env.A = '2';
    const next = a.next('course');
    expect(hub.refreshCourse('c1')).toBe(1);
    expect((await next)[0].env).toEqual({ A: '2', WHO: 'u1' });
    // 64KB 원문이라도 JSON 이스케이프(\n → 2바이트, 제어 문자 → 6바이트)로 128KB 를 넘을 수 있다
    env.A = '\u0001'.repeat(30_000);
    const big = a.next('course');
    expect(hub.refreshCourse('c1')).toBe(1);
    const [f] = await big;
    expect(f).toEqual({ t: 'course', env: null, materials: null, practice: { preset: 'base', packages: ['ipykernel==7.4.0'] } });
    expect(hub.isOnline('dev-a')).toBe(true);
  });

  it('disconnect 는 그 자리 연결을 4001(revoked) 로 끊는다', async () => {
    const { hub, port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    const closed = once(c.ws, 'close');
    expect(hub.disconnect('dev-a')).toBe(true);
    const [code] = await closed;
    expect(code).toBe(CLOSE.revoked);
    await tick();
    expect(hub.isOnline('dev-a')).toBe(false);
    expect(hub.disconnect('dev-a')).toBe(false);
  });

  it('sendSeat 는 seat 프레임을, stats 프레임은 onStats 로', async () => {
    const { hub, port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    const seatP = c.next('seat');
    expect(hub.sendSeat('dev-a', { userId: 'u1', courseId: 'c1', userSlug: 'kim', courseSlug: 'ai' })).toBe(true);
    expect((await seatP)[0]).toEqual({ t: 'seat', seat: { userId: 'u1', courseId: 'c1', userSlug: 'kim', courseSlug: 'ai' } });
    expect(hub.sendSeat('dev-x', null)).toBe(false);
    const got = new Promise<[string, Record<string, unknown>]>((r) => hub.onStats((d, s) => r([d, s])));
    c.control({ t: 'stats', cpu: 3, ide: 'running' });
    expect(await got).toEqual(['dev-a', { cpu: 3, ide: 'running' }]);
  });
});

describe('TunnelHub — HTTP', () => {
  it('요청을 client 로 넘기고 200·바디를 브라우저에 돌려준다(홉 단위 헤더는 양방향 제거)', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.on('end', (f: ControlFrame, s: Stream) => {
      if (s.frame.t !== 'req') return;
      void c.respond(s.id, 200, { 'content-type': 'text/plain', connection: 'x-secret', 'x-secret': 'hop', 'keep-alive': 'timeout=1', etag: '"v1"' }, Buffer.from('hello ' + s.frame.path));
    });
    const r = await browserGet(port, '/lab/dev-a/files/a.txt?x=1', { headers: { connection: 'x-drop', 'x-drop': '1', 'proxy-authorization': 'Basic zz', 'x-keep': 'k' } });
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe('hello /lab/dev-a/files/a.txt?x=1');
    expect(r.headers.etag).toBe('"v1"');
    expect(r.headers['x-secret']).toBeUndefined();
    const req = c.controls.find((f) => f.t === 'req')!;
    expect(req).toMatchObject({ method: 'GET', path: '/lab/dev-a/files/a.txt?x=1' });
    const h = (req as Extract<ControlFrame, { t: 'req' }>).headers;
    expect(h['x-keep']).toBe('k');
    expect(h['x-drop']).toBeUndefined();
    expect(h['proxy-authorization']).toBeUndefined();
    expect(h.connection).toBeUndefined();
  });

  it('10MB 응답·10MB 업로드를 창(credit)을 지키며 그대로 흘린다', async () => {
    const { hub, port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    const down = randomBytes(10 * 1024 * 1024);
    const up = randomBytes(10 * 1024 * 1024);
    c.on('end', (_f: ControlFrame, s: Stream) => {
      if (s.frame.t !== 'req') return;
      const got = Buffer.concat(s.body);
      void c.respond(s.id, 200, { 'x-up-sha': sha(got), 'content-length': String(down.length) }, down);
    });
    const r = await browserGet(port, '/lab/dev-a/big', { method: 'POST', body: up });
    expect(r.status).toBe(200);
    expect(r.headers['x-up-sha']).toBe(sha(up));
    expect(r.body.length).toBe(down.length);
    expect(sha(r.body)).toBe(sha(down));
    expect(hub.counters.protocolErrors).toBe(0);
  });

  it('연결 혼잡(bufferedAmount) 문턱이 아주 낮아도 업로드가 멈추지 않고 끝난다', async () => {
    const { port } = await startHub({ highWaterMark: 1, lowWaterMark: 1 });
    const c = await connectClient(port, 'tok-a');
    const up = randomBytes(2 * 1024 * 1024);
    c.on('end', (_f: ControlFrame, s: Stream) => {
      if (s.frame.t === 'req') void c.respond(s.id, 200, { 'x-up-sha': sha(Buffer.concat(s.body)) });
    });
    const r = await browserGet(port, '/lab/dev-a/up', { method: 'PUT', body: up });
    expect(r.headers['x-up-sha']).toBe(sha(up));
  });

  it('client 가 끊기면 진행 중 요청은 502, 자리 없음도 502', async () => {
    const { hub, port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.on('req', () => c.ws.terminate());
    expect((await browserGet(port, '/lab/dev-a/x')).status).toBe(502);
    await tick();
    expect(hub.isOnline('dev-a')).toBe(false);
    expect((await browserGet(port, '/lab/dev-a/x')).status).toBe(502);
  });

  it('머리를 보낸 뒤 client 가 끊기면 브라우저 응답을 끊는다', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.on('end', (_f: ControlFrame, s: Stream) => {
      c.control({ t: 'res', id: s.id, status: 200, headers: { 'content-length': '100' } });
      c.data(s.id, Buffer.from('partial'));
      setTimeout(() => c.ws.terminate(), 20);
    });
    await expect(browserGet(port, '/lab/dev-a/x')).rejects.toThrow();
  });

  it('client err 프레임은 502, 유휴 시간 초과도 502(client 에 err timeout)', async () => {
    const { port } = await startHub({ requestIdleMs: 80 });
    const c = await connectClient(port, 'tok-a');
    c.once('end', (_f: ControlFrame, s: Stream) => c.control({ t: 'err', id: s.id, msg: 'refused' }));
    expect((await browserGet(port, '/lab/dev-a/x')).status).toBe(502);
    const errP = c.next('err');
    expect((await browserGet(port, '/lab/dev-a/slow')).status).toBe(502);
    expect((await errP)[0].msg).toBe('timeout');
  });

  it('브라우저가 중간에 끊으면 client 에 err aborted', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    const reqP = c.next('end');
    const req = httpRequest({ host: '127.0.0.1', port, path: '/lab/dev-a/x', agent: false });
    req.on('error', () => {});
    req.end();
    await reqP;
    const errP = c.next('err');
    req.destroy();
    expect((await errP)[0].msg).toBe('aborted');
  });

  it('동시 스트림 한도를 넘으면 503', async () => {
    const { port } = await startHub({ maxStreams: 2 });
    const c = await connectClient(port, 'tok-a');
    const pending = [browserGet(port, '/lab/dev-a/1'), browserGet(port, '/lab/dev-a/2')];
    while (c.streams.size < 2) await once(c, 'req');
    expect((await browserGet(port, '/lab/dev-a/3')).status).toBe(503);
    for (const s of c.streams.values()) await c.respond(s.id, 204, {});
    expect((await Promise.all(pending)).map((r) => r.status)).toEqual([204, 204]);
  });
});

describe('TunnelHub — 위조·형식 위반', () => {
  it('다른 자리 연결에서 같은 id 로 응답을 주입해도 무시되고 센다', async () => {
    const { hub, port } = await startHub();
    const a = await connectClient(port, 'tok-a');
    const b = await connectClient(port, 'tok-b');
    const reqP = a.next('end');
    const resP = browserGet(port, '/lab/dev-a/secret');
    const [, s] = await reqP;
    // b 는 a 의 스트림 id 를 안다고 가정하고 응답을 주입한다 — b 의 연결엔 그런 스트림이 없다
    b.control({ t: 'res', id: s!.id, status: 200, headers: {} });
    b.data(s!.id, Buffer.from('injected'));
    b.control({ t: 'end', id: s!.id });
    // 열린 적 없는 id 도 무시
    a.control({ t: 'res', id: 999, status: 200, headers: {} });
    await tick(50);
    await a.respond(s!.id, 200, {}, Buffer.from('real'));
    const r = await resP;
    expect(r.body.toString()).toBe('real');
    expect(hub.counters.ignoredFrames).toBe(4);
    expect(hub.isOnline('dev-b')).toBe(true);
  });

  it.each([
    ['깨진 JSON', (c: FakeClient) => c.ws.send('{oops')],
    ['모르는 t', (c: FakeClient) => c.ws.send('{"t":"bogus"}')],
    ['server 전용 프레임(req)', (c: FakeClient) => c.control({ t: 'req', id: 1, method: 'GET', path: '/', headers: {} })],
    ['server 전용 프레임(seat)', (c: FakeClient) => c.control({ t: 'seat', seat: null })],
    ['server 전용 프레임(course)', (c: FakeClient) => c.control({ t: 'course', env: {}, materials: null, practice: null })],
    ['짧은 바이너리', (c: FakeClient) => c.ws.send(Buffer.from([0, 0]))],
    ['헤더 값에 CRLF', (c: FakeClient) => c.ws.send('{"t":"res","id":1,"status":200,"headers":{"x":"a\\r\\nSet-Cookie: s=1"}}')],
  ])('%s → 1002 로 끊는다', async (_name, act) => {
    const { hub, port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    const closed = once(c.ws, 'close');
    act(c);
    expect((await closed)[0]).toBe(1002);
    expect(hub.counters.protocolErrors).toBe(1);
  });

  it('client 가 credit 을 주지 않으면 업로드를 창만큼만 보내고 멈췄다가, credit 을 받으면 이어 간다', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.autoCredit = false;
    const up = randomBytes(2 * 1024 * 1024);
    c.on('end', (_f: ControlFrame, s: Stream) => {
      if (s.frame.t === 'req') void c.respond(s.id, 200, { 'x-up-sha': sha(Buffer.concat(s.body)) });
    });
    const rP = browserGet(port, '/lab/dev-a/up', { method: 'POST', body: up });
    await tick(200);
    const s = [...c.streams.values()][0];
    const got = s.body.reduce((n, b) => n + b.length, 0);
    expect(got).toBeGreaterThanOrEqual(STREAM_WINDOW);
    expect(got).toBeLessThanOrEqual(STREAM_WINDOW + CHUNK_BYTES);
    c.autoCredit = true;
    c.control({ t: 'credit', id: s.id, bytes: got });
    expect((await rP).headers['x-up-sha']).toBe(sha(up));
  });

  it('브라우저가 읽지 않는데 credit 없이 계속 보내면 1002, res 전에 바디를 보내도 1002(진행 중 요청 502)', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.once('end', (_f: ControlFrame, s: Stream) => {
      c.control({ t: 'res', id: s.id, status: 200, headers: {} });
      const chunk = Buffer.alloc(CHUNK_BYTES);
      for (let i = 0; i < 256; i++) c.data(s.id, chunk); // 16MB, 창 무시
    });
    const closed = once(c.ws, 'close');
    // 응답을 읽지 않는 브라우저
    const req = httpRequest({ host: '127.0.0.1', port, path: '/lab/dev-a/x', agent: false }, (res) => res.pause());
    req.on('error', () => {});
    req.end();
    expect((await closed)[0]).toBe(1002);
    req.destroy();

    const c2 = await connectClient(port, 'tok-a');
    c2.once('end', (_f: ControlFrame, s: Stream) => c2.data(s.id, Buffer.from('early')));
    const closed2 = once(c2.ws, 'close');
    expect((await browserGet(port, '/lab/dev-a/y')).status).toBe(502);
    expect((await closed2)[0]).toBe(1002);
  });

  it('1MB 를 넘는 프레임은 받지 않는다(1009)', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    const closed = once(c.ws, 'close');
    c.ws.send(Buffer.alloc(MAX_FRAME_BYTES + 1));
    expect((await closed)[0]).toBe(1009);
  });
});

describe('TunnelHub — WebSocket', () => {
  async function echoClient(port: number) {
    const c = await connectClient(port, 'tok-a');
    c.on('ws-open', (f: Extract<ControlFrame, { t: 'ws-open' }>) => {
      c.control({ t: 'res', id: f.id, status: 101, headers: { 'sec-websocket-protocol': 'v1.kernel' } });
    });
    c.on('data', (s: Stream, payload: Buffer, text: boolean) => {
      if (s.frame.t !== 'ws-open') return;
      if (text) c.control({ t: 'ws-msg', id: s.id, binary: false });
      c.data(s.id, Buffer.concat([Buffer.from('echo:'), payload]));
    });
    c.on('ws-close', (f: Extract<ControlFrame, { t: 'ws-close' }>) => c.emit('closed', f.code));
    return c;
  }

  it('텍스트·바이너리 왕복, 하위 프로토콜 협상, 핸드셰이크 헤더는 넘기지 않는다', async () => {
    const { port } = await startHub();
    const c = await echoClient(port);
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/api/kernels/k/channels`, ['v1.kernel', 'v0'], { perMessageDeflate: false });
    open.push({ close: () => bw.terminate() });
    await once(bw, 'open');
    expect(bw.protocol).toBe('v1.kernel');
    const wsOpen = c.controls.find((f) => f.t === 'ws-open') as Extract<ControlFrame, { t: 'ws-open' }>;
    expect(wsOpen.path).toBe('/lab/dev-a/api/kernels/k/channels');
    expect(wsOpen.headers['sec-websocket-protocol']).toBe('v1.kernel,v0');
    expect(wsOpen.headers['sec-websocket-key']).toBeUndefined();
    expect(wsOpen.headers.upgrade).toBeUndefined();

    const msgs: Array<[string, boolean]> = [];
    const raw: Buffer[] = [];
    bw.on('message', (d: Buffer, isBinary) => {
      raw.push(d);
      msgs.push([d.toString(), isBinary]);
    });
    bw.send('{"msg":"안녕"}');
    bw.send(Buffer.from([1, 2, 3]));
    while (msgs.length < 2) await once(bw, 'message');
    expect(msgs[0]).toEqual(['echo:{"msg":"안녕"}', false]);
    expect(msgs[1]).toEqual(['echo:\x01\x02\x03', true]);

    // 청크 크기보다 큰 메시지도 메시지 하나로(텍스트·바이너리)
    const bigText = 'x'.repeat(CHUNK_BYTES * 3 + 7);
    const bigBin = randomBytes(CHUNK_BYTES * 5);
    bw.send(bigText);
    bw.send(bigBin);
    while (msgs.length < 4) await once(bw, 'message');
    expect(msgs[2]).toEqual(['echo:' + bigText, false]);
    expect(msgs[3][1]).toBe(true);
    expect(sha(raw[3])).toBe(sha(Buffer.concat([Buffer.from('echo:'), bigBin])));

    const closedP = once(c, 'closed');
    bw.close(1000);
    expect((await closedP)[0]).toBe(1000);
  });

  it('프레임(1MB)보다 큰 메시지는 조각으로 오가고 양 끝에서는 메시지 하나(텍스트는 글자 경계)', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.on('ws-open', (f: Extract<ControlFrame, { t: 'ws-open' }>) => c.control({ t: 'res', id: f.id, status: 101, headers: {} }));
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`, { perMessageDeflate: false });
    open.push({ close: () => bw.terminate() });
    await once(bw, 'open');
    const id = (c.controls.find((f) => f.t === 'ws-open') as Extract<ControlFrame, { t: 'ws-open' }>).id;
    const big = 'a' + '가나다'.repeat(300_000); // 2.7MB, 조각 경계가 글자 가운데에 걸린다
    // 브라우저 → client
    const parts: Buffer[] = [];
    c.on('data', (_s: Stream, p: Buffer) => {
      parts.push(p);
    });
    bw.send(big);
    while (parts.reduce((n, p) => n + p.byteLength, 0) < Buffer.byteLength(big)) await tick();
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.toString('utf8')).not.toContain('\ufffd');
    expect(Buffer.concat(parts).toString()).toBe(big);
    const heads = c.controls.filter((f) => f.t === 'ws-msg');
    expect(heads.at(-1)).toEqual({ t: 'ws-msg', id, binary: false });
    expect(heads.slice(0, -1).every((f) => (f as { more?: true }).more === true)).toBe(true);
    // client → 브라우저(창만큼씩)
    const got = once(bw, 'message');
    const out = wsParts(Buffer.from(big), true);
    for (const [i, p] of out.entries()) {
      while (c.streams.get(id)!.window <= 0) await tick();
      c.control({ t: 'ws-msg', id, binary: false, ...(i < out.length - 1 ? { more: true as const } : {}) });
      c.data(id, p);
    }
    const [d, isBinary] = await got;
    expect(isBinary).toBe(false);
    expect((d as Buffer).toString()).toBe(big);
  });

  it('브라우저가 제시하지 않은 하위 프로토콜은 고르지 않는다', async () => {
    const { port } = await startHub();
    await echoClient(port); // 'v1.kernel' 을 고른다
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`, ['other']);
    open.push({ close: () => bw.terminate() });
    const err = await new Promise<Error>((r) => bw.on('error', r));
    expect(err.message).toMatch(/subprotocol/i);
  });

  it('client 가 거절하면 그 상태로, client 가 끊기면 열린 WS 는 1011', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.once('ws-open', (f: Extract<ControlFrame, { t: 'ws-open' }>) => c.control({ t: 'res', id: f.id, status: 403, headers: {} }));
    expect(await rejectStatus(port, '/lab/dev-a/ws')).toBe(403);

    c.once('ws-open', (f: Extract<ControlFrame, { t: 'ws-open' }>) => c.control({ t: 'res', id: f.id, status: 101, headers: {} }));
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`);
    open.push({ close: () => bw.terminate() });
    await once(bw, 'open');
    const closed = once(bw, 'close');
    c.ws.terminate();
    expect((await closed)[0]).toBe(1011);
  });

  it('client 의 ws-close 는 브라우저로, 자리 없는 WS 는 502', async () => {
    const { port } = await startHub();
    const c = await echoClient(port);
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`);
    open.push({ close: () => bw.terminate() });
    await once(bw, 'open');
    const id = (c.controls.find((f) => f.t === 'ws-open') as Extract<ControlFrame, { t: 'ws-open' }>).id;
    const closed = once(bw, 'close');
    c.control({ t: 'ws-close', id, code: 4001 });
    expect((await closed)[0]).toBe(4001);
    expect(await rejectStatus(port, '/lab/dev-z/ws')).toBe(502);
  });
});

describe('TunnelHub — 헤더 거르기·한도·교체', () => {
  type ReqFrame = Extract<ControlFrame, { t: 'req' | 'ws-open' }>;
  const accept = (c: FakeClient) => c.on('ws-open', (f: ReqFrame) => c.control({ t: 'res', id: f.id, status: 101, headers: {} }));

  it('서버 소유 쿠키·인증·전달 헤더는 client 로 안 가고, 서버 쿠키 Set-Cookie 는 브라우저로 안 오며 Domain 은 지운다', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.on('end', (_f: ControlFrame, s: Stream) => {
      if (s.frame.t !== 'req') return;
      void c.respond(s.id, 200, {
        'set-cookie': [
          'better-auth.session_token=evil; Path=/',
          '__Secure-better-auth.session_token=e2; Secure',
          'axlab_lab_dev-a=forged; Path=/lab/dev-a/',
          '__Host-x=1; Path=/; Secure',
          '_xsrf=y; Path=/; Domain=127.0.0.1; HttpOnly',
          'username-a=u; domain=.example.com',
        ],
      });
    });
    const r = await browserGet(port, '/lab/dev-a/x', {
      headers: {
        cookie: 'better-auth.session_token=SECRET; _xsrf=x; __Host-h=1; __Secure-better-auth.session_data=S2; axlab_lab_dev-a=T; username-localhost-8888=u',
        authorization: 'Bearer lms',
        'x-axlab-peer': '1.2.3.4',
        'x-forwarded-for': '9.9.9.9',
        'x-forwarded-proto': 'https',
        forwarded: 'for=1.1.1.1',
        'x-real-ip': '1.1.1.1',
        'cf-connecting-ip': '1.1.1.1',
        'proxy-authorization': 'Basic x',
        'x-keep': 'k',
      },
    });
    const h = (c.controls.find((f) => f.t === 'req') as ReqFrame).headers;
    expect(h.cookie).toBe('_xsrf=x; username-localhost-8888=u');
    for (const k of ['authorization', 'x-axlab-peer', 'x-forwarded-for', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'proxy-authorization']) expect(h[k], k).toBeUndefined();
    expect(h['x-keep']).toBe('k');
    expect(r.headers['set-cookie']).toEqual(['_xsrf=y; HttpOnly; Path=/lab/dev-a/', 'username-a=u; Path=/lab/dev-a/']);

    // WS 업그레이드도 같은 거르기 — 서버 쿠키뿐이면 Cookie 헤더 자체가 없다
    const opened = c.next('ws-open');
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`, { headers: { cookie: 'better-auth.session_token=SECRET', authorization: 'Bearer lms' } });
    bw.on('error', () => {});
    open.push({ close: () => bw.terminate() });
    const wsh = (await opened)[0].headers;
    expect(wsh.cookie).toBeUndefined();
    expect(wsh.authorization).toBeUndefined();
  });

  it('HTTP 바디 프레임이 CHUNK_BYTES 보다 크면 1002', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.once('end', (_f: ControlFrame, s: Stream) => {
      c.control({ t: 'res', id: s.id, status: 200, headers: {} });
      c.data(s.id, Buffer.alloc(CHUNK_BYTES + 1));
    });
    const closed = once(c.ws, 'close');
    await browserGet(port, '/lab/dev-a/x').catch(() => null);
    expect((await closed)[0]).toBe(CLOSE.protocolError);
  });

  it('연결 전체 in-flight 한도를 넘으면 1002', async () => {
    const { port } = await startHub({ maxConnInflight: 100_000 });
    const c = await connectClient(port, 'tok-a');
    const pending = [browserGet(port, '/lab/dev-a/1').catch(() => null), browserGet(port, '/lab/dev-a/2').catch(() => null)];
    while (c.streams.size < 2) await once(c, 'req');
    const closed = once(c.ws, 'close');
    // 스트림마다 60000 바이트 — credit 묶음(창/4) 미만이라 돌려받지 못한 채 합계 120000 > 100000
    for (const s of c.streams.values()) {
      c.control({ t: 'res', id: s.id, status: 200, headers: {} });
      c.data(s.id, Buffer.alloc(60_000));
    }
    expect((await closed)[0]).toBe(CLOSE.protocolError);
    await Promise.all(pending);
  });

  it('동시 WS 스트림 한도를 넘으면 503', async () => {
    const { port } = await startHub({ maxWsStreams: 1 });
    const c = await connectClient(port, 'tok-a');
    const first = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws1`);
    first.on('error', () => {});
    open.push({ close: () => first.terminate() });
    await c.next('ws-open');
    expect(await rejectStatus(port, '/lab/dev-a/ws2')).toBe(503);
  });

  it('브라우저가 작은 WS 메시지를 몰아 보내도 창만큼만 보내고 대기열에 두었다가 credit 에 순서대로 보낸다', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    accept(c);
    c.autoCredit = false;
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`, { perMessageDeflate: false });
    open.push({ close: () => bw.terminate() });
    await once(bw, 'open');
    const N = 2000;
    for (let i = 0; i < N; i++) {
      const m = Buffer.alloc(1024, i % 251);
      m.writeUInt32BE(i, 0);
      bw.send(m);
    }
    await tick(200);
    const s = [...c.streams.values()][0];
    const total = () => s.body.reduce((n, b) => n + b.length, 0);
    const got = total();
    expect(got).toBeGreaterThanOrEqual(STREAM_WINDOW);
    expect(got).toBeLessThan(STREAM_WINDOW + 1024);
    c.autoCredit = true;
    c.control({ t: 'credit', id: s.id, bytes: got });
    while (total() < N * 1024) await once(c, 'data');
    expect(s.body.map((b) => b.readUInt32BE(0))).toEqual([...Array(N).keys()]);
  });

  it('보낼 수 없는 경로(절대 형식·8192 초과)는 프레임 없이 400/414', async () => {
    const { port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    expect((await browserGet(port, '/lab/dev-a/' + 'a'.repeat(9000))).status).toBe(414);
    expect((await browserGet(port, 'http://evil.example/lab/dev-a/x')).status).toBe(400);
    expect(await rejectStatus(port, '/lab/dev-a/' + 'a'.repeat(9000))).toBe(414);
    await tick();
    expect(c.controls.filter((f) => f.t === 'req' || f.t === 'ws-open')).toEqual([]);
  });

  it('1xx 응답은 그 스트림만 502(터널은 유지)', async () => {
    const { hub, port } = await startHub();
    const c = await connectClient(port, 'tok-a');
    c.once('end', (_f: ControlFrame, s: Stream) => c.control({ t: 'res', id: s.id, status: 102, headers: {} }));
    const errP = c.next('err');
    expect((await browserGet(port, '/lab/dev-a/x')).status).toBe(502);
    expect((await errP)[0].msg).toBe('bad response');
    expect(hub.isOnline('dev-a')).toBe(true);
    expect(hub.counters.protocolErrors).toBe(0);
  });

  it('교체 경합: 이전 연결의 HTTP 는 502·WS 는 1011, 늦게 닫혀도 새 연결 등록은 그대로', async () => {
    const { hub, port } = await startHub();
    const old = await connectClient(port, 'tok-a');
    accept(old);
    const bw = new WebSocket(`ws://127.0.0.1:${port}/lab/dev-a/ws`);
    open.push({ close: () => bw.terminate() });
    await once(bw, 'open');
    const reqP = old.next('end');
    const resP = browserGet(port, '/lab/dev-a/slow');
    await reqP;
    const bwClosed = once(bw, 'close');
    const oldClosed = once(old.ws, 'close');
    const fresh = await connectClient(port, 'tok-a');
    expect((await resP).status).toBe(502);
    expect((await bwClosed)[0]).toBe(CLOSE.browserTunnelLost);
    await oldClosed;
    await tick(50);
    expect(hub.isOnline('dev-a')).toBe(true);
    fresh.on('end', (_f: ControlFrame, s: Stream) => {
      if (s.frame.t === 'req') void fresh.respond(s.id, 200, {}, Buffer.from('new'));
    });
    expect((await browserGet(port, '/lab/dev-a/again')).body.toString()).toBe('new');
  });
});

describe('TunnelHub — 제어 프레임 한도(최종 리뷰 I3)', () => {
  const SEAT = { userId: 'u1', courseId: 'c1', userSlug: 'u-0000000000000000', courseSlug: 'c-0000000000000000' };
  const padded = (f: Record<string, unknown>, bytes: number) => {
    const base = JSON.stringify({ ...f, pad: '' });
    return JSON.stringify({ ...f, pad: 'x'.repeat(bytes - base.length) });
  };

  it(`텍스트 프레임은 ${MAX_CONTROL_BYTES} 바이트까지 — 넘으면 해석하지 않고 1009`, async () => {
    const { hub, port } = await startHub({ seat: () => SEAT });
    const c = await connectClient(port, 'tok-a');
    c.ws.send(padded({ t: 'ping' }, MAX_CONTROL_BYTES));
    await tick();
    expect(hub.isOnline('dev-a')).toBe(true);
    const closed = once(c.ws, 'close');
    c.ws.send(padded({ t: 'ping' }, MAX_CONTROL_BYTES + 1));
    expect((await closed)[0]).toBe(CLOSE.frameTooBig);
  });

  it(`stats 는 ${MAX_STATS_BYTES} 바이트까지 — 넘으면 1009`, async () => {
    const { port } = await startHub({ seat: () => SEAT });
    const c = await connectClient(port, 'tok-a');
    const closed = once(c.ws, 'close');
    c.ws.send(padded({ t: 'stats', cpu: 1 }, MAX_STATS_BYTES + 1));
    expect((await closed)[0]).toBe(CLOSE.frameTooBig);
  });

  it('앉지 않은 자리: stats 는 버리고, 스트림이 없으면 작은 프레임만(넘으면 1009)', async () => {
    const { hub, port } = await startHub({ seat: () => null });
    const c = await connectClient(port, 'tok-a');
    const got: unknown[] = [];
    hub.onStats((_d, s) => got.push(s));
    c.control({ t: 'stats', cpu: 3 });
    await tick();
    expect(got).toEqual([]);
    expect(hub.counters.ignoredFrames).toBe(1);
    const closed = once(c.ws, 'close');
    c.ws.send(padded({ t: 'ping' }, MAX_STATS_BYTES + 1));
    expect((await closed)[0]).toBe(CLOSE.frameTooBig);
  });

  it('앉으면 stats 를 받는다(착석 끝나면 다시 버림)', async () => {
    const { hub, port } = await startHub({ seat: () => null, statsMinIntervalMs: 0 });
    const c = await connectClient(port, 'tok-a');
    const got: unknown[] = [];
    hub.onStats((_d, s) => got.push(s));
    hub.sendSeat('dev-a', SEAT);
    await c.next('seat');
    c.control({ t: 'stats', cpu: 3 });
    await tick();
    hub.sendSeat('dev-a', null);
    await c.next('seat');
    c.control({ t: 'stats', cpu: 4 });
    await tick();
    expect(got).toEqual([{ cpu: 3 }]);
  });

  it(`stats 는 자리마다 ${STATS_MIN_INTERVAL_MS}ms 에 하나 — 그 사이 것은 마지막 하나만(다시 붙어도 같은 자리)`, async () => {
    const { hub, port } = await startHub({ seat: () => SEAT });
    const got: unknown[] = [];
    hub.onStats((_d, s) => got.push(s));
    const c = await connectClient(port, 'tok-a');
    c.control({ t: 'stats', cpu: 1 });
    c.control({ t: 'stats', cpu: 2 });
    await tick();
    const c2 = await connectClient(port, 'tok-a');
    c2.control({ t: 'stats', cpu: 3 });
    await tick();
    expect(got).toEqual([{ cpu: 1 }]);
  });

  it('간격보다 일찍 온 stats 는 버리지 않고 마지막 것을 간격이 찬 뒤 반영 — 대시보드가 옛 값에 멈추지 않게', async () => {
    const { hub, port } = await startHub({ seat: () => SEAT, statsMinIntervalMs: 150 });
    const got: unknown[] = [];
    hub.onStats((_d, s) => got.push(s));
    const c = await connectClient(port, 'tok-a');
    for (const cpu of [1, 2, 3]) c.control({ t: 'stats', cpu });
    await tick();
    expect(got).toEqual([{ cpu: 1 }]);
    await new Promise((r) => setTimeout(r, 250));
    expect(got).toEqual([{ cpu: 1 }, { cpu: 3 }]);
    expect(hub.counters.ignoredFrames).toBe(1); // 2 만 건너뜀
  });
});
