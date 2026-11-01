import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import WebSocket from 'ws';
import { withTempDb } from './helpers/db';

// 터널 course 프레임(spec "server ↔ client 프로토콜"): 조립(과정 env + 그 사람의 학습자 키 + 공급자, 실습 꺼짐이면 practice·materials null,
// env 합계 64KB 넘으면 env 없이), 그리고 실제 허브 + 가짜 client 로 착석 시 수신·그 과정 자리만 갱신·남의 키 안 섞임·로그엔 크기만.
const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const { seal } = await import('@/server/secrets');
const F = await import('@/server/course-frame');
const { TunnelHub, setTunnelHub } = await import('@/server/tunnel/hub');
const { decodeControl, encodeControl, TUNNEL_PATH } = await import('@/server/tunnel/protocol');
type ControlFrame = import('@/server/tunnel/protocol').ControlFrame;
type Seat = import('@/server/tunnel/protocol').Seat;
const { log } = await import('@/server/log');
const { eq } = await import('drizzle-orm');

const KEY_S1 = ['sk-or', 'v1-learner-s1-secret-0001'].join('-');
const KEY_S2 = ['sk-or', 'v1-learner-s2-secret-0002'].join('-');
const KEY_C2 = ['sk-or', 'v1-learner-c2-secret-0003'].join('-');
const ENV_SECRET = 'course-env-secret-value';
const SHA = 'ab'.repeat(32);

function addUser(id: string) {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind: 'learner' }).run();
}
for (const u of ['t1', 's1', 's2']) addUser(u);
for (const c of ['c1', 'c2']) getDb().insert(schema.courses).values({ id: c, name: c, startDate: '2026-11-01', endDate: '2026-11-30' }).run();

const setEnv = (courseId: string, rows: Record<string, string>) => {
  getDb().delete(schema.courseEnv).where(eq(schema.courseEnv.courseId, courseId)).run();
  Object.entries(rows).forEach(([name, value], position) => getDb().insert(schema.courseEnv).values({ courseId, name, valueEnc: seal(courseId, 'env', name, value), position }).run());
};
const setKey = (courseId: string, userId: string, key: string, state: 'active' | 'revoked' = 'active') =>
  getDb()
    .insert(schema.learnerKeys)
    .values({ courseId, userId, keyEnc: seal(courseId, 'learner', userId, key), hash: 'h-' + userId, last4: key.slice(-4), limitUsd: 5, state, issuedAt: 1 })
    .onConflictDoUpdate({ target: [schema.learnerKeys.courseId, schema.learnerKeys.userId], set: { keyEnc: seal(courseId, 'learner', userId, key), state } })
    .run();

beforeEach(() => {
  getDb().delete(schema.courseEnv).run();
  getDb().delete(schema.learnerKeys).run();
  getDb().delete(schema.courseMaterials).run();
  getDb().update(schema.courses).set({ openaiCompat: false, practicePreset: 'base', practiceExtra: [], features: null }).run();
});

