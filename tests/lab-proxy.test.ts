import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import WebSocket from 'ws';
import { withTempDb } from './helpers/db';

// 실습 출처 프록시 통합: 실제 http 서버 + 실제 TunnelHub + 가짜 client(ws) + 실제 DB 착석.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const D = await import('@/server/devices');
const { TunnelHub, setTunnelHub } = await import('@/server/tunnel/hub');
const { decodeControl, encodeControl, encodeData, TUNNEL_PATH } = await import('@/server/tunnel/protocol');
type ControlFrame = import('@/server/tunnel/protocol').ControlFrame;
const { LabProxy, LAN_PORT_HOLD_MS, labResponseHeaders, routeLabHostsFirst, setLabProxy } = await import('@/server/lab-proxy');
type LabMode = import('@/server/lab-proxy').LabMode;
const T = await import('@/server/lab-ticket');
const { setRealtimeServer } = await import('@/server/realtime');
const ticketRoute = await import('@/app/api/labs/[labId]/ticket/route');
const versionRoute = await import('@/app/api/version/route');
const { PROTOCOL_VERSION } = await import('@/server/tunnel/protocol');

// 실시간 소통 대역: 방·이벤트를 기록
const emitted: Array<[string, string, unknown]> = [];
setRealtimeServer({
  to: (room: string) => ({ emit: (e: string, p: unknown) => emitted.push([room, e, p]) }),
  in: () => ({ socketsLeave: () => {}, emit: () => {}, disconnectSockets: () => {} }),
} as never);
afterAll(() => setRealtimeServer(undefined));

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('s1', '학생1', 'learner');
addUser('s2', '학생2', 'learner');
addUser('a1', '보조1', 'learner');
const c1 = C.createCourse('t1', { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
C.createCourse('t2', { name: '다른 과정', startDate: '2026-11-02', endDate: '2026-11-20' });
for (const u of ['s1', 's2']) getDb().insert(schema.courseMembers).values({ courseId: c1, userId: u, role: 'learner' }).run();
getDb().insert(schema.courseMembers).values({ courseId: c1, userId: 'a1', role: 'assistant' }).run();
const R = await import('@/server/roster');

const me = (userId: string) => (current = { userId, name: userId, kind: 'account' });

// ── 서버·가짜 client ──

type Ctx = { hub: InstanceType<typeof TunnelHub>; labs: InstanceType<typeof LabProxy>; server: Server; port: number };
const open: Array<() => void> = [];
afterEach(() => {
  for (const c of open.splice(0).reverse()) c();
  setLabProxy(undefined);
  setTunnelHub(undefined);
  getDb().delete(schema.labPorts).run();
  current = null;
  emitted.length = 0;
  delete process.env.AXLAB_PUBLIC_URL;
});

// LMS 대역(본 서버): /tunnel 만 허브로, 나머지는 'lms' — 공개 모드면 실습 Host 를 먼저 가른다
async function start(mode: LabMode, opts: { now?: () => number; recheckIntervalMs?: number } = {}): Promise<Ctx> {
  // eslint-disable-next-line prefer-const
  let labs: InstanceType<typeof LabProxy>;
  const hub = new TunnelHub({ authenticate: D.verifyToken, seat: (d) => D.currentSeat(d.deviceId), config: (d) => ({ labOrigin: labs.labOrigin(d.deviceId), ide: null }) });
  setTunnelHub(hub);
  const server = createServer((_req, res) => void res.end('lms'));
  server.on('upgrade', (req, socket, head) => {
    if ((req.url ?? '').split('?')[0] === TUNNEL_PATH) return void hub.handleUpgrade(req, socket, head);
    socket.destroy();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  labs = new LabProxy({ hub, mode, mainPort: port, bindHost: '127.0.0.1', advertiseHost: '127.0.0.1', releaseDelayMs: 0, recheckIntervalMs: 0, ...opts });
  setLabProxy(labs);
  routeLabHostsFirst(server, labs);
  open.push(() => {
    labs.close();
    hub.close();
    server.closeAllConnections();
    server.close();
  });
  return { hub, labs, server, port };
}

// macOS 임시 포트(49152~)와 겹치지 않는 범위 — 시험 HTTP 연결의 출발 포트가 실습 포트를 먼저 차지하면 바인드가 실패한다(Node 24 에서 가끔)
const lanMode = (): LabMode => {
  const from = 20000 + Math.floor(Math.random() * 19000);
  return { kind: 'lan', from, to: from + 40 };
};
const PUBLIC: LabMode = { kind: 'public', domain: 'lab.test', scheme: 'http:', portSuffix: '' };

// 가짜 client: 요청을 기록하고 정해진 응답을 돌려준다(WS 는 101 수락)
class FakeClient {
  readonly reqs: Array<Extract<ControlFrame, { t: 'req' | 'ws-open' }>> = [];
  readonly controls: ControlFrame[] = [];
  respond: (f: Extract<ControlFrame, { t: 'req' }>) => { status: number; headers: Record<string, string | string[]>; body?: string } = () => ({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'ide' });
  constructor(readonly ws: WebSocket) {
    ws.on('message', (data: Buffer, isBinary) => {
      if (isBinary) return;
      const f = decodeControl(data.toString());
      this.controls.push(f);
      if (f.t === 'req') {
        this.reqs.push(f);
        const r = this.respond(f);
        ws.send(encodeControl({ t: 'res', id: f.id, status: r.status, headers: r.headers }));
        if (r.body) ws.send(encodeData(f.id, Buffer.from(r.body)));
        ws.send(encodeControl({ t: 'end', id: f.id }));
      }
      if (f.t === 'ws-open') {
        this.reqs.push(f);
        ws.send(encodeControl({ t: 'res', id: f.id, status: 101, headers: {} }));
      }
    });
  }
}

async function seatClient(ctx: Ctx, userId: string, courseId = c1): Promise<{ labId: string; client: FakeClient }> {
  const r = D.registerDevice({ name: '자리', hostname: 'PC', os: 'linux', ide: 'jupyter' }, { ip: 'local' });
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}${TUNNEL_PATH}`, { headers: { authorization: `Bearer ${r.token}` }, perMessageDeflate: false });
  const client = new FakeClient(ws);
  await once(ws, 'open');
  while (!client.controls.some((f) => f.t === 'cfg')) await new Promise((res) => setTimeout(res, 5));
  open.push(() => ws.terminate());
  D.pairSeat(r.pairCode, userId, courseId, { ip: 'local' });
  return { labId: r.labId, client };
}

type Resp = { status: number; headers: IncomingMessage['headers']; body: string };
function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function wsStatus(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers, perMessageDeflate: false });
    ws.on('unexpected-response', (_q, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('open', () => {
      resolve(101);
      ws.terminate();
    });
    ws.on('error', reject);
  });
}

// 열린 브라우저 WS(쿠키·자기 출처)
async function openWs(port: number, path: string, cookie: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { cookie, origin: `http://127.0.0.1:${port}` }, perMessageDeflate: false });
  open.push(() => ws.terminate());
  await once(ws, 'open');
  return ws;
}

async function ticketFor(labId: string, userId: string, host: string, headers: Record<string, string> = {}): Promise<Response> {
  me(userId);
  return ticketRoute.POST(new Request(`http://${host}/api/labs/${labId}/ticket`, { method: 'POST', headers: { host, ...headers } }), { params: Promise.resolve({ labId }) });
}

// 티켓 → 쿠키(302 의 Set-Cookie 에서 이름=값만)
async function enter(port: number, url: string, headers: Record<string, string> = {}): Promise<{ res: Resp; cookie: string }> {
  const u = new URL(url);
  const res = await get(port, u.pathname + u.search, headers);
  const sc = [res.headers['set-cookie'] ?? []].flat()[0] ?? '';
  return { res, cookie: sc.split(';')[0] };
}

async function lanEnter(ctx: Ctx, labId: string, userId: string) {
  const port = (await ctx.labs.ready(labId))!;
  const t = await ticketFor(labId, userId, `127.0.0.1:${ctx.port}`);
  const { url } = (await t.json()) as { url: string };
  const { res, cookie } = await enter(port, url);
  return { port, url, res, cookie };
}

// ── 티켓 ──

describe('티켓 발급(LMS 출처)', () => {
  test('로그인 없음 401 · 다른 출처(실습 출처 스크립트) 403 · 남의 자리 403 · 형식 404 · 본인 → 그 자리 출처의 입장 주소', async () => {
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    const lms = `127.0.0.1:${ctx.port}`;
    const port = (await ctx.labs.ready(labId))!;
    current = null;
    expect((await ticketRoute.POST(new Request(`http://${lms}/api/labs/${labId}/ticket`, { method: 'POST', headers: { host: lms } }), { params: Promise.resolve({ labId }) })).status).toBe(401);
    // 실습 화면(다른 포트 = 다른 출처)의 스크립트가 강사 쿠키로 LMS 변경 API 를 부르면 Origin 검사에 막힌다
    expect((await ticketFor(labId, 't1', lms, { origin: `http://127.0.0.1:${port}` })).status).toBe(403);
    expect((await ticketFor(labId, 's2', lms)).status).toBe(403);
    expect((await ticketFor(labId, 't2', lms)).status).toBe(403);
    expect((await ticketFor('BAD;id', 's1', lms)).status).toBe(404);
    const ok = await ticketFor(labId, 's1', lms, { origin: `http://${lms}` });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const { url } = (await ok.json()) as { url: string };
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/lab/${labId}/\\?t=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$`));
    // 강사도 받는다
    expect((await ticketFor(labId, 't1', lms)).status).toBe(200);
  });

  test('감사: 강사·보조강사가 교육생 자리 티켓을 받으면 lab.staff_open 한 건(같은 사람·자리 10분에 한 번), 본인은 안 남고, 교육생은 내 기록으로 본다', async () => {
    const SA = await import('@/server/seat-access');
    const labOpensRoute = await import('@/app/api/me/lab-opens/route');
    SA.resetStaffLabOpens();
    getDb().delete(schema.auditEvents).run();
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    const lms = `127.0.0.1:${ctx.port}`;
    await ctx.labs.ready(labId);
    const { sql } = await import('drizzle-orm');
    const opens = () => getDb().select().from(schema.auditEvents).orderBy(sql`rowid`).all().filter((r) => r.action === 'lab.staff_open');
    expect((await ticketFor(labId, 's1', lms)).status).toBe(200);
    expect(opens()).toHaveLength(0);
    expect((await ticketFor(labId, 't1', lms)).status).toBe(200);
    expect((await ticketFor(labId, 't1', lms)).status).toBe(200);
    expect((await ticketFor(labId, 'a1', lms)).status).toBe(200);
    // 거절된 티켓(남의 과정 강사)은 남지 않는다
    expect((await ticketFor(labId, 't2', lms)).status).toBe(403);
    const rows = opens();
    expect(rows.map((r) => [r.actorUserId, r.actorKind, r.targetType, r.targetId, r.courseId])).toEqual([
      ['t1', 'instructor', 'user', 's1', c1],
      ['a1', 'assistant', 'user', 's1', c1],
    ]);
    expect(rows[0].summary).toBe('학생1 님의 실습 칸을 열었어요');
    expect(JSON.parse(rows[0].meta!)).toEqual({ labId });
    // 10분 묶음: 9분 59초 뒤는 안 남고 10분 뒤는 다시 남는다
    const viewer = { userId: 't1', name: '김강사', kind: 'account' as const };
    const t0 = Date.now();
    expect(SA.recordStaffLabOpen({ actor: viewer }, labId, t0 + SA.STAFF_OPEN_DEDUPE_MS - 1000)).toBe(false);
    expect(SA.recordStaffLabOpen({ actor: viewer }, labId, t0 + SA.STAFF_OPEN_DEDUPE_MS + 1000)).toBe(true);
    expect(opens()).toHaveLength(3);
    // 교육생: 내 자리에 대한 것만, 누가·언제(IP·meta 없음). 다른 교육생은 빈 목록
    const mine = async (userId: string, courseId = c1) => {
      current = { userId, name: userId, kind: 'account' };
      const res = await labOpensRoute.GET(new Request(`http://${lms}/api/me/lab-opens?courseId=${courseId}`));
      return (await res.json()) as { items: Array<Record<string, unknown>> };
    };
    const got = await mine('s1');
    expect(got.items).toHaveLength(3);
    expect(Object.keys(got.items[0]).sort()).toEqual(['at', 'by', 'courseId']);
    expect(got.items.map((i) => i.by).sort()).toEqual(['a1', 't1', '김강사']);
    expect((await mine('s2')).items).toEqual([]);
    // 다른 과정 id 로 물으면 그 과정 것만(여기서는 없음) — 다른 사람 기록이 섞이지 않는다
    const other = getDb().select().from(schema.courses).all().find((c) => c.id !== c1)!.id;
    expect((await mine('s1', other)).items).toEqual([]);
    expect((await mine('t2', other)).items).toEqual([]);
    current = null;
    expect((await labOpensRoute.GET(new Request(`http://${lms}/api/me/lab-opens`))).status).toBe(401);
  });

  test('감사 기록이 실패해도(DB 오류) 강사 티켓은 그대로 나간다', async () => {
    const SA = await import('@/server/seat-access');
    const { log } = await import('@/server/log');
    SA.resetStaffLabOpens();
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    await ctx.labs.ready(labId);
    const err = vi.spyOn(log, 'error').mockImplementation(() => {});
    const raw = (getDb() as unknown as { $client: { exec(sql: string): void } }).$client;
    // 앉은 사람 이름을 읽는 표를 잠시 없앤다 → recordStaffLabOpen 이 던진다
    raw.exec('ALTER TABLE users RENAME TO users_gone');
    try {
      const res = await ticketFor(labId, 't1', `127.0.0.1:${ctx.port}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { url: string }).url).toContain('?t=');
      expect(err).toHaveBeenCalledWith('lab staff-open audit failed', expect.objectContaining({ labId }));
    } finally {
      raw.exec('ALTER TABLE users_gone RENAME TO users');
      err.mockRestore();
    }
  });

  test('공개 모드: 자리마다 하위 도메인 · 실습 프록시가 없으면 503', async () => {
    const ctx = await start(PUBLIC);
    const { labId } = await seatClient(ctx, 's1');
    const { url } = (await (await ticketFor(labId, 's1', 'lms.test')).json()) as { url: string };
    expect(url.startsWith(`http://${labId}.lab.test/lab/${labId}/?t=`)).toBe(true);
    setLabProxy(undefined);
    expect((await ticketFor(labId, 's1', 'lms.test')).status).toBe(503);
  });

  test('티켓 자체: 60초 만료 · 한 번만 · 다른 labId 거부 · 쿠키와 서로 바꿔 쓸 수 없다', () => {
    const used = new T.UsedTickets();
    const t0 = 1_000_000;
    const tk = T.issueLabTicket({ labId: 'lab-aaaaaaaa', userId: 's1', role: 'owner' }, t0);
    expect(T.redeemLabTicket(tk, 'lab-bbbbbbbb', used, t0)).toBeNull();
    expect(T.redeemLabTicket(tk, 'lab-aaaaaaaa', used, t0 + 60_000)).toBeNull();
    expect(T.redeemLabTicket(tk, 'lab-aaaaaaaa', used, t0 + 1000)).toEqual({ labId: 'lab-aaaaaaaa', userId: 's1', role: 'owner' });
    expect(T.redeemLabTicket(tk, 'lab-aaaaaaaa', used, t0 + 1000)).toBeNull();
    // 서명 위조·조작
    const [body, sig] = tk.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), u: 't1' })).toString('base64url');
    expect(T.redeemLabTicket(`${forged}.${sig}`, 'lab-aaaaaaaa', new T.UsedTickets(), t0)).toBeNull();
    // 티켓을 쿠키로, 쿠키를 티켓으로
    expect(T.readLabSession(`${T.labCookieName('lab-aaaaaaaa')}=${T.issueLabTicket({ labId: 'lab-aaaaaaaa', userId: 's1', role: 'owner' }, t0)}`, 'lab-aaaaaaaa', t0)).toBeNull();
    expect(T.redeemLabTicket(T.issueLabSession('lab-aaaaaaaa', 's1', t0), 'lab-aaaaaaaa', new T.UsedTickets(), t0)).toBeNull();
    // 쿠키: 12시간, 같은 이름이 여럿이면(가짜가 앞에 있어도) 맞는 것
    const c = T.issueLabSession('lab-aaaaaaaa', 's1', t0);
    const name = T.labCookieName('lab-aaaaaaaa');
    expect(T.readLabSession(`${name}=junk.junk; ${name}=${c}`, 'lab-aaaaaaaa', t0)?.userId).toBe('s1');
    expect(T.readLabSession(`${name}=${c}`, 'lab-aaaaaaaa', t0 + T.LAB_SESSION_TTL_MS)).toBeNull();
    expect(T.readLabSession(`${T.labCookieName('lab-bbbbbbbb')}=${c}`, 'lab-bbbbbbbb', t0)).toBeNull();
  });
});

