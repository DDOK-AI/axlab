import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { withTempDb } from './helpers/db';

// 특성 고정: 도메인 오류(CourseError) → HTTP 는 { error } + 상태 코드, 그 밖의 오류는 다시 던진다(→ Next 500).
// 소켓은 { error, status } ack + chat:error, 그 밖의 오류는 'Internal error'·500 + log.error(AXLAB_DATA_DIR/logs/axlab.log).
const tmp = withTempDb();
afterAll(() => tmp.cleanup());

vi.mock('@/server/auth', async (orig) => ({
  ...(await orig<typeof import('@/server/auth')>()),
  getAuth: () => ({ api: { getSession: async ({ headers }: { headers: Headers }) => (headers.get('cookie') === 'ok' ? { user: { id: 'u1' } } : null) } }),
}));
vi.mock('@/server/chat', async (orig) => {
  const real = await orig<typeof import('@/server/chat')>();
  const { CourseError } = await import('@/server/courses');
  return {
    ...real,
    sendMessage: () => {
      throw new TypeError('boom');
    },
    toggleReaction: () => {
      throw new CourseError(409, 'Domain says no');
    },
    createChannel: () => {
      throw new CourseError(404, 'Nope');
    },
  };
});

const { CourseError } = await import('@/server/courses');
const { errorResponse } = await import('@/server/http');
const { attachSocket } = await import('@/server/socket');

test('HTTP: CourseError 는 { error } 와 그 상태, 그 밖의 오류는 그대로 다시 던진다', async () => {
  for (const status of [400, 403, 404, 409, 413, 429] as const) {
    const r = errorResponse(new CourseError(status, 'msg ' + status));
    expect(r.status).toBe(status);
    expect(await r.json()).toEqual({ error: 'msg ' + status });
  }
  const boom = new Error('boom');
  expect(() => errorResponse(boom)).toThrow(boom);
  expect(() => errorResponse('str')).toThrow();
  // 이름만 같은 가짜는 도메인 오류가 아니다
  const fake = Object.assign(new Error('x'), { name: 'CourseError', status: 400 });
  expect(() => errorResponse(fake)).toThrow(fake);
});

let http: HttpServer;
let url = '';
beforeAll(async () => {
  http = createServer();
  attachSocket(http);
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => {
  http.closeAllConnections();
  await new Promise((r) => http.close(r));
});

test('소켓: 도메인 오류는 그 상태·문구, 예상 못 한 오류는 Internal error·500 + 로그, 둘 다 chat:error 도 보낸다', async () => {
  const logFile = join(tmp.dir, 'logs', 'axlab.log');
  const { flushLog } = await import('@/server/log');
  const logged = async () => (await flushLog(), existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const s: ClientSocket = ioc(url, { path: '/socket.io', transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { cookie: 'ok' } });
  try {
    await new Promise<void>((res, rej) => {
      s.once('connect', () => res());
      s.once('connect_error', rej);
    });
    const errors: unknown[] = [];
    s.on('chat:error', (e: unknown) => errors.push(e));
    const ack = (ev: string, body: unknown) => s.timeout(3000).emitWithAck(ev, body);
    expect(await ack('react:toggle', {})).toEqual({ error: 'Domain says no', status: 409 });
    expect(await logged()).toHaveLength(0);
    expect(await ack('channel:create', {})).toEqual({ error: 'Nope', status: 404 });
    expect(await ack('msg:send', {})).toEqual({ error: 'Internal error', status: 500 });
    expect(await logged()).toHaveLength(1);
    expect((await logged())[0]).toMatchObject({ level: 'error', msg: '[socket] 이벤트 처리 실패', fields: { event: 'msg:send', err: { name: 'TypeError', message: 'boom' } } });
    await new Promise((r) => setTimeout(r, 50));
    expect(errors).toEqual([
      { event: 'react:toggle', error: 'Domain says no', status: 409 },
      { event: 'channel:create', error: 'Nope', status: 404 },
      { event: 'msg:send', error: 'Internal error', status: 500 },
    ]);
  } finally {
    s.disconnect();
  }
});