describe('buildCourseFrame', () => {
  test('과정 env + 그 사람의 키만, 실습 패키지는 최종 목록, 자료 없음이면 null', () => {
    setEnv('c1', { MODEL: 'gpt-x', DB_URL: ENV_SECRET });
    setKey('c1', 's1', KEY_S1);
    setKey('c1', 's2', KEY_S2);
    getDb().update(schema.courses).set({ practicePreset: 'web', practiceExtra: ['rich==14.0.0'] }).where(eq(schema.courses.id, 'c1')).run();
    const f = F.buildCourseFrame('c1', 's1');
    expect(f).toEqual({
      t: 'course',
      env: { MODEL: 'gpt-x', DB_URL: ENV_SECRET, OPENROUTER_API_KEY: KEY_S1 },
      materials: null,
      practice: { preset: 'web', packages: ['ipykernel==7.4.0', 'requests==2.34.2', 'beautifulsoup4==4.15.0', 'rich==14.0.0'] },
      eval: null,
    });
    expect(JSON.stringify(f)).not.toContain(KEY_S2);
    // 키 없는 사람·회수된 키 → 과정 env 만
    setKey('c1', 's2', KEY_S2, 'revoked');
    expect(F.buildCourseFrame('c1', 's2').env).toEqual({ MODEL: 'gpt-x', DB_URL: ENV_SECRET });
  });

  test('OpenAI 호환 이름을 켜면 OPENAI_* 도', () => {
    setKey('c1', 's1', KEY_S1);
    getDb().update(schema.courses).set({ openaiCompat: true }).where(eq(schema.courses.id, 'c1')).run();
    const env = F.buildCourseFrame('c1', 's1').env!;
    expect(env.OPENAI_API_KEY).toBe(KEY_S1);
    expect(env.OPENAI_BASE_URL).toMatch(/^https?:\/\//);
  });

  test('실습 자료는 version·sha256·size 만', () => {
    getDb().insert(schema.courseMaterials).values({ courseId: 'c1', version: 4, storagePath: 'files/c1/m.tar.gz', sha256: SHA, size: 1234, fileCount: 3, uploadedBy: 't1', createdAt: 1 }).run();
    expect(F.buildCourseFrame('c1', 's1').materials).toEqual({ version: 4, sha256: SHA, size: 1234 });
  });

  test('실습 기능이 꺼져 있으면 practice·materials 는 null(env 는 그대로)', () => {
    setEnv('c1', { MODEL: 'gpt-x' });
    getDb().insert(schema.courseMaterials).values({ courseId: 'c1', version: 1, storagePath: 'files/c1/m.tar.gz', sha256: SHA, size: 1, fileCount: 1, uploadedBy: 't1', createdAt: 1 }).run();
    getDb().update(schema.courses).set({ features: { slides: true, practice: false, quiz: true, files: true, chat: true, tutor: true } }).where(eq(schema.courses.id, 'c1')).run();
    const f = F.buildCourseFrame('c1', 's1');
    expect(f.practice).toBeNull();
    expect(f.materials).toBeNull();
    expect(f.env).toEqual({ MODEL: 'gpt-x' });
  });

  test('변수가 하나도 없으면 env: {}(빈 .env — null 과 다름)', () => {
    expect(F.buildCourseFrame('c1', 's1').env).toEqual({});
  });

  test('none 묶음은 빈 목록', () => {
    getDb().update(schema.courses).set({ practicePreset: 'none' }).where(eq(schema.courses.id, 'c1')).run();
    expect(F.buildCourseFrame('c1', 's1').practice).toEqual({ preset: 'none', packages: [] });
  });

  test('env 공급자(평가 주소·토큰) — 사람마다, eval 은 주소만, 떼면 사라짐, 던져도 프레임은 나간다', () => {
    const off = F.registerCourseEnvSupplier((courseId, userId) => (courseId === 'c1' ? { AXLAB_EVAL_URL: 'http://h/api/eval/v1', AXLAB_EVAL_TOKEN: `tok-${userId}` } : null));
    const offBad = F.registerCourseEnvSupplier(() => {
      throw new TypeError('boom tok-secret-in-message');
    });
    const err = vi.spyOn(log, 'error').mockImplementation(() => {});
    try {
      const f = F.buildCourseFrame('c1', 's1');
      expect(f.env).toEqual({ AXLAB_EVAL_URL: 'http://h/api/eval/v1', AXLAB_EVAL_TOKEN: 'tok-s1' });
      expect(f.eval).toEqual({ url: 'http://h/api/eval/v1' });
      expect(F.buildCourseFrame('c2', 's1')).toMatchObject({ env: {}, eval: null });
      // 공급자 오류는 종류 이름만 — 문구(토큰이 섞일 수 있음)는 남기지 않는다
      expect(JSON.stringify(err.mock.calls)).toContain('TypeError');
      expect(JSON.stringify(err.mock.calls)).not.toContain('tok-secret-in-message');
    } finally {
      off();
      offBad();
      err.mockRestore();
    }
    expect(F.buildCourseFrame('c1', 's1')).toMatchObject({ env: {}, eval: null });
  });

  test('env 합계가 64KB 를 넘으면 자르지 않고 env: null("지금 줄 수 없음") + 오류 로그(값 없이 크기만)', () => {
    // 저장 검사(64KB)는 과정 env 만 센다 — 학습자 키·공급자가 더해지면 넘을 수 있다(여기선 DB 에 바로 넣어 재현)
    const big: Record<string, string> = {};
    for (let i = 0; i < 17; i++) big[`V${i}`] = 'x'.repeat(4000) + ENV_SECRET;
    setEnv('c1', big);
    setKey('c1', 's1', KEY_S1);
    const err = vi.spyOn(log, 'error').mockImplementation(() => {});
    try {
      const f = F.buildCourseFrame('c1', 's1');
      expect(f.env).toBeNull();
      expect(f.practice).not.toBeNull();
      expect(err).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(err.mock.calls);
      expect(logged).toContain('bytes');
      expect(logged).not.toContain(ENV_SECRET);
      expect(logged).not.toContain(KEY_S1);
    } finally {
      err.mockRestore();
    }
  });
});

// ── 실제 허브 + 가짜 client ──

const TOKENS: Record<string, string> = { 'tok-a': 'dev-a', 'tok-b': 'dev-b', 'tok-c': 'dev-c' };
const seats = new Map<string, Seat | null>();
const seatOf = (userId: string, courseId: string): Seat => ({ userId, courseId, userSlug: `u-${userId}`, courseSlug: `c-${courseId}` });
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  seats.clear();
});

