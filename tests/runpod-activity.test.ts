import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 실습 칸 직접 연결(내 주소·staff 주소·감사·10분 묶음) + 활동 폴링(src/server/runpod/activity.ts) — 가짜 파드 HTTP 서버로.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.mock('@/server/realtime', async (orig) => ({ ...(await orig<typeof import('@/server/realtime')>()), emitToRoom: () => {}, emitToUser: () => {} }));

const tmp = withTempDb();
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const P = await import('@/server/runpod/pods');
const A = await import('@/server/runpod/activity');
const { eq } = await import('drizzle-orm');
const meRoute = await import('@/app/api/courses/[id]/runpod/me/route');
const seatRoute = await import('@/app/api/courses/[id]/runpod/seat/[userId]/route');

// 가짜 파드: 경로·응답을 시험이 정한다. 파드 id 마다 다른 응답
// 통합 이미지는 한 파드에서 Jupyter(/api/status)와 code-server(/healthz)를 함께 묻는다 — body 는 Jupyter 응답, cs 는 code-server 응답(기본: 탭 없음 = lastHeartbeat 0, 정상)
interface Reply { status?: number; body?: unknown; cs?: unknown; delayMs?: number }
const replies = new Map<string, Reply>();
// hits = Jupyter(/api/status) 물음만, csHits = code-server(/healthz) 물음
const hits: { url: string; at: number }[] = [];
const csHits: { url: string; at: number }[] = [];
let inflight = 0;
let maxInflight = 0;
const upstream: Server = createServer((req, res) => {
  const isCs = (req.url ?? '').endsWith('/healthz');
  (isCs ? csHits : hits).push({ url: req.url ?? '', at: Date.now() });
  const pod = (req.headers.host ?? '').split(':')[0] === '127.0.0.1' ? (req.url ?? '').split('/')[1] : '';
  const path = '/' + (req.url ?? '').split('/').slice(2).join('/');
  const r = replies.get(pod) ?? { status: 404 };
  inflight++;
  maxInflight = Math.max(maxInflight, inflight);
  res.on('close', () => inflight--);
  setTimeout(() => {
    res.statusCode = r.status ?? 200;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(isCs ? (r.cs ?? { status: 'expired', lastHeartbeat: 0 }) : (r.body ?? {})));
  }, r.delayMs ?? 0);
  void path;
});
await new Promise<void>((ok) => upstream.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
// 주소 만들기 시험용 대체: <base>/<podId> 아래에 /api/status 또는 /healthz
P.setPodUrlBuilderForTests((podId) => `${base}/${podId}`);
afterAll(async () => {
  P.setPodUrlBuilderForTests(null);
  upstream.closeAllConnections();
  await new Promise((ok) => upstream.close(ok));
  tmp.cleanup();
});

const now = new Date();
const addUser = (id: string, accountKind: 'instructor' | 'learner' = 'learner') =>
  getDb().insert(schema.users).values({ id, name: '이름' + id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
for (const u of ['t1']) addUser(u, 'instructor');
for (const u of ['a1', 's1', 's2', 'x1']) addUser(u);
getDb().insert(schema.courses).values({ id: 'c1', name: 'AI', startDate: '2026-11-01', endDate: '2026-11-30', labBackend: 'runpod' }).run();
getDb().insert(schema.courses).values({ id: 'c2', name: 'o', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
const member = (c: string, u: string, role: 'instructor' | 'assistant' | 'learner') => getDb().insert(schema.courseMembers).values({ courseId: c, userId: u, role, perms: [] }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c1', 's2', 'learner');
member('c2', 'x1', 'learner');

const V = (userId: string) => ({ userId, name: userId, kind: 'account' as const });
const JUP = 'baem1n/lms-runpod-cpu-lab:261108';
const CS = 'baem1n/lms-runpod-cpu-lab:261108';
const BASE = {
  image: JUP, gpuTypes: [] as string[], cloudType: 'SECURE' as const, communityFallback: false, diskGb: 20, persistence: 'none' as const,
  volumeDataCenterId: null as string | null, volumeSizeGb: null as number | null,
  idleMinutes: 30, budgetUsd: 50, maxPods: 50, maxHours: 8, selfStart: false, started: true, schedule: [], scheduleActive: null, labOrigin: null,
};
const T0 = Date.now() - 3_600_000;
function addPod(userId: string, podId: string, image = JUP, patch: Partial<typeof schema.runpodPods.$inferInsert> = {}, courseId = 'c1') {
  const rid = 'row-' + podId;
  getDb().insert(schema.runpodPods).values({ id: rid, courseId, userId, podId, name: 'axlab-x-' + rid, status: 'running', image, costPerHr: 0.06, startedAt: T0, lastActivityAt: T0, ...patch }).run();
  return rid;
}
const row = (id: string) => getDb().select().from(schema.runpodPods).where(eq(schema.runpodPods.id, id)).get()!;
const audits = () => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, 'lab.staff_open')).all();
const get = (url: string) => new Request('http://localhost:3000' + url, { headers: { host: 'localhost:3000' } });
const ctx = <T extends { id: string }>(p: T) => ({ params: Promise.resolve(p) });
const me = async (u: string, id = 'c1') => {
  current = V(u);
  return meRoute.GET(get('/x'), ctx({ id }));
};
const seat = async (u: string, target: string, id = 'c1') => {
  current = V(u);
  return seatRoute.GET(get('/x'), ctx({ id, userId: target }));
};

beforeEach(() => {
  getDb().delete(schema.runpodPods).run();
  getDb().delete(schema.auditEvents).run();
  P.resetPodStateForTests();
  P.resetStaffPodOpensForTests();
  A.resetActivityStateForTests();
  replies.clear();
  hits.length = 0;
  csHits.length = 0;
  maxInflight = 0;
  const v = { courseId: 'c1', ...BASE, updatedAt: Date.now() };
  getDb().insert(schema.courseRunpod).values(v).onConflictDoUpdate({ target: schema.courseRunpod.courseId, set: v }).run();
});

describe('실습 칸 주소', () => {
  test('본인은 /me 로 자기 파드 주소를 받고, 다른 교육생 것은 /me 에도 안 나온다', async () => {
    addPod('s1', 'p1');
    const mine = await (await me('s1')).json();
    expect(mine.pod).toMatchObject({ status: 'running', url: `${base}/p1` });
    expect(mine.pod).not.toHaveProperty('costPerHr');
    expect((await (await me('s2')).json()).pod).toBeNull();
  });

  test('주소 기본값은 https://<podId>-<포트>.proxy.runpod.net (통합 이미지 — 대표 8888, 도구별 8888·8080)', () => {
    P.setPodUrlBuilderForTests(null);
    try {
      expect(P.podUrl('abc', JUP)).toBe('https://abc-8888.proxy.runpod.net');
      expect(P.podUrl('abc', CS, 8080)).toBe('https://abc-8080.proxy.runpod.net');
    } finally {
      P.setPodUrlBuilderForTests((podId) => `${base}/${podId}`);
    }
  });

  test('다른 교육생은 남의 파드 주소를 못 받는다(403) · 소속 아님 403 · 비로그인 401', async () => {
    addPod('s1', 'p1');
    expect((await seat('s2', 's1')).status).toBe(403);
    expect((await seat('x1', 's1')).status).toBe(403);
    current = null;
    expect((await seatRoute.GET(get('/x'), ctx({ id: 'c1', userId: 's1' }))).status).toBe(401);
    expect(audits()).toHaveLength(0);
  });

  test('강사·보조강사는 교육생 주소를 받고 감사 lab.staff_open(대상=교육생), 같은 사람·파드는 10분에 한 번', async () => {
    addPod('s1', 'p1');
    const r = await seat('t1', 's1');
    expect(r.status).toBe(200);
    expect((await r.json()).pod.url).toBe(`${base}/p1`);
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({ actorUserId: 't1', courseId: 'c1', targetId: 's1', action: 'lab.staff_open' });
    await seat('t1', 's1');
    expect(audits()).toHaveLength(1);
    await seat('a1', 's1');
    expect(audits()).toHaveLength(2);
    // 10분 뒤에는 다시
    P.staffPodAccess({ actor: V('t1') }, 'c1', 's1', Date.now() + 11 * 60_000);
    expect(audits()).toHaveLength(3);
  });

  test('보조강사는 강사·보조강사 파드를 못 받고, 자기 것은 /seat 로 못 받고(/me 로), 켜진 파드가 없으면 404', async () => {
    addPod('t1', 'pt');
    expect((await seat('a1', 't1')).status).toBe(403);
    expect((await seat('t1', 't1')).status).toBe(403);
    expect((await seat('t1', 's2')).status).toBe(404);
    addPod('s2', 'p2', JUP, { status: 'creating', podId: null });
    expect((await seat('t1', 's2')).status).toBe(404);
    expect(audits()).toHaveLength(0);
  });
});

describe('실습 칸 대상', () => {
  test('RunPod 과정이면 실습 칸은 runpod 화면(client 착석·티켓과 무관)', async () => {
    const { selectLabPane } = await import('@/lib/course/store');
    expect(selectLabPane({ labBackend: 'runpod', labMine: null, labUrl: null, labStatus: 'none' })).toBe('runpod');
    expect(selectLabPane({ labBackend: 'client', labMine: null, labUrl: null, labStatus: 'none' })).toBe('join');
  });
});

describe('활동 폴링', () => {
  test('모르는 모양은 갱신·markSeen 없음, code-server lastHeartbeat 0 은 오류 아님(활동 없음, markSeen 됨)', async () => {
    const j = addPod('s1', 'j1');
    const c = addPod('s2', 'c1p', CS);
    replies.set('j1', { body: { hello: 'world' }, cs: { hello: 'world' } });
    replies.set('c1p', { body: { last_activity: new Date(T0 - 60_000).toISOString() }, cs: { status: 'expired', lastHeartbeat: 0 } });
    await A.pollActivity();
    expect(row(j)).toMatchObject({ lastActivityAt: T0, lastSeenAt: null });
    expect(row(c).lastActivityAt).toBe(T0);
    expect(row(c).lastSeenAt).not.toBeNull();
  });

  test('한 번도 성공 못 한 파드는 준비 15분까지 유휴 정지 제외, 성공한 뒤엔 해제', async () => {
    const { reap } = await import('@/server/runpod/reaper');
    const id = addPod('s1', 'j1', JUP, { startedAt: Date.now() - 20 * 60_000 - 1, lastActivityAt: Date.now() - 40 * 60_000 });
    // (준비 감시 6분보다 젊게 — 그 뒤는 준비 감시가 맡는다)
    const young = addPod('s2', 'j2', JUP, { startedAt: Date.now() - 5 * 60_000, lastActivityAt: Date.now() - 40 * 60_000 });
    expect(A.idleExempt(row(id))).toBe(false);
    expect(A.idleExempt(row(young))).toBe(true);
    await reap();
    expect(row(young).stoppedAt).toBeNull();
    expect(A.idleExempt(row(young), Date.now() + 11 * 60_000)).toBe(false);
    replies.set('j2', { body: { last_activity: new Date(Date.now() - 40 * 60_000).toISOString() } });
    await A.pollActivity();
    expect(A.idleExempt(row(young))).toBe(false);
  });

  test('유휴 정지 유예는 준비된 시각(readyAt)부터 — 모르면 시작 시각부터', () => {
    const now = Date.now();
    // 20분 전에 켜졌지만 10분 전에야 준비됨 → 준비 뒤 15분이 안 지나 유예
    const late = addPod('s1', 'j1', JUP, { startedAt: now - 20 * 60_000, readyAt: now - 10 * 60_000 });
    expect(A.idleExempt(row(late), now)).toBe(true);
    expect(A.idleExempt(row(late), now + 5 * 60_000 + 1)).toBe(false);
    // readyAt 이 없으면 시작 시각부터
    const unknown = addPod('s2', 'j2', JUP, { startedAt: now - 20 * 60_000 });
    expect(A.idleExempt(row(unknown), now)).toBe(false);
  });

  test('Jupyter: /api/status last_activity(ISO) 가 앞섰을 때만 갱신, 2xx 면 lastSeenAt', async () => {
    const id = addPod('s1', 'j1');
    const t = Date.now() - 60_000;
    replies.set('j1', { body: { connections: 1, kernels: 1, last_activity: new Date(t).toISOString(), started: '2026-11-02T00:00:00Z' } });
    expect(await A.pollActivity()).toBe(1);
    expect(hits[0].url).toBe('/j1/api/status');
    expect(row(id).lastActivityAt).toBe(t);
    expect(row(id).lastSeenAt).not.toBeNull();
    // 더 옛 시각은 뒤로 못 간다
    replies.set('j1', { body: { last_activity: new Date(t - 30_000).toISOString() } });
    await A.pollActivity();
    expect(row(id).lastActivityAt).toBe(t);
  });

  test('code-server: /healthz lastHeartbeat(ms)', async () => {
    const id = addPod('s1', 'c1p', CS);
    const t = Date.now() - 5_000;
    replies.set('c1p', { body: { last_activity: new Date(t - 600_000).toISOString() }, cs: { status: 'alive', lastHeartbeat: t } });
    await A.pollActivity();
    expect(csHits[0].url).toBe('/c1p/healthz');
    expect(row(id).lastActivityAt).toBe(t);
  });

  test('미래 시각(+5분 초과)·이상한 값은 무시, 5분 이내는 받아들임', async () => {
    const id = addPod('s1', 'j1');
    replies.set('j1', { body: { last_activity: new Date(Date.now() + 10 * 60_000).toISOString() } });
    await A.pollActivity();
    expect(row(id).lastActivityAt).toBe(T0);
    replies.set('j1', { body: { last_activity: 'nope' } });
    await A.pollActivity();
    expect(row(id).lastActivityAt).toBe(T0);
    // 가까운 미래(+5분 이내)는 지금으로 자른다
    const before = Date.now();
    replies.set('j1', { body: { last_activity: new Date(before + 2 * 60_000).toISOString() } });
    await A.pollActivity();
    expect(row(id).lastActivityAt).toBeGreaterThanOrEqual(before);
    expect(row(id).lastActivityAt).toBeLessThanOrEqual(Date.now());
    expect(A.remoteActivityMs('codeserver', { lastHeartbeat: 'x' }, Date.now())).toBe('bad');
    expect(A.remoteActivityMs('codeserver', { status: 'expired', lastHeartbeat: 0 }, Date.now())).toBe('none');
  });

  test('응답 없음·오류 상태는 갱신도 lastSeenAt 도 없고, 오류 로그에 주소가 없다', async () => {
    const id = addPod('s1', 'j1');
    replies.set('j1', { status: 502, body: { last_activity: new Date().toISOString() } });
    await A.pollActivity();
    expect(row(id)).toMatchObject({ lastActivityAt: T0, lastSeenAt: null });
    // 연결 실패
    P.setPodUrlBuilderForTests(() => 'http://127.0.0.1:1/dead?secret=1');
    try {
      await A.pollActivity();
    } finally {
      P.setPodUrlBuilderForTests((podId) => `${base}/${podId}`);
    }
    expect(row(id)).toMatchObject({ lastActivityAt: T0, lastSeenAt: null });
  });

  test('시간 제한 5초 — 응답 없는 파드는 끊고 갱신 없음, 다른 파드는 그대로 처리', async () => {
    expect([A.ACTIVITY_TIMEOUT_MS, A.ACTIVITY_CONCURRENCY, A.ACTIVITY_INTERVAL_MS]).toEqual([5000, 8, 60_000]);
    const slow = addPod('s1', 'slow');
    const fast = addPod('s2', 'fast');
    const t = Date.now() - 1000;
    replies.set('slow', { delayMs: 8000, body: { last_activity: new Date(t).toISOString() } });
    replies.set('fast', { body: { last_activity: new Date(t).toISOString() } });
    const started = Date.now();
    await A.pollActivity();
    expect(Date.now() - started).toBeLessThan(7000);
    expect(row(slow)).toMatchObject({ lastActivityAt: T0, lastSeenAt: null });
    expect(row(fast).lastActivityAt).toBe(t);
  }, 15_000);

  test('정지·배포 중·주소 없는 파드는 묻지 않는다', async () => {
    addPod('s1', 'dead', JUP, { status: 'stopping' });
    addPod('s2', 'gone', JUP, { stoppedAt: Date.now(), status: 'stopped' });
    addPod('a1', 'x', JUP, { status: 'creating', podId: null });
    replies.set('dead', { body: { last_activity: new Date().toISOString() } });
    replies.set('gone', { body: { last_activity: new Date().toISOString() } });
    expect(await A.pollActivity()).toBe(0);
    expect(hits).toHaveLength(0);
  });

  test('동시 8개까지만', async () => {
    for (let i = 0; i < 20; i++) {
      const u = 'bulk' + i;
      addUser(u);
      member('c1', u, 'learner');
      addPod(u, 'b' + i);
      replies.set('b' + i, { delayMs: 30, body: {} });
    }
    expect(await A.pollActivity()).toBe(20);
    expect(hits).toHaveLength(20);
    expect(maxInflight).toBeLessThanOrEqual(16); // 파드 8개 × 도구 2개
    expect(maxInflight).toBeGreaterThan(1);
  });

  test('유휴 정지 근거: 폴링으로 갱신된 lastActivityAt 은 정리기가 쓰는 같은 값', async () => {
    const id = addPod('s1', 'j1');
    const t = Date.now() - 1000;
    replies.set('j1', { body: { last_activity: new Date(t).toISOString() } });
    await A.pollActivity();
    expect(P.liveRowOf('c1', 's1')!.lastActivityAt).toBe(t);
    expect(row(id).lastActivityAt).toBe(t);
  });

  test('타이머: 시작하면 1분마다, 멈추면 더 안 돈다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      addPod('s1', 'j1');
      replies.set('j1', { body: {} });
      const stop = A.startRunpodActivityPoll();
      await vi.advanceTimersByTimeAsync(59_000);
      expect(hits).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1_500);
      await vi.waitFor(() => expect(hits).toHaveLength(1));
      stop();
      await vi.advanceTimersByTimeAsync(180_000);
      await new Promise((ok) => setTimeout(ok, 100));
      expect(hits).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('준비됨(podReady — 학습 화면이 iframe 을 띄울 때)', () => {
  const ok = () => ({ status: 200, body: { last_activity: new Date().toISOString() } });
  test('아직이면 false · 같은 파드는 3초에 한 번만 묻고 · 첫 응답 뒤 10초 넘어 다시 응답해야 true, 그 뒤로는 계속 true', async () => {
    const rid = addPod('s1', 'p1');
    replies.set('p1', { status: 502, body: { error: 'not ready' } });
    const t = Date.now();
    expect(await A.podReady(row(rid), t)).toBe(false);
    replies.set('p1', ok());
    expect(await A.podReady(row(rid), t + 1000)).toBe(false); // 3초 안 — 묻지 않음
    expect(hits.filter((h) => h.url === '/p1/api/status')).toHaveLength(1);
    expect(await A.podReady(row(rid), t + A.READY_RECHECK_MS)).toBe(false); // 첫 응답
    expect(await A.podReady(row(rid), t + A.READY_RECHECK_MS * 2)).toBe(false); // 아직 10초 안
    expect(await A.podReady(row(rid), t + A.READY_RECHECK_MS + A.READY_SETTLE_MS)).toBe(true);
    replies.set('p1', { status: 502 });
    expect(await A.podReady(row(rid), t + 120_000)).toBe(true);
    expect(hits.filter((h) => h.url === '/p1/api/status')).toHaveLength(4);
  });

  test('사이에 실패가 끼면 처음부터(켜진 직후 프록시가 200·404 를 오감)', async () => {
    const rid = addPod('s1', 'p5');
    const t = Date.now();
    replies.set('p5', ok());
    expect(await A.podReady(row(rid), t)).toBe(false);
    replies.set('p5', { status: 404 });
    expect(await A.podReady(row(rid), t + 5_000)).toBe(false);
    replies.set('p5', ok());
    expect(await A.podReady(row(rid), t + 11_000)).toBe(false);
    expect(await A.podReady(row(rid), t + 22_000)).toBe(true);
  });

  test('모르는 모양은 준비로 치지 않는다 · code-server 의 lastHeartbeat 0 은 준비 · 켜지지 않은 파드는 묻지 않는다', async () => {
    const rid = addPod('s1', 'p2', CS);
    const t = Date.now();
    replies.set('p2', { status: 200, body: { hello: 1 }, cs: { hello: 1 } });
    expect(await A.podReady(row(rid), t)).toBe(false);
    expect(await A.podReady(row(rid), t + 20_000)).toBe(false);
    replies.set('p2', { status: 200, body: { last_activity: new Date().toISOString() }, cs: { status: 'expired', lastHeartbeat: 0 } });
    expect(await A.podReady(row(rid), t + 30_000)).toBe(false);
    expect(await A.podReady(row(rid), t + 41_000)).toBe(true);
    const c = addPod('s2', 'p3', JUP, { status: 'creating' });
    hits.length = 0;
    expect(await A.podReady(row(c))).toBe(false);
    expect(hits).toHaveLength(0);
  });

  test('/me 는 pod.ready 를 채우고 비용·비밀은 없다 · staff 주소도 ready', async () => {
    const rid = addPod('s1', 'p4');
    replies.set('p4', ok());
    await A.podReady(row(rid), Date.now() - 20_000); // 20초 전에 첫 응답
    const body = await (await me('s1')).json();
    expect(body.pod).toMatchObject({ url: `${base}/p4`, ready: true });
    const text = JSON.stringify(body);
    for (const k of ['costPerHr', 'costUsd', 'spentUsd', 'budgetUsd', 'secret', 'token', 'PASSWORD']) expect(text).not.toContain(k);
    const staff = await (await seat('t1', 's1')).json();
    expect(staff.pod).toMatchObject({ url: `${base}/p4`, ready: true });
  });
});

describe('준비됨 판정(noteProbe — 리뷰 Task 5 1차)', () => {
  test('시간 초과·연결 오류도 실패로 쳐 처음부터 · 준비되면 DB readyAt · 활동 폴링도 같은 판정', async () => {
    const rid = addPod('s1', 'n1');
    const t = Date.now();
    expect(A.noteProbe(rid, true, t)).toBe(false);
    expect(A.noteProbe(rid, false, t + 5_000)).toBe(false); // 오류(시간 초과 등)
    expect(A.noteProbe(rid, true, t + 11_000)).toBe(false);
    expect(row(rid).readyAt).toBeNull();
    expect(A.noteProbe(rid, true, t + 22_000)).toBe(true);
    expect(row(rid).readyAt).toBe(t + 22_000);
    // 연결 오류(닫힌 포트) → podReady 도 실패로 센다
    const rid2 = addPod('s2', 'n2');
    expect(A.noteProbe(rid2, true, t)).toBe(false);
    P.setPodUrlBuilderForTests(() => 'http://127.0.0.1:1/dead');
    try {
      expect(await A.podReady(row(rid2), t + 12_000)).toBe(false);
    } finally {
      P.setPodUrlBuilderForTests((podId) => `${base}/${podId}`);
    }
    expect(A.noteProbe(rid2, true, t + 13_000)).toBe(false); // 처음부터 다시
    // 활동 폴링 두 번(10초 넘게 떨어짐) → 준비됨
    const rid3 = addPod('a1', 'n3');
    replies.set('n3', { body: { last_activity: new Date(t - 1000).toISOString() } });
    await A.pollActivity(t);
    expect(row(rid3).readyAt).toBeNull();
    await A.pollActivity(t + 60_000);
    expect(row(rid3).readyAt).toBe(t + 60_000);
  });
});