// ── 실습 출처(LAN) ──

describe('실습 출처 — LAN(자리마다 포트)', () => {
  test('티켓 → 쿠키(HttpOnly·Lax·Path=/lab/<id>/·12h·host-only) + t 뺀 같은 경로로 302 · 이후 IDE 응답', async () => {
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    const { port, res, cookie } = await lanEnter(ctx, labId, 's1');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/lab/${labId}/`);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const sc = [res.headers['set-cookie']].flat()[0]!;
    expect(sc).toMatch(new RegExp(`^axlab_lab_${labId}=`));
    expect(sc).toContain(`Path=/lab/${labId}/`);
    expect(sc).toContain('HttpOnly');
    expect(sc).toContain('SameSite=Lax');
    expect(sc).toContain('Max-Age=43200');
    expect(sc).not.toMatch(/Domain=/i);
    expect(sc).not.toContain('Secure'); // LAN http
    const ok = await get(port, `/lab/${labId}/tree?x=1`, { cookie });
    expect(ok.status).toBe(200);
    expect(ok.body).toBe('ide');
    expect(client.reqs.at(-1)).toMatchObject({ t: 'req', path: `/lab/${labId}/tree?x=1` });
  });

  test('티켓 없음·재사용·만료는 403, 다른 쿼리는 유지', async () => {
    let now = Date.now();
    const ctx = await start(lanMode(), { now: () => now });
    const { labId } = await seatClient(ctx, 's1');
    const port = (await ctx.labs.ready(labId))!;
    const denied = await get(port, `/lab/${labId}/`);
    expect(denied.status).toBe(403);
    // 403 화면은 LMS 실습 칸에 알린다(IdePane 이 새 티켓을 한 번 받는다) — 대상은 LMS 출처만, 비밀 없음
    expect(denied.body).toContain(`postMessage({type:'axlab:lab-denied'}`);
    expect(denied.body).toContain(JSON.stringify([`http://127.0.0.1:${ctx.port}`]));
    const { url } = (await (await ticketFor(labId, 's1', `127.0.0.1:${ctx.port}`)).json()) as { url: string };
    const first = await enter(port, url.replace('?t=', '?a=1&t='));
    expect(first.res.status).toBe(302);
    expect(first.res.headers.location).toBe(`/lab/${labId}/?a=1`);
    // 같은 티켓 다시 → 403(쿠키 없음)
    const replay = await enter(port, url);
    expect(replay.res.status).toBe(403);
    expect(replay.res.headers['set-cookie']).toBeUndefined();
    const { url: url2 } = (await (await ticketFor(labId, 's1', `127.0.0.1:${ctx.port}`)).json()) as { url: string };
    now += 61_000;
    expect((await enter(port, url2)).res.status).toBe(403);
  });

  test('두 자리는 다른 포트(출처) · A 의 쿠키·티켓은 B 에서 403 · 경로가 그 자리 것이 아니면 404', async () => {
    const ctx = await start(lanMode());
    const a = await seatClient(ctx, 's1');
    const b = await seatClient(ctx, 's2');
    const ea = await lanEnter(ctx, a.labId, 's1');
    const pb = (await ctx.labs.ready(b.labId))!;
    expect(ea.port).not.toBe(pb);
    // A 쿠키를 B 의 이름으로 바꿔 B 출처에 보내도(서명에 labId) 403
    const forged = ea.cookie.replace(`axlab_lab_${a.labId}`, `axlab_lab_${b.labId}`);
    expect((await get(pb, `/lab/${b.labId}/`, { cookie: forged })).status).toBe(403);
    // B 출처에서 A 경로(A 쿠키가 실리는 경로) → 404, A 출처에서 B 경로 → 404, 경로 우회도 404
    expect((await get(pb, `/lab/${a.labId}/`, { cookie: ea.cookie })).status).toBe(404);
    expect((await get(ea.port, `/lab/${b.labId}/`, { cookie: ea.cookie })).status).toBe(404);
    expect((await get(ea.port, `/lab/${b.labId}/../${a.labId}/`, { cookie: ea.cookie })).status).toBe(404);
    // A 의 티켓을 B 출처에서 쓰면 403
    const { url } = (await (await ticketFor(a.labId, 's1', `127.0.0.1:${ctx.port}`)).json()) as { url: string };
    const t = new URL(url).search;
    expect((await get(pb, `/lab/${b.labId}/${t}`)).status).toBe(403);
    // cfg 의 labOrigin: 붙을 때(앉기 전)는 없음, 앉아서 포트가 열리면 그 자리 포트로 다시
    const cfgs = a.client.controls.filter((f) => f.t === 'cfg');
    expect(cfgs[0]).toMatchObject({ labOrigin: null });
    expect(cfgs.at(-1)).toMatchObject({ labOrigin: `http://127.0.0.1:${ea.port}` });
  });

  test('보조강사가 과정에서 빠지면 그 쿠키는 바로 403(자리는 그대로) · 착석이 끝나면 포트가 닫히고 cfg 에 출처 없음', async () => {
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    const s = await lanEnter(ctx, labId, 's1');
    const a = await lanEnter(ctx, labId, 'a1');
    expect((await get(s.port, `/lab/${labId}/`, { cookie: a.cookie })).status).toBe(200);
    R.removeMember(c1, 'a1', 'instructor');
    expect((await get(s.port, `/lab/${labId}/`, { cookie: a.cookie })).status).toBe(403);
    expect((await get(s.port, `/lab/${labId}/`, { cookie: s.cookie })).status).toBe(200);
    getDb().insert(schema.courseMembers).values({ courseId: c1, userId: 'a1', role: 'assistant' }).run();
    D.endSeatsForUser('s1');
    expect(ctx.labs.portOf(labId)).toBeNull();
    await expect(get(s.port, `/lab/${labId}/`, { cookie: s.cookie })).rejects.toThrow(/ECONNREFUSED|ECONNRESET|socket hang up/);
    while (client.controls.filter((f) => f.t === 'cfg').at(-1)?.labOrigin !== null) await new Promise((r) => setTimeout(r, 5));
  });

  test('착석이 끝나면 공개 모드에서도 기존 쿠키는 바로 403(강사 쿠키 포함)', async () => {
    const ctx = await start(PUBLIC);
    const { labId } = await seatClient(ctx, 's1');
    const host = { host: `${labId}.lab.test` };
    const enterPub = async (u: string) => {
      const url = new URL(((await (await ticketFor(labId, u, 'lms.test')).json()) as { url: string }).url);
      const e = await get(ctx.port, url.pathname + url.search, host);
      return [e.headers['set-cookie']].flat()[0]!.split(';')[0];
    };
    const sc = await enterPub('s1');
    const tc = await enterPub('t1');
    expect((await get(ctx.port, `/lab/${labId}/`, { ...host, cookie: sc })).status).toBe(200);
    D.endSeatsForUser('s1');
    expect((await get(ctx.port, `/lab/${labId}/`, { ...host, cookie: sc })).status).toBe(403);
    expect((await get(ctx.port, `/lab/${labId}/`, { ...host, cookie: tc })).status).toBe(403);
  });

  test('페어링 안 된 익명 자리는 붙어 있어도 포트가 없다 · 앉으면 열리고 cfg 로 알림 · 착석 끝나면 닫힘', async () => {
    const ctx = await start(lanMode());
    const r = D.registerDevice({ name: '자리', hostname: 'PC', os: 'linux', ide: 'jupyter' }, { ip: 'local' });
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}${TUNNEL_PATH}`, { headers: { authorization: `Bearer ${r.token}` }, perMessageDeflate: false });
    const client = new FakeClient(ws);
    open.push(() => ws.terminate());
    await once(ws, 'open');
    while (!ctx.hub.isOnline(r.labId)) await new Promise((res) => setTimeout(res, 5));
    expect(ctx.labs.portOf(r.labId)).toBeNull();
    D.pairSeat(r.pairCode, 's1', c1, { ip: 'local' });
    const port = (await ctx.labs.ready(r.labId))!;
    expect(port).toBeGreaterThan(0);
    while (client.controls.filter((f) => f.t === 'cfg').at(-1)?.labOrigin !== `http://127.0.0.1:${port}`) await new Promise((res) => setTimeout(res, 5));
    D.endSeatsForUser('s1');
    expect(ctx.labs.portOf(r.labId)).toBeNull();
  });

  test('client 로 가는 요청에 LMS 쿠키·실습 쿠키·Authorization 이 없다(IDE 쿠키는 간다)', async () => {
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    const { port, cookie } = await lanEnter(ctx, labId, 's1');
    await get(port, `/lab/${labId}/api`, {
      cookie: `better-auth.session_token=LMS-SECRET; ${cookie}; __Secure-better-auth.session_token=X; _xsrf=ide`,
      authorization: 'Bearer lms',
    });
    const h = client.reqs.at(-1)!.headers;
    expect(h.cookie).toBe('_xsrf=ide');
    expect(h.authorization).toBeUndefined();
    expect(JSON.stringify(h)).not.toContain('LMS-SECRET');
    expect(JSON.stringify(h)).not.toContain(cookie.split('=')[1]);
  });

  test('응답 머리글: X-Frame-Options 제거, IDE CSP 의 frame-ancestors 를 LMS 출처로, nosniff · no-referrer, LMS 쿠키 이름 Set-Cookie 는 버림', async () => {
    process.env.AXLAB_PUBLIC_URL = 'http://10.0.0.5:3000';
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    client.respond = () => ({
      status: 200,
      headers: {
        'x-frame-options': 'DENY',
        'content-security-policy': "frame-ancestors 'self'; default-src 'self'",
        'referrer-policy': 'unsafe-url',
        'set-cookie': ['better-auth.session_token=evil; Path=/', `axlab_lab_${labId}=evil`, 'ide=1; Path=/'],
      },
      body: 'x',
    });
    const { port, cookie } = await lanEnter(ctx, labId, 's1');
    const r = await get(port, `/lab/${labId}/`, { cookie });
    expect(r.headers['x-frame-options']).toBeUndefined();
    const csp = [r.headers['content-security-policy']].flat().join(', ');
    expect(csp).toContain("default-src 'self'");
    // 'self' 는 우리가 붙인 것 하나(VS Code 웹뷰) — IDE 의 frame-ancestors 줄은 빠진다
    expect(String(csp).match(/frame-ancestors/g)).toHaveLength(1);
    expect(csp).toContain(`frame-ancestors 'self' http://10.0.0.5:3000 http://127.0.0.1:${ctx.port}`);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['set-cookie']).toEqual([`ide=1; Path=/lab/${labId}/`]);
    // 오류 화면에도
    const denied = await get(port, `/lab/${labId}/`);
    expect(denied.headers['content-security-policy']).toContain("frame-ancestors 'self' http://10.0.0.5:3000");
    expect(denied.headers['x-content-type-options']).toBe('nosniff');
  });

  test('다른 출처가 보낸 요청(Origin·Sec-Fetch-Site)은 403 — 화면 이동은 받는다', async () => {
    const ctx = await start(lanMode());
    const a = await seatClient(ctx, 's1');
    const b = await seatClient(ctx, 's2');
    const ta = await lanEnter(ctx, a.labId, 't1');
    const pb = (await ctx.labs.ready(b.labId))!;
    const own = `http://127.0.0.1:${ta.port}`;
    const path = `/lab/${a.labId}/api/contents`;
    expect((await get(ta.port, path, { cookie: ta.cookie, origin: own }, 'POST')).status).toBe(200);
    // B 자리 화면(다른 포트)의 스크립트가 강사의 A 쿠키로 A 를 부르면
    expect((await get(ta.port, path, { cookie: ta.cookie, origin: `http://127.0.0.1:${pb}` }, 'POST')).status).toBe(403);
    expect((await get(ta.port, path, { cookie: ta.cookie, origin: 'null' }, 'POST')).status).toBe(403);
    expect((await get(ta.port, path, { cookie: ta.cookie, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' })).status).toBe(403);
    expect((await get(ta.port, path, { cookie: ta.cookie, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).status).toBe(403);
    expect((await get(ta.port, path, { cookie: ta.cookie, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' })).status).toBe(200);
    expect((await get(ta.port, path, { cookie: ta.cookie, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })).status).toBe(200);
    // 확인한 Origin 은 cfg 의 표준 출처로 넘긴다
    await get(ta.port, path, { cookie: ta.cookie, origin: own }, 'POST');
    expect(a.client.reqs.at(-1)!.headers.origin).toBe(`http://127.0.0.1:${ta.port}`);
  });

  test('WS 업그레이드도 같은 검사: 쿠키 없음 403 · 다른 출처 403 · 착석 끝나면 403 · 맞으면 client 로(쿠키 없이)', async () => {
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    const { port, cookie } = await lanEnter(ctx, labId, 's1');
    const path = `/lab/${labId}/api/kernels/k/channels`;
    expect(await wsStatus(port, path, {})).toBe(403);
    expect(await wsStatus(port, path, { cookie, origin: 'http://127.0.0.1:1' })).toBe(403);
    expect(await wsStatus(port, `/lab/other-lab-id/x`, { cookie })).toBe(404);
    expect(await wsStatus(port, path, { cookie: `better-auth.session_token=LMS; ${cookie}`, origin: `http://127.0.0.1:${port}` })).toBe(101);
    const f = client.reqs.at(-1)!;
    expect(f.t).toBe('ws-open');
    expect(f.headers.cookie).toBeUndefined();
  });

  test('열린 WS: 착석이 끝나면 1008 로 닫히고 client 에도 ws-close · 보조강사가 빠지면 그 사람 WS 만 닫힌다', async () => {
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    const s = await lanEnter(ctx, labId, 's1');
    const a = await lanEnter(ctx, labId, 'a1');
    const path = `/lab/${labId}/api/kernels/k/channels`;
    const sw = await openWs(s.port, path, s.cookie);
    const aw = await openWs(s.port, path, a.cookie);
    expect(ctx.hub.browserViewers().sort()).toEqual([[labId, 'a1'], [labId, 's1']]);
    R.removeMember(c1, 'a1', 'instructor');
    expect((await once(aw, 'close'))[0]).toBe(1008);
    expect(sw.readyState).toBe(WebSocket.OPEN);
    getDb().insert(schema.courseMembers).values({ courseId: c1, userId: 'a1', role: 'assistant' }).run();
    D.endSeatsForUser('s1');
    expect((await once(sw, 'close'))[0]).toBe(1008);
    expect(client.controls.filter((f) => f.t === 'ws-close').map((f) => (f as { code: number }).code)).toEqual([1008, 1008]);
  });

  test('훅을 거치지 않은 권한 변화(역할 행 직접 삭제)도 주기 재확인으로 WS 를 닫는다', async () => {
    const ctx = await start(lanMode(), { recheckIntervalMs: 20 });
    const { labId } = await seatClient(ctx, 's1');
    const a = await lanEnter(ctx, labId, 'a1');
    const aw = await openWs(a.port, `/lab/${labId}/ws`, a.cookie);
    const { and, eq } = await import('drizzle-orm');
    getDb().delete(schema.courseMembers).where(and(eq(schema.courseMembers.courseId, c1), eq(schema.courseMembers.userId, 'a1'))).run();
    try {
      expect((await once(aw, 'close'))[0]).toBe(1008);
    } finally {
      getDb().insert(schema.courseMembers).values({ courseId: c1, userId: 'a1', role: 'assistant' }).run();
    }
  });

  test('자리가 떨어지면 포트를 닫고(다시 붙으면 다시 연다), 그 사이 실습 출처는 없다', async () => {
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    const { port, cookie } = await lanEnter(ctx, labId, 's1');
    expect(ctx.labs.portOf(labId)).toBe(port);
    for (const c of open.splice(open.length - 1)) c(); // 마지막 = 이 자리 client 연결 끊기
    while (ctx.labs.portOf(labId) !== null) await new Promise((r) => setTimeout(r, 5));
    await expect(get(port, `/lab/${labId}/`, { cookie })).rejects.toThrow(/ECONNREFUSED|ECONNRESET|socket hang up/);
    expect((await ticketFor(labId, 's1', `127.0.0.1:${ctx.port}`)).status).toBe(503);
  });

  test('실습 출처가 바뀌면 알린다(onOriginChange) — 포트가 열려 받을 수 있게 된 뒤·닫힌 뒤', async () => {
    const ctx = await start(lanMode());
    const seen: Array<[string, string | null]> = [];
    ctx.labs.onOriginChange((id) => seen.push([id, ctx.labs.labOrigin(id)]));
    const { labId } = await seatClient(ctx, 's1');
    const port = await ctx.labs.ready(labId);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([[labId, `http://127.0.0.1:${port}`]]);
    for (const c of open.splice(open.length - 1)) c();
    while (ctx.labs.portOf(labId) !== null) await new Promise((r) => setTimeout(r, 5));
    expect(seen.at(-1)).toEqual([labId, null]);
  });

  test('고른 포트를 다른 프로그램이 쓰고 있으면 다음 포트로 옮기고 cfg 를 다시 보낸다', async () => {
    const mode = lanMode() as Extract<LabMode, { kind: 'lan' }>;
    const ctx = await start(mode);
    const r = D.registerDevice({ name: '자리', hostname: 'PC', os: 'linux', ide: 'jupyter' }, { ip: 'local' });
    const size = mode.to - mode.from + 1;
    const preferred = mode.from + (createHash('sha256').update(r.labId).digest().readUInt32BE(0) % size);
    const squatter = createServer();
    squatter.listen(preferred, '127.0.0.1');
    await once(squatter, 'listening');
    open.push(() => squatter.close());
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}${TUNNEL_PATH}`, { headers: { authorization: `Bearer ${r.token}` }, perMessageDeflate: false });
    const client = new FakeClient(ws);
    open.push(() => ws.terminate());
    await once(ws, 'open');
    while (!ctx.hub.isOnline(r.labId)) await new Promise((res) => setTimeout(res, 5));
    D.pairSeat(r.pairCode, 's1', c1, { ip: 'local' });
    while (client.controls.filter((f) => f.t === 'cfg').length < 2) await new Promise((res) => setTimeout(res, 5));
    const port = (await ctx.labs.ready(r.labId))!;
    expect(port).not.toBe(preferred);
    const cfgs = client.controls.filter((f) => f.t === 'cfg');
    expect(cfgs).toHaveLength(2);
    expect(cfgs[0]).toMatchObject({ labOrigin: null });
    expect(cfgs[1]).toMatchObject({ labOrigin: `http://127.0.0.1:${port}` });
  });

  test('붙어 있지만 응답할 연결이 없으면 503(다시 시도 안내), 잠깐 끊김 동안 포트는 유지', async () => {
    const ctx = await start(lanMode());
    // releaseDelayMs 를 길게: 떨어져도 포트 유지 → 503 화면
    ctx.labs.close();
    const labs = new LabProxy({ hub: ctx.hub, mode: ctx.labs.mode, mainPort: ctx.port, bindHost: '127.0.0.1', releaseDelayMs: 60_000 });
    setLabProxy(labs);
    open.push(() => labs.close());
    const { labId } = await seatClient(ctx, 's1');
    const port = (await labs.ready(labId))!;
    const { url } = (await (await ticketFor(labId, 's1', `127.0.0.1:${ctx.port}`)).json()) as { url: string };
    const { cookie } = await enter(port, url);
    for (const c of open.splice(open.length - 1)) c();
    while (ctx.hub.isOnline(labId)) await new Promise((r) => setTimeout(r, 5));
    const r = await get(port, `/lab/${labId}/`, { cookie });
    expect(r.status).toBe(503);
    expect(r.headers['retry-after']).toBe('5');
    expect(r.body).toContain('http-equiv="refresh"');
    expect(labs.portOf(labId)).toBe(port);
  });

  test('강사가 보면 교육생에게 lab:observed {labId, by} — 보는 사람마다 30초에 한 번, 본인은 알리지 않음', async () => {
    let now = Date.now();
    const ctx = await start(lanMode(), { now: () => now });
    const { labId } = await seatClient(ctx, 's1');
    const s = await lanEnter(ctx, labId, 's1');
    await get(s.port, `/lab/${labId}/`, { cookie: s.cookie });
    expect(emitted).toEqual([]);
    const t = await lanEnter(ctx, labId, 't1');
    await get(t.port, `/lab/${labId}/`, { cookie: t.cookie });
    await get(t.port, `/lab/${labId}/a.js`, { cookie: t.cookie });
    expect(emitted).toEqual([['user:s1', 'lab:observed', { labId, by: '김강사' }]]);
    now += 30_000;
    await get(t.port, `/lab/${labId}/`, { cookie: t.cookie });
    expect(emitted).toHaveLength(2);
  });

  test('다 보면 lab:observed-end {labId, by} — 열린 WS 가 있는 동안은 유지, 닫고 30초 지나면 한 번, 다시 열면 바로 lab:observed', async () => {
    let now = Date.now();
    const ctx = await start(lanMode(), { now: () => now });
    const { labId } = await seatClient(ctx, 's1');
    const t = await lanEnter(ctx, labId, 't1');
    const ws = await openWs(t.port, `/lab/${labId}/api/kernels/k/channels`, t.cookie);
    expect(emitted).toEqual([['user:s1', 'lab:observed', { labId, by: '김강사' }]]);
    now += 60_000;
    expect(ctx.labs.sweepObservers()).toBe(0);
    ws.close();
    while (ctx.hub.browserViewers().length) await new Promise((r) => setTimeout(r, 5));
    // WS 를 닫아도 마지막 요청에서 30초 안이면 유지(HTTP 만 쓰는 화면이 잠깐 쉬는 동안)
    await get(t.port, `/lab/${labId}/`, { cookie: t.cookie });
    expect(ctx.labs.sweepObservers()).toBe(0);
    now += 30_000;
    expect(ctx.labs.sweepObservers()).toBe(1);
    expect(emitted.at(-1)).toEqual(['user:s1', 'lab:observed-end', { labId, by: '김강사' }]);
    expect(ctx.labs.sweepObservers()).toBe(0);
    // 다시 열면 30초를 기다리지 않고 바로 알린다
    await get(t.port, `/lab/${labId}/`, { cookie: t.cookie });
    expect(emitted.at(-1)).toEqual(['user:s1', 'lab:observed', { labId, by: '김강사' }]);
  });

  test('보던 중 착석이 끝나면 이전 사람에게 lab:observed-end', async () => {
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    const t = await lanEnter(ctx, labId, 't1');
    await openWs(t.port, `/lab/${labId}/api/kernels/k/channels`, t.cookie);
    D.endSeatsForUser('s1');
    expect(ctx.labs.sweepObservers()).toBe(1);
    expect(emitted.at(-1)).toEqual(['user:s1', 'lab:observed-end', { labId, by: '김강사' }]);
  });
});

// ── 실습 출처(공개: 하위 도메인) ──

describe('실습 출처 — 공개(자리마다 하위 도메인)', () => {
  test('Host 로 가른다: 자리마다 다른 Host, 틀린 Host 는 404, 실습 도메인 밖 Host 는 LMS 로', async () => {
    process.env.AXLAB_PUBLIC_URL = 'https://lms.test';
    const ctx = await start(PUBLIC);
    const a = await seatClient(ctx, 's1');
    const b = await seatClient(ctx, 's2');
    const ua = new URL(((await (await ticketFor(a.labId, 's1', 'lms.test')).json()) as { url: string }).url);
    const ub = new URL(((await (await ticketFor(b.labId, 's2', 'lms.test')).json()) as { url: string }).url);
    expect(ua.host).toBe(`${a.labId}.lab.test`);
    expect(ub.host).toBe(`${b.labId}.lab.test`);
    const hostA = { host: ua.host };
    const e = await get(ctx.port, ua.pathname + ua.search, hostA);
    expect(e.status).toBe(302);
    const cookie = [e.headers['set-cookie']].flat()[0]!.split(';')[0];
    const r = await get(ctx.port, `/lab/${a.labId}/`, { ...hostA, cookie });
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'self' https://lms.test");
    // Host 위조
    expect((await get(ctx.port, `/lab/${a.labId}/`, { host: 'evil.lab.test', cookie })).status).toBe(404);
    expect((await get(ctx.port, `/lab/${a.labId}/`, { host: `x.${a.labId}.lab.test`, cookie })).status).toBe(404);
    expect((await get(ctx.port, `/lab/${a.labId}/`, { host: 'lab.test', cookie })).status).toBe(404);
    // 다른 자리 Host 에서 A 경로·A 쿠키 → 404 / B 경로에 A 쿠키 → 403
    expect((await get(ctx.port, `/lab/${a.labId}/`, { host: ub.host, cookie })).status).toBe(404);
    expect((await get(ctx.port, `/lab/${b.labId}/`, { host: ub.host, cookie: cookie.replace(a.labId, b.labId) })).status).toBe(403);
    // 실습 Host 에서 LMS 경로는 LMS 가 아니다(404) · 실습 도메인 밖 Host 는 본 서버
    expect((await get(ctx.port, '/api/courses', hostA)).status).toBe(404);
    expect((await get(ctx.port, '/', { host: 'lms.test' })).body).toBe('lms');
    // WS 도 Host 로 — 실습 Host 의 /tunnel 은 터널이 아니다
    expect(await wsStatus(ctx.port, `/lab/${a.labId}/ws`, { host: 'evil.lab.test', cookie })).toBe(404);
    expect(await wsStatus(ctx.port, TUNNEL_PATH, { host: ua.host })).toBe(404);
    expect(await wsStatus(ctx.port, `/lab/${a.labId}/ws`, { ...hostA, cookie, origin: `http://${ua.host}` })).toBe(101);
  });

  test('https 공개 출처면 쿠키에 Secure', async () => {
    const ctx = await start({ kind: 'public', domain: 'lab.test', scheme: 'https:', portSuffix: '' });
    const { labId } = await seatClient(ctx, 's1');
    const u = new URL(((await (await ticketFor(labId, 's1', 'lms.test')).json()) as { url: string }).url);
    expect(u.protocol).toBe('https:');
    const e = await get(ctx.port, u.pathname + u.search, { host: u.host });
    expect([e.headers['set-cookie']].flat()[0]).toContain('; Secure');
  });
});

describe('남용 막기', () => {
  test('티켓 발급은 사람마다 1분 30회(429), 다른 사람은 그대로', async () => {
    T.ticketLimiter.clear();
    const ctx = await start(PUBLIC);
    const { labId } = await seatClient(ctx, 's1');
    for (let i = 0; i < T.TICKET_ISSUE_MAX; i++) expect((await ticketFor(labId, 's1', 'lms.test')).status).toBe(200);
    expect((await ticketFor(labId, 's1', 'lms.test')).status).toBe(429);
    expect((await ticketFor(labId, 't1', 'lms.test')).status).toBe(200);
    T.ticketLimiter.clear();
  });

  test('쓴 티켓 기록: 사람마다 200개까지(넘으면 그 사람 것만 오래된 것부터), 다른 사람은 막히지 않는다, 만료된 것은 앞에서 정리', () => {
    const used = new T.UsedTickets();
    const t0 = 1_000_000;
    for (let i = 0; i < 500; i++) expect(used.take('a' + i, t0 + 60_000, t0, 'mallory')).toBe(true);
    expect(used.size).toBe(T.MAX_USED_PER_USER);
    expect(used.take('b0', t0 + 60_000, t0, 'alice')).toBe(true);
    expect(used.take('b0', t0 + 60_000, t0, 'alice')).toBe(false);
    expect(used.take('a499', t0 + 60_000, t0, 'mallory')).toBe(false);
    // 만료 뒤에는 정리돼 크기가 줄어든다
    expect(used.take('c0', t0 + 200_000, t0 + 61_000, 'bob')).toBe(true);
    expect(used.size).toBe(1);
  });

  test('입장 리다이렉트는 정규화한 경로로 — 점 세그먼트로 이 자리 밖(//evil)으로 보내지 않는다', async () => {
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    const port = (await ctx.labs.ready(labId))!;
    const { url } = (await (await ticketFor(labId, 's1', `127.0.0.1:${ctx.port}`)).json()) as { url: string };
    const t = new URL(url).search;
    const r = await get(port, `/lab/${labId}/..//evil.example/${t}`);
    expect(r.status).toBe(404);
    expect(r.headers.location).toBeUndefined();
    const ok = await get(port, `/lab/${labId}/x/../tree${t}`);
    expect(ok.status).toBe(302);
    expect(ok.headers.location).toBe(`/lab/${labId}/tree`);
  });
});

describe('기타', () => {
  test('labResponseHeaders: 여러 CSP 줄의 frame-ancestors 를 모두 빼고 우리 것 하나', () => {
    const h = labResponseHeaders({ 'content-security-policy': ["frame-ancestors 'none'", "script-src 'self'; frame-ancestors *"], 'x-frame-options': 'SAMEORIGIN', etag: 'x' }, 'https://lms.test');
    expect(h).toEqual({ etag: 'x', 'content-security-policy': ["script-src 'self'", 'frame-ancestors https://lms.test'], 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  });

  test('GET /api/version → { version, protocol, minClient } · 60초 캐시', async () => {
    const r = versionRoute.GET();
    expect(r.headers.get('cache-control')).toBe('public, max-age=60');
    const body = (await r.json()) as Record<string, unknown>;
    expect(body).toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+/), protocol: PROTOCOL_VERSION, minClient: expect.any(String) });
    // 규약 2(course 프레임)부터 minClient = 서버 버전(릴리즈 때 함께 1.0.0) — 낮은 빌드는 규약 오류 대신 버전 안내를 받는다
    expect(PROTOCOL_VERSION).toBe(3);
    expect(body.minClient).toBe(body.version);
  });
});

beforeEach(() => D.deviceLimiter.reset());

describe('LAN 포트 장부 — 출처를 자리끼리 다시 쓰지 않는다(최종 리뷰 I2)', () => {
  const onePort = (): Extract<LabMode, { kind: 'lan' }> => {
    const m = lanMode() as Extract<LabMode, { kind: 'lan' }>;
    return { kind: 'lan', from: m.from, to: m.from };
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const reseat = (labId: string, userId: string) => D.pairSeat(D.issuePairCode(labId), userId, c1, { ip: 'local' });

  test('놓은 포트는 12시간 동안 다른 자리에 주지 않고(범위가 차면 못 연다), 같은 자리는 예전 포트를 다시 받는다', async () => {
    let now = Date.now();
    const mode = onePort();
    const ctx = await start(mode, { now: () => now });
    const a = await seatClient(ctx, 's1');
    expect(await ctx.labs.ready(a.labId)).toBe(mode.from);
    D.endSeatsForUser('s1');
    while (ctx.labs.portOf(a.labId) !== null) await sleep(5);

    const b = await seatClient(ctx, 's2');
    await sleep(50);
    expect(ctx.labs.portOf(b.labId)).toBeNull();
    await (await import('@/server/log')).flushLog();
    expect(readFileSync(join(tmp.dir, 'logs', 'axlab.log'), 'utf8')).toContain('실습 포트가 모자라요');

    // 같은 자리는 예전 포트를 다시
    D.endSeatsForUser('s2');
    reseat(a.labId, 's1');
    expect(await ctx.labs.ready(a.labId)).toBe(mode.from);
    D.endSeatsForUser('s1');
    while (ctx.labs.portOf(a.labId) !== null) await sleep(5);

    // 쿠키 수명이 지나면 다른 자리도 받는다
    now += LAN_PORT_HOLD_MS + 1;
    reseat(b.labId, 's2');
    expect(await ctx.labs.ready(b.labId)).toBe(mode.from);
  });

  test('장부는 서버를 다시 켜도 남는다(쓰던 포트는 켤 때 놓은 것으로)', async () => {
    const mode = onePort();
    const ctx = await start(mode);
    const a = await seatClient(ctx, 's1');
    expect(await ctx.labs.ready(a.labId)).toBe(mode.from);
    // 서버 재시작: 실습 프록시를 새로(같은 DB)
    ctx.labs.close();
    const labs = new LabProxy({ hub: ctx.hub, mode, mainPort: ctx.port, bindHost: '127.0.0.1', releaseDelayMs: 0, recheckIntervalMs: 0 });
    open.push(() => labs.close());
    expect(getDb().select().from(schema.labPorts).all()).toMatchObject([{ port: mode.from, labId: a.labId, releasedAt: expect.any(Number) }]);
    D.endSeatsForUser('s1');
    const b = await seatClient(ctx, 's2');
    await sleep(50);
    expect(labs.portOf(b.labId)).toBeNull();
  });
});

describe('끝 / 없는 실습 주소', () => {
  test('다른 프로그램이 쓰는 포트를 골랐으면 옆 포트로 옮기고, ready 는 옮긴 포트를 준다', async () => {
    // 잇닿은 두 포트를 잡아 하나만 놓는다 — 어느 쪽을 먼저 고르든 남은 하나로 가야 한다
    const hold = (port: number) => new Promise<Server | null>((res) => {
      const s = createServer();
      s.once('error', () => res(null));
      s.listen(port, '127.0.0.1', () => res(s));
    });
    let busy: Server | null = null;
    let from = 0;
    while (!busy) {
      from = 20000 + Math.floor(Math.random() * 12000);
      const next = await hold(from + 1);
      if (!next) continue;
      await new Promise((r) => next.close(r));
      busy = await hold(from);
    }
    try {
      const ctx = await start({ kind: 'lan', from, to: from + 1 });
      for (const id of ['s1', 's2']) {
        const { labId, client } = await seatClient(ctx, id);
        expect(await ctx.labs.ready(labId)).toBe(from + 1);
        // 다음 자리도 같은 상황에서 시작하도록 비운다(장부의 붙잡기까지)
        client.ws.terminate();
        await vi.waitFor(async () => expect(await ctx.labs.ready(labId)).toBeNull());
        getDb().delete(schema.labPorts).run();
      }
    } finally {
      busy.close();
    }
  });

  test('/lab/<id>(질의 그대로) → /lab/<id>/ 302 — 쿠키 Path(/lab/<id>/) 밖이라 서버가 먼저 보낸다, 다른 자리 접두는 404', async () => {
    const ctx = await start(lanMode());
    const { labId } = await seatClient(ctx, 's1');
    const port = (await ctx.labs.ready(labId))!;
    const r = await get(port, `/lab/${labId}?t=abc&x=1`);
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`/lab/${labId}/?t=abc&x=1`);
    expect(r.headers['content-security-policy']).toContain('frame-ancestors');
    expect((await get(port, `/lab/${labId}`)).headers.location).toBe(`/lab/${labId}/`);
    expect((await get(port, `/lab/${labId}x`)).status).toBe(404);
    expect((await get(port, `/lab/other-lab-id`)).status).toBe(404);
  });

  test('client 응답의 Clear-Site-Data·Service-Worker-Allowed 는 브라우저에 가지 않는다', async () => {
    const ctx = await start(lanMode());
    const { labId, client } = await seatClient(ctx, 's1');
    client.respond = () => ({ status: 200, headers: { 'content-type': 'text/plain', 'clear-site-data': '"cookies"', 'service-worker-allowed': '/' }, body: 'ide' });
    const s = await lanEnter(ctx, labId, 's1');
    const r = await get(s.port, `/lab/${labId}/`, { cookie: s.cookie });
    expect(r.status).toBe(200);
    expect(r.headers['clear-site-data']).toBeUndefined();
    expect(r.headers['service-worker-allowed']).toBeUndefined();
  });
});