async function startHub() {
  const hub = new TunnelHub({
    authenticate: async (t) => (TOKENS[t] ? { deviceId: TOKENS[t] } : null),
    seat: (d) => seats.get(d.deviceId) ?? null,
    course: (s) => F.buildCourseFrame(s.courseId, s.userId),
  });
  const server: Server = createServer((_q, r) => void r.writeHead(404).end());
  server.on('upgrade', (req, socket, head) => {
    if ((req.url ?? '').split('?')[0] === TUNNEL_PATH) return void hub.handleUpgrade(req, socket, head);
    socket.destroy();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  setTunnelHub(hub);
  cleanups.push(() => {
    setTunnelHub(undefined);
    hub.close();
    server.closeAllConnections();
    server.close();
  });
  return { hub, port: (server.address() as AddressInfo).port };
}

type Client = { frames: ControlFrame[]; ws: WebSocket; courses(): Extract<ControlFrame, { t: 'course' }>[] };
async function connect(port: number, token: string, until: ControlFrame['t'] = 'seat'): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${TUNNEL_PATH}`, { headers: { authorization: `Bearer ${token}` }, perMessageDeflate: false });
  const frames: ControlFrame[] = [];
  const got = new Promise<void>((resolve) =>
    ws.on('message', (data: Buffer, binary) => {
      if (binary) return;
      const f = decodeControl(data.toString());
      frames.push(f);
      if (f.t === until) resolve();
    }),
  );
  cleanups.push(() => ws.terminate());
  await got;
  return { frames, ws, courses: () => frames.filter((f): f is Extract<ControlFrame, { t: 'course' }> => f.t === 'course') };
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('허브 전달', () => {
  test('앉은 자리는 cfg → seat → course 순서로 받고, 앉지 않은 자리는 course 를 받지 않는다', async () => {
    setKey('c1', 's1', KEY_S1);
    seats.set('dev-a', seatOf('s1', 'c1'));
    const { port } = await startHub();
    const a = await connect(port, 'tok-a', 'course');
    expect(a.frames.map((f) => f.t)).toEqual(['cfg', 'seat', 'course']);
    expect(a.courses()[0].env).toEqual({ OPENROUTER_API_KEY: KEY_S1 });
    const b = await connect(port, 'tok-b');
    await tick();
    expect(b.courses()).toEqual([]);
  });

  test('sendSeat 로 앉으면 그 사람 몫 course, 착석 끝이면 course 없음', async () => {
    setKey('c1', 's2', KEY_S2);
    const { hub, port } = await startHub();
    const a = await connect(port, 'tok-a');
    hub.sendSeat('dev-a', seatOf('s2', 'c1'));
    await tick();
    expect(a.courses().map((f) => f.env?.OPENROUTER_API_KEY)).toEqual([KEY_S2]);
    hub.sendSeat('dev-a', null);
    await tick();
    expect(a.frames.at(-1)).toEqual({ t: 'seat', seat: null });
    expect(a.courses()).toHaveLength(1);
  });

  test('설정을 바꾸면(notifyCourseChanged) 그 과정 자리만 — 자리마다 자기 키만', async () => {
    setKey('c1', 's1', KEY_S1);
    setKey('c1', 's2', KEY_S2);
    setKey('c2', 's1', KEY_C2);
    seats.set('dev-a', seatOf('s1', 'c1'));
    seats.set('dev-b', seatOf('s2', 'c1'));
    seats.set('dev-c', seatOf('s1', 'c2'));
    const { port } = await startHub();
    const [a, b, c] = await Promise.all([connect(port, 'tok-a', 'course'), connect(port, 'tok-b', 'course'), connect(port, 'tok-c', 'course')]);
    setEnv('c1', { MODEL: 'new' });
    F.notifyCourseChanged('c1');
    await tick();
    expect(a.courses().at(-1)!.env).toEqual({ MODEL: 'new', OPENROUTER_API_KEY: KEY_S1 });
    expect(b.courses().at(-1)!.env).toEqual({ MODEL: 'new', OPENROUTER_API_KEY: KEY_S2 });
    expect(a.courses()).toHaveLength(2);
    expect(b.courses()).toHaveLength(2);
    expect(c.courses()).toHaveLength(1);
    expect(c.courses()[0].env).toEqual({ OPENROUTER_API_KEY: KEY_C2 });
    // 남의 키는 어떤 자리에도 섞이지 않는다
    const text = (x: Client) => x.frames.map((f) => encodeControl(f)).join('\n');
    expect(text(a)).not.toContain(KEY_S2);
    expect(text(a)).not.toContain(KEY_C2);
    expect(text(b)).not.toContain(KEY_S1);
    expect(text(c)).not.toContain(KEY_S1);
  });

  test('허브가 없어도·조립이 실패해도 notifyCourseChanged 는 던지지 않고, 조립 실패는 그 자리만 건너뛴다', async () => {
    expect(() => F.notifyCourseChanged('c1')).not.toThrow();
    seats.set('dev-a', seatOf('s1', 'nope'));
    const err = vi.spyOn(log, 'error').mockImplementation(() => {});
    try {
      const { port } = await startHub();
      const a = await connect(port, 'tok-a');
      await tick();
      expect(a.courses()).toEqual([]);
      expect(a.ws.readyState).toBe(WebSocket.OPEN);
      expect(() => F.notifyCourseChanged('nope')).not.toThrow();
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });

  test('로그에는 크기만 — 비밀값(과정 env 값·학습자 키) 없음', async () => {
    setEnv('c1', { DB_URL: ENV_SECRET });
    setKey('c1', 's1', KEY_S1);
    seats.set('dev-a', seatOf('s1', 'c1'));
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((l) => vi.spyOn(log, l));
    try {
      const { port } = await startHub();
      await connect(port, 'tok-a', 'course');
      F.notifyCourseChanged('c1');
      await tick();
      const logged = JSON.stringify(spies.map((s) => s.mock.calls));
      expect(logged).toContain('course frame sent');
      expect(logged).toContain('bytes');
      expect(logged).not.toContain(ENV_SECRET);
      expect(logged).not.toContain(KEY_S1);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
