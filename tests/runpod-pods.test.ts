import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { startFakeRunpod, type FakeRunpod } from './helpers/fake-runpod';

// RunPod 파드 수명(src/server/runpod/pods.ts)·정리기(reaper.ts)·예약(schedule.ts) — 가짜 RunPod 로.
// 시작 전 거부·예산·동시 수·같은 사람 두 번·볼륨·GPU 재고 순회(순서·커뮤니티)·유휴/최대 수명·재시작 뒤 맞추기·비용 추정·
// 비밀 없음·모두 시작/정지·예약(놓친 시작·끝, 겹침 거부)·감사·권한.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: () => {} }));
const emits: { to: string; event: string; payload: Record<string, unknown> }[] = [];
vi.mock('@/server/realtime', async (orig) => ({
  ...(await orig<typeof import('@/server/realtime')>()),
  emitToRoom: (room: string, event: string, payload: Record<string, unknown>) => emits.push({ to: room, event, payload }),
  emitToUser: (user: string, event: string, payload: Record<string, unknown>) => emits.push({ to: 'user:' + user, event, payload }),
}));

const tmp = withTempDb();
const KEY = 'rpa_' + 'PODSKEY0123456789ABCDEFGHIJKLMNOP';
const LEARNER_KEY = 'sk-or-v1-' + 'learnerkeyvalue0123456789abcdef';
const ORIGIN = 'http://192.168.0.145:3000';
let fake: FakeRunpod;
beforeAll(async () => {
  fake = await startFakeRunpod(KEY);
});
afterAll(async () => {
  await fake.close();
  delete process.env.AXLAB_RUNPOD_API;
  tmp.cleanup();
});

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const P = await import('@/server/runpod/pods');
const R = await import('@/server/runpod/reaper');
const SC = await import('@/server/runpod/schedule');
const BK = await import('@/server/runpod/bulk');
const RK = await import('@/server/runpod/keys');
const { seal } = await import('@/server/secrets');
const { CourseError } = await import('@/server/courses');
const { isReservedEnv } = await import('@/lib/course/env');
const { parseKst } = await import('@/lib/time');
const { eq } = await import('drizzle-orm');
const openRoute = await import('@/app/api/courses/[id]/runpod/open/route');
const podsRoute = await import('@/app/api/courses/[id]/runpod/pods/route');
const meRoute = await import('@/app/api/courses/[id]/runpod/me/route');
const startAllRoute = await import('@/app/api/courses/[id]/runpod/start-all/route');
const stopAllRoute = await import('@/app/api/courses/[id]/runpod/stop-all/route');
const scheduleRoute = await import('@/app/api/courses/[id]/runpod/schedule/route');
const stopRoute = await import('@/app/api/courses/[id]/runpod/stop/route');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner' = 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
const member = (courseId: string, userId: string, role: 'instructor' | 'assistant' | 'learner') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
addUser('t1', '김강사', 'instructor');
addUser('a1', '보조');
for (const s of ['s1', 's2', 's3', 'x1']) addUser(s, '학생' + s);
getDb().insert(schema.courses).values({ id: 'c1', name: 'AI', startDate: '2026-11-01', endDate: '2026-11-30', labBackend: 'runpod' }).run();
getDb().insert(schema.courses).values({ id: 'c2', name: 'other', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c1', 's2', 'learner');
member('c1', 's3', 'learner');
member('c2', 'x1', 'learner');

const V = (userId: string) => ({ userId, name: userId, kind: 'account' as const });
const T1 = V('t1');
const A1 = V('a1');
const S1 = V('s1');
const S2 = V('s2');
const X1 = V('x1');
const CPU = 'baem1n/lms-runpod-cpu-lab:261108';
const GPU = 'baem1n/lms-runpod-gpu-lab:261108';
const A40 = 'NVIDIA A40';
const RTX = 'NVIDIA GeForce RTX 4090';

const BASE = {
  image: CPU, gpuTypes: [] as string[], cloudType: 'SECURE' as const, communityFallback: false, diskGb: 20, persistence: 'none' as const,
  volumeDataCenterId: null as string | null, volumeSizeGb: null as number | null,
  idleMinutes: 30, budgetUsd: 50, maxPods: 50, maxHours: 8, selfStart: false, started: false, schedule: [], scheduleActive: null, labOrigin: null,
};
function setRunpod(patch: Partial<typeof schema.courseRunpod.$inferInsert> = {}) {
  const v = { courseId: 'c1', ...BASE, ...patch, updatedAt: Date.now() };
  getDb().insert(schema.courseRunpod).values(v).onConflictDoUpdate({ target: schema.courseRunpod.courseId, set: v }).run();
}

const err = async (fn: () => unknown): Promise<{ status: number; message: string } | 'ok'> => {
  try {
    await fn();
    return 'ok';
  } catch (e) {
    if (e instanceof CourseError) return { status: e.status, message: e.message };
    throw e;
  }
};
const statusOf = async (fn: () => unknown) => {
  const r = await err(fn);
  return r === 'ok' ? 'ok' : r.status;
};
const audits = (action: string) => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const rows = () => getDb().select().from(schema.runpodPods).all();
const live = () => rows().filter((r) => r.stoppedAt === null);
const deploys = () => fake.calls.filter((c) => c.method === 'POST' && c.path === '/v2/pods');
const gpuOf = (b: Record<string, unknown> | null) => (b?.gpu as { id: string } | undefined)?.id;
const noStock = { status: 400, body: { title: 'Bad Request', status: 400, detail: 'There are no longer any instances available with the requested specifications. Please refresh and try again.' } };
const req = (url: string, init: RequestInit = {}) => new Request('http://localhost:3000' + url, { ...init, headers: { host: 'localhost:3000', ...(init.headers ?? {}) } });
const ctx = (id = 'c1') => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  await RK.saveRunpodKey(T1, 'c1', KEY);
});

beforeEach(() => {
  fake.reset();
  emits.length = 0;
  P.resetPodStateForTests();
  BK.resetBulkForTests();
  SC.resetScheduleForTests();
  getDb().delete(schema.runpodPods).run();
  getDb().delete(schema.runpodVolumes).run();
  getDb().delete(schema.runpodOrphanVolumes).run();
  getDb().delete(schema.auditEvents).run();
  getDb().delete(schema.courseEnv).run();
  getDb().delete(schema.learnerKeys).run();
  setRunpod({ started: true });
  delete process.env.AXLAB_PUBLIC_URL;
});

describe('예약 env 이름', () => {
  test('이미지 예약 이름(WS_*·LMS_*·JUPYTER_*·RUNPOD_*·PASSWORD·HASHED_PASSWORD·CS_TRUSTED_ORIGINS)은 과정 env 로 못 정한다', () => {
    for (const n of ['WS_SHARED_URL', 'LMS_ORIGIN', 'JUPYTER_TOKEN', 'RUNPOD_POD_ID', 'PASSWORD', 'HASHED_PASSWORD', 'CS_TRUSTED_ORIGINS']) expect(isReservedEnv(n)).toBe(true);
    expect(isReservedEnv('MY_PASSWORD')).toBe(false);
  });
});

describe('열기', () => {
  test('강사 시작 전(selfStart 꺼짐) 교육생 열기는 409, staff 는 열 수 있고, selfStart 면 교육생도', async () => {
    setRunpod({ started: false });
    expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.NOT_STARTED });
    expect(deploys()).toHaveLength(0);
    expect((await P.openPod(A1, 'c1', ORIGIN)).status).toBe('running');
    setRunpod({ started: false, selfStart: true });
    expect((await P.openPod(S1, 'c1', ORIGIN)).status).toBe('running');
  });

  test('소속이 아니면 403, RunPod 과정이 아니면 409', async () => {
    expect(await statusOf(() => P.openPod(X1, 'c1', ORIGIN))).toBe(403);
    getDb().update(schema.courses).set({ labBackend: 'client' }).where(eq(schema.courses.id, 'c1')).run();
    try {
      expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.NOT_RUNPOD_COURSE });
    } finally {
      getDb().update(schema.courses).set({ labBackend: 'runpod' }).where(eq(schema.courses.id, 'c1')).run();
    }
  });

  test('CPU 파드: 이름 axlab-<서버 id>-<행 id>, env = 과정 env(예약 이름 뺌) + 학습자 키 + LMS_ORIGIN/CS_TRUSTED_ORIGINS, 토큰·비밀번호 없음', async () => {
    getDb().insert(schema.courseEnv).values([
      { courseId: 'c1', name: 'MY_VAR', valueEnc: seal('c1', 'env', 'MY_VAR', 'hello'), position: 0 },
      { courseId: 'c1', name: 'LMS_ORIGIN', valueEnc: seal('c1', 'env', 'LMS_ORIGIN', 'https://evil.example'), position: 1 },
    ]).run();
    getDb().insert(schema.learnerKeys).values({ courseId: 'c1', userId: 's1', keyEnc: seal('c1', 'learner', 's1', LEARNER_KEY), hash: 'h', last4: 'cdef', limitUsd: 1, state: 'active', issuedAt: 1 }).run();
    const pod = await P.openPod(S1, 'c1', ORIGIN);
    expect(pod).toMatchObject({ status: 'running', url: 'https://cpu1-8888.proxy.runpod.net', image: CPU, gpuType: null, cloudType: 'SECURE' });
    expect(pod).not.toHaveProperty('costPerHr');
    const [d] = deploys();
    const body = d.body!;
    const row = rows()[0];
    expect(body.name).toBe(`axlab-${P.runpodServerId()}-${row.id}`);
    expect(P.runpodServerId()).toMatch(/^[a-z0-9]{8}$/);
    expect(body).toMatchObject({ image: CPU, cpu: { id: 'cpu3c', vcpuCount: 2 }, cloud: 'SECURE', disk: 20, ports: ['8888/http', '8080/http'] });
    const env = body.env as Record<string, string>;
    expect(env).toMatchObject({ MY_VAR: 'hello', OPENROUTER_API_KEY: LEARNER_KEY, LMS_ORIGIN: ORIGIN, CS_TRUSTED_ORIGINS: ORIGIN });
    for (const k of ['JUPYTER_TOKEN', 'PASSWORD', 'HASHED_PASSWORD']) expect(env).not.toHaveProperty(k);
    expect(row).toMatchObject({ courseId: 'c1', userId: 's1', podId: 'cpu1', status: 'running', costPerHr: 0.06, cloudType: 'SECURE' });
    expect(audits('runpod.pod_open')).toHaveLength(1);
    expect(audits('runpod.pod_open')[0].meta).not.toContain(LEARNER_KEY);
    expect(emits.some((e) => e.to === 'seats:c1' && e.event === 'runpod:update')).toBe(true);
    const mine = emits.filter((e) => e.to === 'user:s1' && e.event === 'runpod:mine');
    expect(mine.at(-1)!.payload.pod).toMatchObject({ status: 'running' });
    expect(JSON.stringify(mine)).not.toContain('costPerHr');
  });

  test('출처 형식: 경로·와일드카드·사용자 정보 거부, AXLAB_PUBLIC_URL 이 있으면 그것', async () => {
    for (const bad of ['https://a.example/path', '*', 'https://*.example', 'https://u:p@a.example', 'ftp://a.example', '', null]) {
      expect(await err(() => P.openPod(S1, 'c1', bad))).toEqual({ status: 400, message: P.BAD_ORIGIN });
    }
    expect(P.podOrigin('https://LMS.example.com:8443')).toBe('https://lms.example.com:8443');
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com/';
    expect(P.openOrigin(req('/x', { headers: { origin: 'http://other' } }))).toBe('https://lms.example.com');
    delete process.env.AXLAB_PUBLIC_URL;
    expect(P.openOrigin(req('/x', { headers: { origin: ORIGIN } }))).toBe(ORIGIN);
  });

  test('같은 사람이 두 번 열면(동시에도) 같은 파드 — RunPod 생성은 한 번', async () => {
    const [a, b] = await Promise.all([P.openPod(S1, 'c1', ORIGIN), P.openPod(S1, 'c1', ORIGIN)]);
    expect(a.id).toBe(b.id);
    const c = await P.openPod(S1, 'c1', ORIGIN);
    expect(c.id).toBe(a.id);
    expect(deploys()).toHaveLength(1);
  });

  test('예산 초과: 거부 + 감사 runpod.budget_block + 강사 알림(10분에 한 번)', async () => {
    const h = 3_600_000;
    getDb().insert(schema.runpodPods).values({ courseId: 'c1', userId: 's2', podId: 'old', name: 'axlab-old', status: 'stopped', image: CPU, costPerHr: 10, startedAt: Date.now() - 6 * h, lastActivityAt: 0, stoppedAt: Date.now() }).run();
    expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.BUDGET_EXCEEDED });
    expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.BUDGET_EXCEEDED });
    expect(deploys()).toHaveLength(0);
    expect(audits('runpod.budget_block')).toHaveLength(1);
    expect(emits.filter((e) => e.to === 'seats:c1' && e.event === 'runpod:alert' && e.payload.kind === 'budget')).toHaveLength(1);
    // 예산을 올리면 열린다
    setRunpod({ started: true, budgetUsd: 100 });
    expect((await P.openPod(S1, 'c1', ORIGIN)).status).toBe('running');
  });

  test('동시 파드 수 상한', async () => {
    setRunpod({ started: true, maxPods: 1 });
    await P.openPod(S1, 'c1', ORIGIN);
    expect(await err(() => P.openPod(S2, 'c1', ORIGIN))).toEqual({ status: 409, message: P.TOO_MANY_PODS });
  });

  test('응답·DB·감사에 RunPod 키가 없다', async () => {
    const pod = await P.openPod(S1, 'c1', ORIGIN);
    expect(JSON.stringify(pod)).not.toContain(KEY);
    expect(JSON.stringify(rows())).not.toContain(KEY);
    expect(JSON.stringify(getDb().select().from(schema.auditEvents).all())).not.toContain(KEY);
    expect(fake.calls.every((c) => !c.url.includes(KEY) && c.auth === `Bearer ${KEY}`)).toBe(true);
  });
});

describe('GPU 재고 순회', () => {
  const stockFor = (ok: (input: Record<string, unknown>) => boolean) => {
    fake.deploy = (b) => (ok({ gpuTypeId: gpuOf(b), cloudType: b.cloud }) ? undefined : noStock);
  };
  const tried = () => deploys().map((c) => `${gpuOf(c.body)}|${c.body!.cloud}`);

  test('설정 순서대로, 재고 없음이면 다음 GPU — 쓴 GPU·클라우드를 기록', async () => {
    setRunpod({ started: true, image: GPU, gpuTypes: [A40, RTX], diskGb: 40 });
    stockFor((i) => i.gpuTypeId === RTX);
    const pod = await P.openPod(S1, 'c1', ORIGIN);
    expect(tried()).toEqual([`${A40}|SECURE`, `${RTX}|SECURE`]);
    expect(deploys()[1].body).toMatchObject({ gpu: { id: RTX, count: 1, minCudaVersion: '12.8' }, disk: 40, ports: ['8888/http', '8080/http'] });
    expect(deploys()[1].body).not.toHaveProperty('mounts');
    expect(pod).toMatchObject({ gpuType: RTX, cloudType: 'SECURE' });
    expect(rows()[0]).toMatchObject({ gpuType: RTX, cloudType: 'SECURE', costPerHr: 0.69 });
  });

  test('커뮤니티도 시도: 보안 클라우드 전부 재고 없음 → 같은 순서로 커뮤니티', async () => {
    setRunpod({ started: true, image: GPU, gpuTypes: [A40, RTX], diskGb: 40, communityFallback: true });
    stockFor((i) => i.cloudType === 'COMMUNITY' && i.gpuTypeId === A40);
    const pod = await P.openPod(S1, 'c1', ORIGIN);
    expect(tried()).toEqual([`${A40}|SECURE`, `${RTX}|SECURE`, `${A40}|COMMUNITY`]);
    expect(pod).toMatchObject({ gpuType: A40, cloudType: 'COMMUNITY' });
    expect(audits('runpod.pod_open')[0].meta).toContain('COMMUNITY');
  });

  test('모두 재고 없음: 시도한 것을 적은 한국어 오류, 행은 실패로 닫힘', async () => {
    setRunpod({ started: true, image: GPU, gpuTypes: [A40, RTX], diskGb: 40, communityFallback: true });
    stockFor(() => false);
    const r = await err(() => P.openPod(S1, 'c1', ORIGIN));
    expect(r).toMatchObject({ status: 409 });
    const msg = (r as { message: string }).message;
    expect(msg).toContain('지금 쓸 수 있는 GPU 가 없어요');
    for (const t of ['A40 · 보안', 'RTX 4090 · 보안', 'A40 · 커뮤니티', 'RTX 4090 · 커뮤니티']) expect(msg).toContain(t);
    expect(tried()).toHaveLength(4);
    expect(live()).toHaveLength(0);
    expect(rows()[0].status).toBe('failed');
  });

  test('재고 없음이 아닌 오류(키·한도)는 다음 GPU 로 넘어가지 않는다', async () => {
    setRunpod({ started: true, image: GPU, gpuTypes: [A40, RTX], diskGb: 40 });
    fake.deploy = () => ({ status: 400, body: { detail: 'Insufficient funds — please add credits' } });
    expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.RUNPOD_QUOTA });
    expect(deploys()).toHaveLength(1);
    fake.reset();
    P.resetPodStateForTests();
    fake.deploy = () => ({ status: 401, body: { detail: 'Subject token is invalid or expired' } });
    expect(await err(() => P.openPod(S2, 'c1', ORIGIN))).toEqual({ status: 409, message: RK.BAD_RUNPOD_KEY });
    expect(deploys()).toHaveLength(1);
  });

  test('CPU 는 보안 클라우드 한 번(커뮤니티로 넘어가지 않음)', () => {
    expect(P.deployAttempts({ gpuTypes: [], cloudType: 'SECURE', communityFallback: true }, false)).toEqual([{ cloudType: 'SECURE' }]);
    expect(P.deployAttempts({ gpuTypes: [A40], cloudType: 'COMMUNITY', communityFallback: true }, true)).toEqual([{ gpuTypeId: A40, cloudType: 'COMMUNITY' }]);
  });
});

describe('네트워크 볼륨', () => {
  test('첫 열기에 교육생 볼륨을 만들고, 다시 열면 같은 볼륨·같은 데이터센터(설정이 바뀌어도)', async () => {
    setRunpod({ started: true, persistence: 'volume', volumeDataCenterId: 'EU-RO-1', volumeSizeGb: 10 });
    await P.openPod(S1, 'c1', ORIGIN);
    const vols = fake.calls.filter((c) => c.method === 'POST' && c.path === '/v2/network-volumes');
    expect(vols).toHaveLength(1);
    expect(vols[0].body).toMatchObject({ size: 10, dataCenter: 'EU-RO-1' });
    expect(String(vols[0].body!.name)).toMatch(new RegExp(`^axlab-${P.runpodServerId()}-vol-[0-9a-f]{12}$`));
    const volId = getDb().select().from(schema.runpodVolumes).get()!.volumeId;
    expect(deploys()[0].body).toMatchObject({ mounts: { network: [{ volumeId: volId, path: '/workspace' }] }, dataCenterIds: ['EU-RO-1'] });
    await P.stopPod(S1, 'c1');
    setRunpod({ started: true, persistence: 'volume', volumeDataCenterId: 'US-KS-2', volumeSizeGb: 10 });
    await P.openPod(S1, 'c1', ORIGIN);
    expect(fake.calls.filter((c) => c.method === 'POST' && c.path === '/v2/network-volumes')).toHaveLength(1);
    expect(deploys()[1].body).toMatchObject({ mounts: { network: [{ volumeId: volId, path: '/workspace' }] }, dataCenterIds: ['EU-RO-1'] });
    expect(live()[0].volumeId).toBe(volId);
  });

  test('GPU + 볼륨: 그 데이터센터 보안 클라우드에서만 순회(커뮤니티 넘어가기 켜도 안 함), 모두 재고 없음이면 데이터센터 안내', async () => {
    setRunpod({ started: true, image: GPU, gpuTypes: [A40, RTX], diskGb: 40, persistence: 'volume', volumeDataCenterId: 'EU-RO-1', volumeSizeGb: 10, communityFallback: true });
    fake.deploy = () => noStock;
    const r = await err(() => P.openPod(S1, 'c1', ORIGIN));
    expect((r as { message: string }).message).toBe('작업이 보관된 데이터센터(EU-RO-1)에 지금 쓸 수 있는 GPU 가 없어요 (시도한 것: A40 · 보안, RTX 4090 · 보안). 잠시 뒤 다시 시도하거나 강사에게 알려 주세요');
    expect(deploys().map((c) => `${c.body!.dataCenterIds}|${c.body!.cloud}`)).toEqual(['EU-RO-1|SECURE', 'EU-RO-1|SECURE']);
    expect(P.deployAttempts({ gpuTypes: [A40], cloudType: 'COMMUNITY', communityFallback: true }, true, true)).toEqual([{ gpuTypeId: A40, cloudType: 'SECURE' }]);
    expect(JSON.parse(audits('runpod.pod_open_failed')[0].meta!)).toMatchObject({ reason: 'no_stock', tried: 2 });
  });
});

describe('정지·정리기', () => {
  test('본인 정지 = 파드 삭제, staff 는 교육생 것, 교육생은 남의 것 못 끔', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    expect(await statusOf(() => P.stopPod(S2, 'c1', 's1'))).toBe(403);
    expect(await P.stopPod(S1, 'c1')).toEqual({ status: 'stopped' });
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === '/v2/pods/cpu1')).toBe(true);
    expect(live()).toHaveLength(0);
    expect(audits('runpod.pod_stop').map((a) => JSON.parse(a.meta!).reason)).toEqual(['user']);
    await P.openPod(S2, 'c1', ORIGIN);
    expect(await P.stopPod(A1, 'c1', 's2')).toEqual({ status: 'stopped' });
    expect(await statusOf(() => P.stopPod(S1, 'c1'))).toBe(404);
  });

  test('RunPod 삭제가 실패하면 행이 켜진 채(stopping) 남고 정리기가 다시 시도한다', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    fake.rest.set('DELETE /pods/cpu1', { status: 500, body: { detail: 'boom' } });
    expect(await P.stopPod(S1, 'c1')).toEqual({ status: 'stopping' });
    expect(live()[0].status).toBe('stopping');
    expect(emits.some((e) => e.event === 'runpod:alert' && e.payload.kind === 'stop_failed')).toBe(true);
    expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.POD_STOPPING });
    fake.rest.delete('DELETE /pods/cpu1');
    await R.reap();
    expect(live()).toHaveLength(0);
    expect(audits('runpod.pod_stop')).toHaveLength(1);
  });

  test('유휴(lastActivityAt — 처음 값 = 시작) · touchActivity · 최대 수명', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r0 = live()[0];
    const t0 = r0.startedAt;
    P.markReady(r0.id, t0 + 60_000); // 웹 서버가 준비됨(준비 감시가 끼지 않게)
    expect(r0.lastActivityAt).toBe(t0);
    expect(await R.reap(t0 + 29 * 60_000)).toBe(0);
    P.touchActivity(r0.id, t0 + 20 * 60_000);
    P.touchActivity(r0.id, t0 + 5 * 60_000); // 뒤로 가지 않는다
    expect(live()[0].lastActivityAt).toBe(t0 + 20 * 60_000);
    expect(await R.reap(t0 + 31 * 60_000)).toBe(0);
    expect(await R.reap(t0 + 51 * 60_000)).toBe(1);
    expect(JSON.parse(audits('runpod.pod_stop')[0].meta!).reason).toBe('idle');

    await P.openPod(S2, 'c1', ORIGIN);
    const r1 = live()[0];
    P.markReady(r1.id, r1.startedAt + 60_000);
    P.touchActivity(r1.id, r1.startedAt + 8 * 3_600_000 - 1000);
    expect(await R.reap(r1.startedAt + 8 * 3_600_000)).toBe(1);
    expect(JSON.parse(audits('runpod.pod_stop')[1].meta!).reason).toBe('max_hours');
  });

  test('배포 결과를 모르면(연결 오류) creating 으로 남고, 재시작 뒤 reconcile 이 이름으로 붙이거나 실패로 닫는다', async () => {
    fake.rest.set('POST /pods', { status: 503, body: { detail: 'unavailable' } });
    expect(await statusOf(() => P.openPod(S1, 'c1', ORIGIN))).toBe(502);
    const r = live()[0];
    expect(r.status).toBe('creating');
    expect(await err(() => P.openPod(S1, 'c1', ORIGIN))).toEqual({ status: 409, message: P.POD_PENDING });
    // 사실은 파드가 생겼다
    fake.pods.push({ id: 'late1', name: r.name, status: 'RUNNING', cost: 0.06 });
    P.resetPodStateForTests();
    await R.reconcile(r.startedAt + P.CREATE_GRACE_MS + 1);
    expect(live()[0]).toMatchObject({ podId: 'late1', status: 'running' });

    fake.reset();
    fake.rest.set('POST /pods', { status: 503, body: { detail: 'unavailable' } });
    await err(() => P.openPod(S2, 'c1', ORIGIN));
    const r2 = live().find((x) => x.userId === 's2')!;
    await R.reconcile(r2.startedAt + 1000); // 유예 안 — 그대로
    expect(live().find((x) => x.userId === 's2')!.status).toBe('creating');
    await R.reconcile(r2.startedAt + P.CREATE_GRACE_MS + 1);
    expect(rows().find((x) => x.id === r2.id)!.status).toBe('failed');
  });

  test('재시작 뒤 reconcile: 사라진 파드는 닫고, DB 에 없는 이 서버 파드(고아)는 지우고 알림, 다른 이름은 건드리지 않음', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    await P.openPod(S2, 'c1', ORIGIN);
    const r1 = live().find((x) => x.userId === 's1')!;
    P.resetPodStateForTests();
    fake.pods = fake.pods.filter((p) => p.id !== r1.podId); // RunPod 에서 사라짐
    const prefix = P.podNamePrefix();
    // 지난번에 정지로 닫았는데 남아 있는 파드 + 기록이 아예 없는 파드 + 남의 파드
    const stoppedRow = getDb().insert(schema.runpodPods).values({ courseId: 'c1', userId: 's3', podId: 'zombie', name: prefix + 'zombie-row', status: 'stopped', image: CPU, startedAt: 1, lastActivityAt: 1, stoppedAt: 2 }).returning().get();
    fake.pods.push({ id: 'zombie', name: stoppedRow.name, status: 'RUNNING', cost: 0.06 });
    fake.pods.push({ id: 'orphan', name: prefix + 'no-such-row', status: 'RUNNING', cost: 0.06 });
    fake.pods.push({ id: 'theirs', name: 'axlab-zzzzzzzz-x', status: 'RUNNING', cost: 0.06 });
    const res = await R.reconcile(Date.now() + 120_000);
    expect(res).toEqual({ orphans: 2, closed: 1 });
    expect(rows().find((x) => x.id === r1.id)!.stoppedAt).not.toBeNull();
    expect(live().map((x) => x.userId)).toEqual(['s2']);
    expect(fake.pods.map((p) => p.id).sort()).toEqual([live()[0].podId, 'theirs'].sort());
    expect(emits.some((e) => e.event === 'runpod:alert' && e.payload.kind === 'orphan' && e.payload.userId === 's3')).toBe(true);
  });

  test('RunPod 목록이 실패하면 아무 행도 닫지 않는다', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    fake.rest.set('GET /pods', { status: 500, body: { detail: 'x' } });
    expect(await R.reconcile(Date.now() + 3_600_000)).toEqual({ orphans: 0, closed: 0 });
    expect(live()).toHaveLength(1);
  });

  test('정리기 타이머는 시작·멈춤', () => {
    // 주기 타이머(setInterval)만 가짜로 센다 — 첫 reconcile 의 fetch 가 Node 22.23+ undici 안에서 setTimeout(0)
    // (유휴 소켓 확인)을 걸어, setTimeout 까지 가짜로 세면 Node 버전에 따라 3이 된다(2026-11-02 QA).
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const stop = R.startRunpodReaper();
      expect(vi.getTimerCount()).toBe(2);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('비용 추정·목록·권한', () => {
  test('누적 추정 = 시간당 가격 × 켜진 시간(정지 포함), staff 목록에 주소 없음, 교육생은 목록 못 봄', async () => {
    const h = 3_600_000;
    const now = Date.now();
    getDb().insert(schema.runpodPods).values([
      { courseId: 'c1', userId: 's1', podId: 'p1', name: 'n1', status: 'running', image: CPU, costPerHr: 0.5, startedAt: now - 2 * h, lastActivityAt: now },
      { courseId: 'c1', userId: 's2', podId: 'p2', name: 'n2', status: 'stopped', image: CPU, costPerHr: 1, startedAt: now - 5 * h, lastActivityAt: now, stoppedAt: now - 2 * h },
    ]).run();
    expect(P.courseSpentUsd('c1', now)).toBeCloseTo(4, 5);
    const list = BK.listCoursePods(A1, 'c1');
    expect(list.spentUsd).toBeCloseTo(4, 1);
    expect(list).toMatchObject({ budgetUsd: 50, maxPods: 50, started: true });
    expect(list.pods).toHaveLength(1);
    expect(list.pods[0]).toMatchObject({ userId: 's1', userName: '학생s1', costPerHr: 0.5 });
    expect(list.pods[0].costUsd).toBeCloseTo(1, 1);
    expect(JSON.stringify(list)).not.toContain('proxy.runpod.net');
    expect(await statusOf(() => BK.listCoursePods(S1, 'c1'))).toBe(403);
    // 내 상태 — 주소 있음, 비용 없음
    const me = P.myRunpod(S1, 'c1');
    expect(me.pod).toMatchObject({ url: 'https://p1-8888.proxy.runpod.net' });
    expect(JSON.stringify(me)).not.toContain('cost');
  });

  test('라우트: 열기(Origin) · 내 상태 · 목록 권한 · 정지', async () => {
    current = S1;
    const o = await openRoute.POST(req('/api/courses/c1/runpod/open', { method: 'POST', headers: { origin: 'http://localhost:3000' } }), ctx());
    expect(o.status).toBe(200);
    expect(deploys()[0].body!.env).toMatchObject({ LMS_ORIGIN: 'http://localhost:3000' });
    const cross = await openRoute.POST(req('/api/courses/c1/runpod/open', { method: 'POST', headers: { origin: 'http://evil.example' } }), ctx());
    expect(cross.status).toBe(403);
    expect((await meRoute.GET(req('/x'), ctx())).status).toBe(200);
    expect((await podsRoute.GET(req('/x'), ctx())).status).toBe(403);
    const s = await stopRoute.POST(req('/x', { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: '{}' }), ctx());
    expect(await s.json()).toEqual({ status: 'stopped' });
    current = null;
    expect((await podsRoute.GET(req('/x'), ctx())).status).toBe(401);
  });
});

describe('실습 시작 · 모두 시작 · 모두 정지', () => {
  test('시작은 강사만(감사 runpod.start), 모두 정지는 시작을 끄고 전부 끈다 — 다시 불러도 같다', async () => {
    setRunpod({ started: false });
    expect(await statusOf(() => BK.startLab(A1, 'c1'))).toBe(403);
    expect(BK.startLab(T1, 'c1')).toEqual({ started: true });
    BK.startLab(T1, 'c1');
    expect(audits('runpod.start')).toHaveLength(1);
    expect(emits.some((e) => e.to === 'course:c1' && e.event === 'runpod:started' && e.payload.started === true)).toBe(true);
    await P.openPod(S1, 'c1', ORIGIN);
    await P.openPod(S2, 'c1', ORIGIN);
    expect(await statusOf(() => BK.stopAllPods(A1, 'c1'))).toBe(403);
    expect(await BK.stopAllPods(T1, 'c1')).toEqual({ stopped: 2, pending: 0 });
    expect(live()).toHaveLength(0);
    expect(P.myRunpod(S1, 'c1').canOpen).toBe(false);
    expect(await BK.stopAllPods(T1, 'c1')).toEqual({ stopped: 0, pending: 0 });
    expect(audits('runpod.stop_all')).toHaveLength(2);
    expect(audits('runpod.pod_stop').every((a) => JSON.parse(a.meta!).reason === 'stop_all')).toBe(true);
  });

  test('모두 시작: 교육생 모두(이미 켜진 사람은 그대로), 시작으로 바뀜, 진행은 소켓, 강사만', async () => {
    setRunpod({ started: false });
    await P.openPod(A1, 'c1', ORIGIN); // staff 파드는 대상 아님
    current = S1;
    setRunpod({ started: false, selfStart: true });
    await P.openPod(S1, 'c1', ORIGIN);
    setRunpod({ started: false });
    expect(await statusOf(() => BK.startAllPods(A1, 'c1', ORIGIN))).toBe(403);
    const { promise } = BK.startAllPods(T1, 'c1', ORIGIN);
    const done = await promise;
    expect(done.running).toBe(false);
    expect(Object.fromEntries(done.results.map((r) => [r.userId, r.result]))).toEqual({ s1: 'already_running', s2: 'started', s3: 'started' });
    expect(live().map((r) => r.userId).sort()).toEqual(['a1', 's1', 's2', 's3']);
    expect(BK.listCoursePods(T1, 'c1')).toMatchObject({ started: true, startAll: { total: 3, done: 3, running: false } });
    expect(audits('runpod.start_all')).toHaveLength(1);
    const pod = audits('runpod.pod_open').find((a) => a.targetId?.includes('s2') || a.summary.includes('미리'));
    expect(pod!.summary).toBe('교육생 실습 환경을 미리 열었어요');
    const prog = emits.filter((e) => e.event === 'runpod:start_all');
    expect(prog.length).toBeGreaterThanOrEqual(4);
    expect(prog.at(-1)!.payload).toMatchObject({ running: false, done: 3 });
    expect(getDb().select({ o: schema.courseRunpod.labOrigin }).from(schema.courseRunpod).get()!.o).toBe(ORIGIN);
  });

  test('모두 시작도 재고 순회·동시 수·예산을 그대로 — 교육생별 결과', async () => {
    setRunpod({ started: false, image: GPU, gpuTypes: [A40, RTX], diskGb: 40, maxPods: 2 });
    let n = 0;
    fake.deploy = (b) => {
      n++;
      return gpuOf(b) === A40 ? noStock : undefined;
    };
    const done = await BK.startAllPods(T1, 'c1', ORIGIN).promise;
    const res = done.results.map((r) => r.result).sort();
    expect(res).toEqual(['max_pods', 'started', 'started']);
    expect(live().every((r) => r.gpuType === RTX)).toBe(true);
    expect(n).toBe(4);
  });

  test('모두 시작 중 모두 정지: 남은 교육생은 cancelled, 만드는 중이던 파드도 끈다', async () => {
    setRunpod({ started: false });
    fake.rest.set('POST /pods', { delayMs: 150, status: 201, body: { id: 'slow1', status: 'RUNNING', cost: 0.06 } });
    const job = BK.startAllPods(T1, 'c1', ORIGIN);
    await new Promise((r) => setTimeout(r, 30));
    await BK.stopAllPods(T1, 'c1');
    const done = await job.promise;
    expect(done.results.every((r) => r.result === 'cancelled')).toBe(true);
    expect(live()).toHaveLength(0);
  });

  test('라우트: 모두 시작 202 · 모두 정지', async () => {
    current = T1;
    const r = await startAllRoute.POST(req('/x', { method: 'POST', headers: { origin: 'http://localhost:3000' } }), ctx());
    expect(r.status).toBe(202);
    expect((await r.json()).startAll).toMatchObject({ total: 3 });
    await BK.startAllIdleForTests();
    const s = await stopAllRoute.POST(req('/x', { method: 'POST', headers: { origin: 'http://localhost:3000' } }), ctx());
    expect(await s.json()).toEqual({ stopped: 3, pending: 0 });
    // 끝난 모두 시작 결과는 모두 정지와 함께 사라진다(QA 2026-11-02)
    expect(BK.startAllProgress('c1')).toBeNull();
    current = null;
  });
});

describe('예약', () => {
  const at = (s: string) => parseKst(s);
  const active = () => getDb().select({ a: schema.courseRunpod.scheduleActive, s: schema.courseRunpod.started }).from(schema.courseRunpod).get()!;

  test('검증: 끝 > 시작 · 12시간 · 20개 · 겹침(한 번↔한 번, 매주↔매주, 한 번↔매주) · 모양', () => {
    const bad = (x: unknown) => {
      try {
        // 기준 시각을 고정한다 — cleanSchedule 은 이미 끝난 '한 번' 예약을 먼저 걷어내서, 시험 데이터(2026-11-03~05)가 지난 뒤엔 겹침이 안 잡혔다.
        SC.cleanSchedule(x, Date.parse('2026-11-02T00:00:00+09:00'));
        return 'ok';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(bad([{ startAt: '2026-11-03T10:00', endAt: '2026-11-03T09:00', prewarm: false }])).toBe(SC.SCHEDULE_END_BEFORE_START);
    expect(bad([{ startAt: '2026-11-03T08:00', endAt: '2026-11-03T20:01', prewarm: false }])).toBe(SC.SCHEDULE_TOO_LONG);
    expect(bad([{ days: [1], start: '10:00', end: '09:00', prewarm: false }])).toBe(SC.SCHEDULE_END_BEFORE_START);
    expect(bad(Array.from({ length: 21 }, (_, i) => ({ startAt: `2026-12-${String(i + 1).padStart(2, '0')}T09:00`, endAt: `2026-12-${String(i + 1).padStart(2, '0')}T10:00`, prewarm: false })))).toBe(SC.SCHEDULE_TOO_MANY);
    expect(bad([{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T12:00', prewarm: false }, { startAt: '2026-11-03T11:00', endAt: '2026-11-03T13:00', prewarm: false }])).toBe(SC.SCHEDULE_OVERLAP);
    expect(bad([{ days: [1, 3], start: '09:00', end: '12:00', prewarm: false }, { days: [3], start: '11:30', end: '13:00', prewarm: false }])).toBe(SC.SCHEDULE_OVERLAP);
    // 2026-11-04 는 수요일(3)
    expect(bad([{ days: [3], start: '09:00', end: '12:00', prewarm: false }, { startAt: '2026-11-04T11:00', endAt: '2026-11-04T14:00', prewarm: true }])).toBe(SC.SCHEDULE_OVERLAP);
    expect(bad([{ days: [3], start: '09:00', end: '12:00', prewarm: false }, { startAt: '2026-11-05T11:00', endAt: '2026-11-05T14:00', prewarm: true }])).toBe('ok');
    expect(bad([{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T12:00', prewarm: false }, { startAt: '2026-11-03T12:00', endAt: '2026-11-03T13:00', prewarm: false }])).toBe('ok');
    for (const x of [null, [{}], [{ startAt: '2026-11-03 09:00', endAt: '2026-11-03T10:00' }], [{ days: [0], start: '09:00', end: '10:00' }], [{ days: [1], start: '9:00', end: '10:00' }], [{ days: [1], start: '09:00', end: '10:00', prewarm: 'yes' }]])
      expect(bad(x)).toBe(SC.BAD_SCHEDULE);
  });

  test('저장(강사만, 감사 settings_saved changed schedule) · 설정에서 읽힘 · 라우트', async () => {
    const sch = [{ days: [1, 3], start: '09:00', end: '12:00', prewarm: true }];
    expect(await statusOf(() => SC.saveSchedule(A1, 'c1', sch, ORIGIN))).toBe(403);
    expect(SC.saveSchedule(T1, 'c1', sch, ORIGIN)).toEqual({ schedule: sch });
    const { runpodSettingsFor } = await import('@/server/runpod/settings');
    expect(runpodSettingsFor('c1').schedule).toEqual(sch);
    const a = audits('runpod.settings_saved');
    expect(a).toHaveLength(1);
    expect(JSON.parse(a[0].meta!).changed).toEqual(['schedule']);
    current = T1;
    const r = await scheduleRoute.PUT(req('/x', { method: 'PUT', headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' }, body: JSON.stringify({ schedule: [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T08:00', prewarm: false }] }) }), ctx());
    expect(r.status).toBe(400);
    current = null;
  });

  test('한 번 예약(미리 열기 아님): 시작 시각에 실습 시작, 끝에 모두 정지 — 감사·알림', async () => {
    setRunpod({ started: false, schedule: [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T12:00', prewarm: false }] });
    await R.reap(at('2026-11-03T08:59'));
    expect(active()).toEqual({ a: null, s: false });
    await R.reap(at('2026-11-03T09:00'));
    expect(active()).toEqual({ a: 'o:2026-11-03T09:00', s: true });
    expect(audits('runpod.schedule_start')).toHaveLength(1);
    expect(deploys()).toHaveLength(0); // 교육생이 열 때 만든다
    await P.openPod(S1, 'c1', ORIGIN);
    await SC.scheduleTick(at('2026-11-03T10:00'));
    expect(audits('runpod.schedule_start')).toHaveLength(1); // 같은 칸은 한 번
    await SC.scheduleTick(at('2026-11-03T12:00'));
    expect(active()).toEqual({ a: null, s: false });
    expect(live()).toHaveLength(0);
    expect(audits('runpod.schedule_stop')).toHaveLength(1);
    expect(emits.filter((e) => e.event === 'runpod:alert' && e.payload.kind === 'schedule').map((e) => e.payload.action)).toEqual(['start', 'stop']);
  });

  test('재시작: 칸 안에서 켜지면 놓친 시작을 적용, 꺼져 있는 동안 끝났으면 모두 정지', async () => {
    const sch = [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T12:00', prewarm: false }];
    setRunpod({ started: false, schedule: sch });
    await SC.scheduleTick(at('2026-11-03T10:30'));
    expect(active()).toEqual({ a: 'o:2026-11-03T09:00', s: true });
    await P.openPod(S1, 'c1', ORIGIN);
    // 서버가 꺼졌다가 끝 시각 뒤에 켜짐
    P.resetPodStateForTests();
    await SC.scheduleTick(at('2026-11-03T13:00'));
    expect(active()).toEqual({ a: null, s: false });
    expect(live()).toHaveLength(0);
    // 끝난 한 번 예약은 지워진다
    expect(getDb().select({ s: schema.courseRunpod.schedule }).from(schema.courseRunpod).get()!.s).toEqual([]);
    // 칸 안에서 강사가 손으로 모두 정지하면 같은 칸에서는 다시 시작하지 않는다
    setRunpod({ started: false, schedule: sch });
    await SC.scheduleTick(at('2026-11-03T10:00'));
    await BK.stopAllPods(T1, 'c1');
    await SC.scheduleTick(at('2026-11-03T10:01'));
    expect(active()).toEqual({ a: 'o:2026-11-03T09:00', s: false });
  });

  test('매주 + 미리 열기: 시작 10분 전에 모두 시작(기억한 출처로), 끝에 모두 정지', async () => {
    // 2026-11-02 는 월요일(1)
    setRunpod({ started: false, schedule: [{ days: [1], start: '09:00', end: '10:00', prewarm: true }], labOrigin: ORIGIN });
    await SC.scheduleTick(at('2026-11-02T08:49'));
    expect(active().a).toBeNull();
    await SC.scheduleTick(at('2026-11-02T08:50'));
    expect(active()).toEqual({ a: 'w:2026-11-02T09:00', s: true });
    await BK.startAllIdleForTests();
    expect(live().map((r) => r.userId).sort()).toEqual(['s1', 's2', 's3']);
    expect(deploys()[0].body!.env).toMatchObject({ LMS_ORIGIN: ORIGIN });
    expect(audits('runpod.pod_open').every((a) => a.actorKind === 'system')).toBe(true);
    await SC.scheduleTick(at('2026-11-02T10:00'));
    expect(live()).toHaveLength(0);
    // 화요일은 칸이 없다
    await SC.scheduleTick(at('2026-11-03T09:30'));
    expect(active().a).toBeNull();
    // 다음 주 월요일
    expect(SC.activeWindow([{ days: [1], start: '09:00', end: '10:00', prewarm: false }], at('2026-11-09T09:30'))?.key).toBe('w:2026-11-09T09:00');
  });

  test('미리 열기인데 출처를 모르면 시작만 하고 알림', async () => {
    setRunpod({ started: false, schedule: [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T10:00', prewarm: true }] });
    await SC.scheduleTick(at('2026-11-03T08:55'));
    expect(active().s).toBe(true);
    expect(deploys()).toHaveLength(0);
    expect(emits.some((e) => e.payload.action === 'prewarm_skipped')).toBe(true);
  });
});


describe('리뷰 1차 수정', () => {
  const at = (s: string) => parseKst(s);
  const active = () => getDb().select({ a: schema.courseRunpod.scheduleActive, s: schema.courseRunpod.started }).from(schema.courseRunpod).get()!;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test('명단에서 빼면 그 사람 파드를 끈다(감사 pod_stop removed)', async () => {
    const { removeMember } = await import('@/server/roster');
    addUser('s9', '학생s9');
    member('c1', 's9', 'learner');
    await P.openPod(V('s9'), 'c1', ORIGIN);
    removeMember('c1', 's9', 'instructor', { actor: T1 });
    await vi.waitFor(() => expect(live().filter((r) => r.userId === 's9')).toHaveLength(0));
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/v2/pods/'))).toBe(true);
    expect(audits('runpod.pod_stop').map((a) => JSON.parse(a.meta!).reason)).toEqual(['removed']);
  });

  test('배포 중 정지 + 배포 성공: 받자마자 끄고 감사는 한 줄', async () => {
    fake.rest.set('POST /pods', { delayMs: 120, status: 201, body: { id: 'slowA', status: 'RUNNING', cost: 0.06 } });
    fake.pods.push({ id: 'slowA', name: 'x', status: 'RUNNING', cost: 0.06 });
    const p = err(() => P.openPod(S1, 'c1', ORIGIN));
    await sleep(30);
    expect(await P.stopPod(S1, 'c1')).toEqual({ status: 'stopping' });
    expect(live()[0].status).toBe('stopping');
    expect(await p).toEqual({ status: 409, message: P.POD_CANCELLED });
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === '/v2/pods/slowA')).toBe(true);
    expect(live()).toHaveLength(0);
    expect(audits('runpod.pod_stop')).toHaveLength(1);
  });

  test('배포 중 정지 + 결과 모름(연결 오류): stopping 으로 남고, 맞추기는 붙이지 않고 이름으로 찾아 끈다', async () => {
    fake.rest.set('POST /pods', { delayMs: 120, status: 503, body: { detail: 'x' } });
    const p = err(() => P.openPod(S1, 'c1', ORIGIN));
    await sleep(30);
    await P.stopPod(S1, 'c1');
    expect((await p) as { status: number }).toMatchObject({ status: 502 });
    const r = live()[0];
    expect(r.status).toBe('stopping');
    fake.rest.delete('POST /pods');
    fake.pods.push({ id: 'late9', name: r.name, status: 'RUNNING', cost: 0.06 });
    await R.reconcile(r.startedAt + P.CREATE_GRACE_MS + 1);
    expect(rows().find((x) => x.id === r.id)).toMatchObject({ status: 'stopped' });
    expect(fake.pods.find((x) => x.id === 'late9')).toBeUndefined();
    expect(audits('runpod.pod_stop')).toHaveLength(1);
    expect(JSON.parse(audits('runpod.pod_open_failed')[0].meta!).reason).toBe('transient');
  });

  test('동시에 두 번 정지해도 감사는 한 줄(조건부 갱신)', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    await Promise.all([P.stopRow(r, 'user', S1), P.stopRow(r, 'idle', 'system')]);
    expect(live()).toHaveLength(0);
    expect(audits('runpod.pod_stop')).toHaveLength(1);
  });

  test('보조강사는 교육생 파드만 끌 수 있다(강사·다른 보조강사 것은 403), 강사는 누구든', async () => {
    addUser('a2', '보조2');
    member('c1', 'a2', 'assistant');
    await P.openPod(T1, 'c1', ORIGIN);
    await P.openPod(V('a2'), 'c1', ORIGIN);
    expect(await statusOf(() => P.stopPod(A1, 'c1', 't1'))).toBe(403);
    expect(await statusOf(() => P.stopPod(A1, 'c1', 'a2'))).toBe(403);
    expect(await P.stopPod(T1, 'c1', 'a2')).toEqual({ status: 'stopped' });
  });

  test('모두 정지 뒤 바로 모두 시작: 멈춘 작업을 새 작업이 대신(시작·출처 저장), 새 작업은 모두 연다', async () => {
    setRunpod({ started: false });
    fake.rest.set('POST /pods', { delayMs: 120, status: 201, body: { id: 'slowB', status: 'RUNNING', cost: 0.06 } });
    const first = BK.startAllPods(T1, 'c1', ORIGIN);
    await sleep(30);
    await BK.stopAllPods(T1, 'c1');
    fake.rest.delete('POST /pods');
    const second = BK.startAllPods(T1, 'c1', 'http://10.0.0.5:3000');
    expect(second.progress).not.toBe(first.progress);
    expect(active().s).toBe(true);
    expect(getDb().select({ o: schema.courseRunpod.labOrigin }).from(schema.courseRunpod).get()!.o).toBe('http://10.0.0.5:3000');
    expect((await first.promise).results.every((r) => r.result === 'cancelled')).toBe(true);
    const done = await second.promise;
    expect(done.results.map((r) => r.result)).toEqual(['started', 'started', 'started']);
    expect(live().filter((r) => r.status === 'running')).toHaveLength(3);
    expect(BK.listCoursePods(T1, 'c1').startAll).toBe(done);
  });

  test('모두 정지 뒤 예약 미리 열기도 새 작업으로 돈다', async () => {
    setRunpod({ started: false, labOrigin: ORIGIN, schedule: [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T10:00', prewarm: true }] });
    fake.rest.set('POST /pods', { delayMs: 120, status: 201, body: { id: 'slowC', status: 'RUNNING', cost: 0.06 } });
    BK.startAllPods(T1, 'c1', ORIGIN);
    await sleep(30);
    await BK.stopAllPods(T1, 'c1');
    fake.rest.delete('POST /pods');
    await SC.scheduleTick(at('2026-11-03T08:55'));
    expect(active()).toEqual({ a: 'o:2026-11-03T09:00', s: true });
    await BK.startAllIdleForTests();
    expect(live().filter((r) => r.status === 'running')).toHaveLength(3);
  });

  test('겹침 검사는 미리 열기 10분 앞당김을 포함(바로 이어지는 칸·주 경계)', () => {
    const msg = (x: unknown) => {
      try {
        SC.cleanSchedule(x, at('2026-11-01T00:00'));
        return 'ok';
      } catch (e) {
        return (e as Error).message;
      }
    };
    const A = { startAt: '2026-11-03T09:00', endAt: '2026-11-03T10:00', prewarm: false };
    expect(msg([A, { startAt: '2026-11-03T10:00', endAt: '2026-11-03T11:00', prewarm: true }])).toBe(SC.SCHEDULE_OVERLAP);
    expect(msg([A, { startAt: '2026-11-03T10:00', endAt: '2026-11-03T11:00', prewarm: false }])).toBe('ok');
    expect(msg([A, { startAt: '2026-11-03T10:10', endAt: '2026-11-03T11:00', prewarm: true }])).toBe('ok');
    expect(msg([{ days: [2], start: '09:00', end: '10:00', prewarm: false }, { days: [2], start: '10:00', end: '11:00', prewarm: true }])).toBe(SC.SCHEDULE_OVERLAP);
    // 일 23:00-24:00 과 월 00:05(미리 열기 → 일 23:55)
    expect(msg([{ days: [7], start: '23:00', end: '24:00', prewarm: false }, { days: [1], start: '00:05', end: '01:00', prewarm: true }])).toBe(SC.SCHEDULE_OVERLAP);
    expect(msg([{ days: [7], start: '23:00', end: '24:00', prewarm: false }, { days: [1], start: '00:10', end: '01:00', prewarm: true }])).toBe('ok');
    // 한 번(미리 열기) ↔ 매주: 2026-11-03 은 화요일(2)
    expect(msg([{ days: [2], start: '08:00', end: '10:00', prewarm: false }, { startAt: '2026-11-03T10:05', endAt: '2026-11-03T11:00', prewarm: true }])).toBe(SC.SCHEDULE_OVERLAP);
  });

  test('매주 끝 24:00 · 끝난 한 번 예약은 저장 때 빠진다', () => {
    const now = at('2026-11-05T12:00');
    const r = SC.cleanSchedule([
      { days: [1], start: '20:00', end: '24:00', prewarm: false },
      { startAt: '2026-11-04T09:00', endAt: '2026-11-04T10:00', prewarm: false },
      { startAt: '2026-11-06T09:00', endAt: '2026-11-06T10:00', prewarm: false },
    ], now);
    expect(r).toEqual([{ days: [1], start: '20:00', end: '24:00', prewarm: false }, { startAt: '2026-11-06T09:00', endAt: '2026-11-06T10:00', prewarm: false }]);
    expect(SC.activeWindow(r, at('2026-11-09T23:59'))?.key).toBe('w:2026-11-09T20:00');
    expect(SC.activeWindow(r, at('2026-11-10T00:00'))).toBeNull();
    expect(() => SC.cleanSchedule([{ days: [1], start: '24:00', end: '24:00' }])).toThrow(SC.BAD_SCHEDULE);
  });

  test('자정을 넘는 한 번 예약이 실행 중에도 한 칸으로', async () => {
    setRunpod({ started: false, schedule: [{ startAt: '2026-11-03T23:00', endAt: '2026-11-04T02:00', prewarm: false }] });
    await SC.scheduleTick(at('2026-11-03T23:30'));
    expect(active()).toEqual({ a: 'o:2026-11-03T23:00', s: true });
    await SC.scheduleTick(at('2026-11-04T00:30'));
    expect(audits('runpod.schedule_start')).toHaveLength(1);
    await SC.scheduleTick(at('2026-11-04T02:00'));
    expect(active()).toEqual({ a: null, s: false });
  });

  test('예약 시작이 실패하면 칸을 적용하지 않고 다음 주기에 다시(실패마다 알림), 3번째에 포기하고 시작만', async () => {
    setRunpod({ started: false, labOrigin: 'not an origin', schedule: [{ startAt: '2026-11-03T09:00', endAt: '2026-11-03T10:00', prewarm: true }] });
    await SC.scheduleTick(at('2026-11-03T08:55'));
    expect(active()).toEqual({ a: null, s: false });
    await SC.scheduleTick(at('2026-11-03T08:56'));
    expect(active().a).toBeNull();
    const fails = () => emits.filter((e) => e.payload.action === 'start_failed').map((e) => e.payload.attempt);
    expect(fails()).toEqual([1, 2]);
    await SC.scheduleTick(at('2026-11-03T08:57'));
    expect(fails()).toEqual([1, 2, 3]);
    expect(active()).toEqual({ a: 'o:2026-11-03T09:00', s: true });
    expect(audits('runpod.schedule_start')).toHaveLength(0);

    // 고치면 다음 칸은 성공
    SC.resetScheduleForTests();
    setRunpod({ started: false, labOrigin: 'not an origin', schedule: [{ startAt: '2026-11-04T09:00', endAt: '2026-11-04T10:00', prewarm: true }] });
    await SC.scheduleTick(at('2026-11-04T08:55'));
    expect(active().a).toBeNull();
    getDb().update(schema.courseRunpod).set({ labOrigin: ORIGIN }).run();
    await SC.scheduleTick(at('2026-11-04T08:56'));
    expect(active().a).toBe('o:2026-11-04T09:00');
    await BK.startAllIdleForTests();
    expect(live()).toHaveLength(3);
  });

  test('미리 연 파드는 유휴 시계가 수업 시작 시각부터', async () => {
    setRunpod({ started: false, labOrigin: ORIGIN, idleMinutes: 30, schedule: [{ startAt: '2099-11-03T09:00', endAt: '2099-11-03T11:00', prewarm: true }] });
    await SC.scheduleTick(at('2099-11-03T08:50'));
    await BK.startAllIdleForTests();
    expect(live().every((r) => r.lastActivityAt === at('2099-11-03T09:00'))).toBe(true);
    // (시험: 배포 시각을 예약 시각에 맞춘다 — 최대 수명 계산이 끼지 않게)
    getDb().update(schema.runpodPods).set({ startedAt: at('2099-11-03T08:51'), readyAt: at('2099-11-03T08:52') }).run();
    expect(await R.reap(at('2099-11-03T09:29'))).toBe(0);
    expect(await R.reap(at('2099-11-03T09:30'))).toBe(3);
  });

  test('"사라짐"으로 닫힌 행은 마지막으로 본 시각까지만 비용을 센다(감사 gone)', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    getDb().update(schema.runpodPods).set({ lastSeenAt: r.startedAt + 3_600_000 }).where(eq(schema.runpodPods.id, r.id)).run();
    fake.pods = [];
    await R.reconcile(r.startedAt + 5 * 3_600_000);
    const closed = rows().find((x) => x.id === r.id)!;
    expect(closed.stoppedAt).toBe(r.startedAt + 3_600_000);
    expect(P.podCostUsd(closed)).toBeCloseTo(0.06, 5);
    expect(JSON.parse(audits('runpod.pod_stop')[0].meta!).reason).toBe('gone');
  });

  test('맞추기는 켜진 파드를 본 시각을 남긴다', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    await R.reconcile(r.startedAt + 120_000);
    expect(live()[0].lastSeenAt).toBe(r.startedAt + 120_000);
  });

  test('열기가 진행 중일 때 정리기·맞추기가 돌아도 그 행은 건드리지 않는다', async () => {
    fake.rest.set('POST /pods', { delayMs: 150, status: 201, body: { id: 'slowD', status: 'RUNNING', cost: 0.06 } });
    fake.pods.push({ id: 'slowD', name: 'pending', status: 'RUNNING', cost: 0.06 });
    const p = P.openPod(S1, 'c1', ORIGIN);
    await sleep(30);
    const t0 = live()[0].startedAt;
    await R.reap(t0 + 10 * 3_600_000);
    await R.reconcile(t0 + 10 * 60_000);
    expect(live()[0].status).toBe('creating');
    expect((await p).status).toBe('running');
    expect(live()[0]).toMatchObject({ status: 'running', podId: 'slowD' });
  });

  test('볼륨: 만들기·지우기 감사, 켜진 파드가 있으면 지우지 않음, 강사만', async () => {
    setRunpod({ started: true, persistence: 'volume', volumeDataCenterId: 'EU-RO-1', volumeSizeGb: 10 });
    await P.openPod(S1, 'c1', ORIGIN);
    await P.openPod(S2, 'c1', ORIGIN);
    expect(audits('runpod.volume_create')).toHaveLength(2);
    await P.stopPod(S2, 'c1');
    expect(await statusOf(() => BK.deleteLearnerVolumes(A1, 'c1', 'all'))).toBe(403);
    const r = await BK.deleteLearnerVolumes(T1, 'c1', 'all');
    expect(Object.fromEntries(r.results.map((x) => [x.userId, x.result]))).toEqual({ s1: 'in_use', s2: 'deleted' });
    expect(fake.calls.filter((c) => c.method === 'DELETE' && c.path.startsWith('/v2/network-volumes/'))).toHaveLength(1);
    expect(getDb().select().from(schema.runpodVolumes).all().map((v) => v.userId)).toEqual(['s1']);
    expect(audits('runpod.volume_delete')).toHaveLength(1);
    // 만든 지 5분이 안 된 볼륨은 RunPod 가 409 로 거절한다 — 기록을 남기고 too_new
    await P.stopPod(S1, 'c1');
    fake.rest.set('DELETE /network-volumes/' + getDb().select().from(schema.runpodVolumes).get()!.volumeId, { status: 409, body: { detail: 'The volume was created less than five minutes ago.' } });
    expect((await BK.deleteLearnerVolumes(T1, 'c1', 's1')).results).toEqual([{ userId: 's1', result: 'too_new' }]);
    expect(getDb().select().from(schema.runpodVolumes).all()).toHaveLength(1);
  });

  test('예약 목록이 넓어지기 전에 저장된 예약 이름(PASSWORD)은 남지만 전달되지 않고, 목록에 reserved 로', async () => {
    const E = await import('@/server/course-env');
    getDb().insert(schema.courseEnv).values([
      { courseId: 'c1', name: 'PASSWORD', valueEnc: seal('c1', 'env', 'PASSWORD', 'pw'), position: 0 },
      { courseId: 'c1', name: 'OK_VAR', valueEnc: seal('c1', 'env', 'OK_VAR', 'v'), position: 1 },
    ]).run();
    expect(E.courseEnvValues('c1')).toEqual({ OK_VAR: 'v' });
    expect(E.getEnv(T1, 'c1')).toEqual([{ name: 'PASSWORD', hasValue: true, reserved: true }, { name: 'OK_VAR', hasValue: true }]);
    // 그대로 두기는 되고, 새 값은 안 된다
    expect(E.saveEnv(T1, 'c1', [{ name: 'PASSWORD', keep: true }, { name: 'OK_VAR', keep: true }])).toHaveLength(2);
    expect(await err(() => E.saveEnv(T1, 'c1', [{ name: 'PASSWORD', value: 'new' }]))).toEqual({ status: 400, message: 'Reserved env name' });
    expect(await err(() => E.saveEnv(T1, 'c1', [{ name: 'WS_NEW', keep: true }]))).toEqual({ status: 400, message: 'Reserved env name' });
    await P.openPod(S1, 'c1', ORIGIN);
    expect(deploys()[0].body!.env).not.toHaveProperty('PASSWORD');
  });
});

describe('리뷰 Task 5 1차 — 준비 감시·정지 한 번·실습 방식 알림', async () => {
  const S = await import('@/server/runpod/settings');
  const { RUNPOD_READY_LIMITS } = await import('@/lib/runpod');

  test('같은 행을 동시에 두 번 끄면(모두 정지 + 정리기) RunPod 삭제·기록은 한 번 — 두 번째는 바로 false', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    fake.rest.set('DELETE /pods/' + r.podId, { status: 204, delayMs: 150 });
    const [a, b] = await Promise.all([P.stopRow(r, 'stop_all', 'system'), P.stopRow(r, 'idle', 'system')]);
    expect([a, b]).toEqual([true, false]);
    expect(fake.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    expect(audits('runpod.pod_stop')).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'stopped', stopReason: 'stop_all' });
    // 이미 닫힌 행은 다시 끄지 않는다
    expect(await P.stopRow(rows()[0], 'idle', 'system')).toBe(true);
    expect(fake.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  test('준비 감시: CPU 6분 안에 준비되지 않으면 끄고 한 번 다시 연다 → 그것도 안 되면 끄고 알림·감사·학습 화면 안내', async () => {
    expect(R.notReadyMs(CPU)).toBe(RUNPOD_READY_LIMITS.notReadyMs.cpu);
    expect(R.notReadyMs(GPU)).toBe(RUNPOD_READY_LIMITS.notReadyMs.gpu);
    await P.openPod(S1, 'c1', ORIGIN);
    const first = live()[0];
    expect(first).toMatchObject({ attempt: 0, labOrigin: ORIGIN, readyAt: null });
    expect(await R.reap(first.startedAt + 6 * 60_000 - 1)).toBe(0);
    expect(await R.reap(first.startedAt + 6 * 60_000)).toBe(1);
    await R.replacementsIdleForTests();
    const second = live()[0];
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ attempt: 1, status: 'running', labOrigin: ORIGIN });
    expect(rows().find((x) => x.id === first.id)).toMatchObject({ stopReason: 'not_ready' });
    expect(JSON.parse(audits('runpod.pod_stop')[0].meta!).reason).toBe('not_ready');
    expect(audits('runpod.pod_open').at(-1)!.summary).toContain('다른 자리에서 다시 열었어요');
    expect(P.myRunpod(S1, 'c1').pod).toMatchObject({ attempt: 1 });
    expect(P.myRunpod(S1, 'c1').notice).toBeUndefined();
    emits.length = 0;
    expect(await R.reap(second.startedAt + 6 * 60_000)).toBe(1);
    await R.replacementsIdleForTests();
    expect(live()).toHaveLength(0);
    expect(audits('runpod.pod_not_ready')).toHaveLength(1);
    expect(emits.some((e) => e.event === 'runpod:alert' && e.payload.kind === 'not_ready' && e.payload.userId === 's1')).toBe(true);
    expect(P.myRunpod(S1, 'c1')).toMatchObject({ pod: null, notice: 'not_ready' });
    // 다시 열면 안내가 사라진다
    await P.openPod(S1, 'c1', ORIGIN);
    expect(P.myRunpod(S1, 'c1').notice).toBeUndefined();
  });

  test('준비된 파드(readyAt)는 준비 감시가 건드리지 않는다 · 다시 열기가 실패해도(동시 수) 학습 화면은 안내', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    P.markReady(r.id, r.startedAt + 30_000);
    expect(await R.reap(r.startedAt + 10 * 60_000)).toBe(0);
    await P.openPod(S2, 'c1', ORIGIN);
    const r2 = live().find((x) => x.userId === 's2')!;
    setRunpod({ started: true, maxPods: 1 }); // s1 이 켜져 있어 다시 열기가 동시 수에 막힌다
    expect(await R.reap(r2.startedAt + 6 * 60_000)).toBe(1);
    await R.replacementsIdleForTests();
    expect(live().filter((x) => x.userId === 's2')).toHaveLength(0);
    expect(P.myRunpod(S2, 'c1').notice).toBe('not_ready');
    expect(audits('runpod.pod_not_ready')).toHaveLength(1);
  });

  test('실습 방식을 바꾸면 과정 방에 course:lab_backend', () => {
    emits.length = 0;
    S.setLabBackend(T1, 'c1', 'client');
    expect(emits).toContainEqual({ to: 'course:c1', event: 'course:lab_backend', payload: { courseId: 'c1', labBackend: 'client' } });
    S.setLabBackend(T1, 'c1', 'runpod');
    expect(S.labBackendOf('c1')).toBe('runpod');
  });

  test('파드 주소 시험 훅은 NODE_ENV=test 일 때만 듣는다', () => {
    P.setPodUrlBuilderForTests(() => 'http://fake');
    expect(P.podUrl('abc', CPU)).toBe('http://fake');
    const env = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = 'production';
      expect(P.podUrl('abc', CPU)).toBe('https://abc-8888.proxy.runpod.net');
    } finally {
      (process.env as Record<string, string>).NODE_ENV = env!;
      P.setPodUrlBuilderForTests(null);
    }
  });
});

test('"교육생이 직접 열기"를 바꾸면 과정 방에 runpod:started(학습 화면이 내 상태를 다시 묻는다)', async () => {
  const S = await import('@/server/runpod/settings');
  emits.length = 0;
  await S.saveRunpodSettings(T1, 'c1', { selfStart: true });
  expect(emits).toContainEqual({ to: 'course:c1', event: 'runpod:started', payload: { courseId: 'c1', started: true, selfStart: true } });
  emits.length = 0;
  await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 31 });
  expect(emits.filter((e) => e.event === 'runpod:started')).toHaveLength(0);
});

describe('최종 리뷰 수정', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test('맞추기: 목록에 없어도 파드별 조회로 살아 있으면 닫지 않고, 404·TERMINATED 면 닫는다', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    await P.openPod(S2, 'c1', ORIGIN);
    const [r1, r2] = ['s1', 's2'].map((u) => live().find((x) => x.userId === u)!);
    // 목록이 잘려 두 파드가 모두 빠졌다 — s1 은 실제로 살아 있고, s2 는 종료됨
    fake.rest.set('GET /pods', { body: { pods: [], pagination: { hasNextPage: false, nextCursor: null } } });
    fake.rest.set(`GET /pods/${r2.podId}`, { body: { id: r2.podId, name: r2.name, status: 'TERMINATED', cost: 0.06 } });
    const res = await R.reconcile(Date.now() + 120_000);
    expect(res.closed).toBe(1);
    expect(live().map((x) => x.id)).toEqual([r1.id]);
    expect(fake.calls.some((c) => c.method === 'GET' && c.path === `/v2/pods/${r1.podId}`)).toBe(true);
    // 파드별 조회가 실패하면(연결 오류) 그대로 둔다
    fake.rest.set(`GET /pods/${r1.podId}`, { status: 503, body: { detail: 'x' } });
    expect((await R.reconcile(Date.now() + 120_000)).closed).toBe(0);
    expect(live()).toHaveLength(1);
    // 404 → 닫는다
    fake.rest.delete(`GET /pods/${r1.podId}`);
    fake.pods = [];
    expect((await R.reconcile(Date.now() + 120_000)).closed).toBe(1);
    expect(live()).toHaveLength(0);
  });

  test('맞추기: ERROR 인 파드도 EXITED 처럼 지운다(회복되지 않는데 요금이 나올 수 있다)', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    fake.pods[0].status = 'ERROR';
    await R.reconcile(Date.now());
    expect(live()).toHaveLength(0);
    expect(fake.pods).toHaveLength(0);
    expect(rows()[0].stopReason).toBe('exited');
  });

  test('준비 감시: podStatus 를 기다리는 사이 본인이 끄면 다시 열지 않는다', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    fake.rest.set('GET /pods/' + r.podId, { delayMs: 150, body: { id: r.podId, name: r.name, status: 'RUNNING', costPerHr: 0.06, dataCenterId: 'EU-RO-1' } });
    const reaping = R.reap(r.startedAt + 6 * 60_000);
    await sleep(30);
    expect(await P.stopPod(S1, 'c1')).toEqual({ status: 'stopped' });
    await reaping;
    await R.replacementsIdleForTests();
    expect(live()).toHaveLength(0);
    expect(deploys()).toHaveLength(1);
    expect(rows()[0].stopReason).toBe('user');
  });

  test('준비 감시: 과정에서 빠졌거나 실습이 시작 전(직접 열기 꺼짐)이면 다시 열지 않는다', async () => {
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    getDb().delete(schema.courseMembers).where(eq(schema.courseMembers.userId, 's1')).run();
    try {
      expect(await R.reap(r.startedAt + 6 * 60_000)).toBe(1);
      await R.replacementsIdleForTests();
      expect(live()).toHaveLength(0);
      expect(deploys()).toHaveLength(1);
    } finally {
      member('c1', 's1', 'learner');
    }
    await P.openPod(S2, 'c1', ORIGIN);
    const r2 = live()[0];
    setRunpod({ started: false, selfStart: false });
    expect(await R.reap(r2.startedAt + 6 * 60_000)).toBe(1);
    await R.replacementsIdleForTests();
    expect(live()).toHaveLength(0);
    expect(deploys()).toHaveLength(2);
    expect(audits('runpod.pod_not_ready')).toHaveLength(2);
  });

  test('정리기가 끄지 못하면 강사 알림 stop_failed + 감사(과정마다 10분에 한 번)', async () => {
    R.resetReaperAlertsForTests();
    await P.openPod(S1, 'c1', ORIGIN);
    const r = live()[0];
    fake.rest.set('DELETE /pods/' + r.podId, { status: 500, body: { detail: 'down' } });
    const t = r.startedAt + 31 * 60_000;
    getDb().update(schema.runpodPods).set({ readyAt: r.startedAt + 60_000 }).where(eq(schema.runpodPods.id, r.id)).run();
    expect(await R.reap(t)).toBe(0);
    const alerts = () => emits.filter((e) => e.event === 'runpod:alert' && e.payload.kind === 'stop_failed');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].payload).toMatchObject({ userId: 's1', reason: 'idle', keyProblem: null });
    expect(audits('runpod.stop_failed')).toHaveLength(1);
    expect(live()[0].status).toBe('stopping');
    // 30초 뒤 다시 실패 — 알림 없음 · 10분 뒤 — 다시
    await R.reap(t + 30_000);
    expect(alerts()).toHaveLength(1);
    await R.reap(t + 10 * 60_000 + 1);
    expect(alerts()).toHaveLength(2);
    expect(audits('runpod.stop_failed')).toHaveLength(2);
    // RunPod 가 돌아오면 끈다
    fake.rest.delete('DELETE /pods/' + r.podId);
    expect(await R.reap(t + 11 * 60_000)).toBe(1);
    expect(live()).toHaveLength(0);
  });

  test('켜진 파드가 있는데 키를 풀 수 없으면 경고(로그·알림 key_problem·감사, 10분에 한 번) — 정리기 정지 실패 알림에도 까닭', async () => {
    R.resetReaperAlertsForTests();
    await P.openPod(S1, 'c1', ORIGIN);
    const { and } = await import('drizzle-orm');
    const runpodKeyWhere = and(eq(schema.courseKeys.courseId, 'c1'), eq(schema.courseKeys.provider, 'runpod'));
    const keyRow = getDb().select().from(schema.courseKeys).where(runpodKeyWhere).get()!;
    getDb().update(schema.courseKeys).set({ keyEnc: seal('c1', 'runpod', 'other', KEY) }).where(runpodKeyWhere).run();
    try {
      expect(R.warnKeyProblems(1000)).toEqual(['c1']);
      expect(emits.filter((e) => e.event === 'runpod:alert' && e.payload.kind === 'key_problem')).toHaveLength(1);
      expect(audits('runpod.key_problem')).toHaveLength(1);
      expect(R.warnKeyProblems(2000)).toEqual(['c1']);
      expect(audits('runpod.key_problem')).toHaveLength(1);
      // 맞추기도 같은 경고를 부른다(10분 뒤)
      await R.reconcile(1000 + 10 * 60_000);
      expect(audits('runpod.key_problem')).toHaveLength(2);
      const r = live()[0];
      await R.reap(r.startedAt + 9 * 3_600_000);
      expect(emits.find((e) => e.event === 'runpod:alert' && e.payload.kind === 'stop_failed')?.payload.keyProblem).toBe('unreadable');
    } finally {
      getDb().update(schema.courseKeys).set({ keyEnc: keyRow.keyEnc }).where(runpodKeyWhere).run();
    }
    expect(R.warnKeyProblems(10_000_000)).toEqual([]);
  });

  const VOL = { started: true, persistence: 'volume' as const, volumeDataCenterId: 'EU-RO-1', volumeSizeGb: 10 };
  const volPosts = () => fake.calls.filter((c) => c.method === 'POST' && c.path === '/v2/network-volumes');
  const volDeletes = () => fake.calls.filter((c) => c.method === 'DELETE' && c.path.startsWith('/v2/network-volumes/'));

  test('볼륨 만들기 시간 초과·연결 오류: 이름으로 찾아 있으면 기록하고 연다', async () => {
    setRunpod(VOL);
    fake.volumes.push({ id: 'volLate', name: P.volumeName('c1', 's1'), size: 10, dataCenter: 'EU-RO-1' });
    fake.rest.set('POST /network-volumes', { status: 503, body: { detail: 'upstream timeout' } });
    expect((await P.openPod(S1, 'c1', ORIGIN)).status).toBe('running');
    expect(getDb().select().from(schema.runpodVolumes).all()).toMatchObject([{ courseId: 'c1', userId: 's1', volumeId: 'volLate', dataCenterId: 'EU-RO-1' }]);
    expect(live()[0].volumeId).toBe('volLate');
    expect(audits('runpod.volume_create')).toHaveLength(1);
  });

  test('볼륨 만들기 결과를 모르고 이름으로도 못 찾으면 실패 — 나중에 맞추기가 이름으로 찾아 붙이고, 다음 열기는 그 볼륨을 쓴다', async () => {
    setRunpod(VOL);
    fake.rest.set('POST /network-volumes', { status: 503, body: { detail: 'x' } });
    expect(await statusOf(() => P.openPod(S1, 'c1', ORIGIN))).toBe(502);
    expect(getDb().select().from(schema.runpodVolumes).all()).toHaveLength(0);
    // RunPod 는 사실 만들었다(늦게 목록에 보임)
    fake.volumes.push({ id: 'volGhost', name: P.volumeName('c1', 's1'), size: 10, dataCenter: 'EU-RO-1' });
    fake.rest.delete('POST /network-volumes');
    await R.reconcile(Date.now());
    expect(getDb().select().from(schema.runpodVolumes).all()).toMatchObject([{ userId: 's1', volumeId: 'volGhost' }]);
    expect(getDb().select().from(schema.runpodOrphanVolumes).all()).toHaveLength(0);
    const before = volPosts().length;
    await P.openPod(S1, 'c1', ORIGIN);
    expect(volPosts()).toHaveLength(before);
    expect(live()[0].volumeId).toBe('volGhost');
  });

  test('맞추기: 기록에 없는 이 서버 볼륨은 적기만(지우지 않음) — 과정을 모르면 서버 관리자 목록, 같은 교육생의 두 번째 볼륨은 그 과정 목록, 사라지면 줄도 지움', async () => {
    setRunpod(VOL);
    await P.openPod(S1, 'c1', ORIGIN);
    const prefix = P.volumeNamePrefix();
    fake.volumes.push({ id: 'volUnknown', name: prefix + 'ffffffffffff', size: 20, dataCenter: 'EU-RO-1' });
    fake.volumes.push({ id: 'volDup', name: P.volumeName('c1', 's1'), size: 10, dataCenter: 'EU-RO-1' });
    fake.volumes.push({ id: 'volTheirs', name: 'axlab-zzzzzzzz-vol-aaaaaaaaaaaa', size: 10, dataCenter: 'EU-RO-1' });
    await R.reconcile(Date.now());
    expect(volDeletes()).toHaveLength(0);
    const orph = getDb().select().from(schema.runpodOrphanVolumes).all();
    expect(Object.fromEntries(orph.map((o) => [o.volumeId, o.courseId]))).toEqual({ volUnknown: null, volDup: 'c1' });
    expect(orph.find((o) => o.volumeId === 'volDup')).toMatchObject({ userId: 's1', keyCourseId: 'c1' });
    expect(BK.listCoursePods(T1, 'c1').orphanVolumes.map((o) => o.volumeId)).toEqual(['volDup']);
    // 서버 관리자만 전체 목록
    addUser('own', '관리자', 'instructor');
    getDb().update(schema.users).set({ isOwner: true }).where(eq(schema.users.id, 'own')).run();
    try {
      const VS = await import('@/server/runpod/volumes');
      expect(await statusOf(() => VS.listOrphanVolumes(T1))).toBe(403);
      expect(VS.listOrphanVolumes(V('own')).map((o) => o.volumeId).sort()).toEqual(['volDup', 'volUnknown']);
      // 강사는 자기 과정으로 짐작한 것만 지운다, 관리자는 아무거나
      expect(await statusOf(() => VS.deleteOrphanVolume(T1, 'volUnknown', { courseId: 'c1' }))).toBe(404);
      expect(await statusOf(() => VS.deleteOrphanVolume(A1, 'volDup', { courseId: 'c1' }))).toBe(403);
      expect(await statusOf(() => VS.deleteOrphanVolume(T1, 'volUnknown'))).toBe(403);
      await VS.deleteOrphanVolume(T1, 'volDup', { courseId: 'c1' });
      await VS.deleteOrphanVolume(V('own'), 'volUnknown');
      expect(volDeletes().map((c) => c.path).sort()).toEqual(['/v2/network-volumes/volDup', '/v2/network-volumes/volUnknown']);
      expect(getDb().select().from(schema.runpodOrphanVolumes).all()).toHaveLength(0);
      expect(audits('runpod.volume_delete')).toHaveLength(2);
      // 콘솔에서 지운 기록 없는 볼륨은 다음 맞추기에서 줄이 사라진다
      fake.volumes.push({ id: 'volGone', name: prefix + 'eeeeeeeeeeee', size: 20, dataCenter: 'EU-RO-1' });
      await R.reconcile(Date.now());
      expect(getDb().select().from(schema.runpodOrphanVolumes).all().map((o) => o.volumeId)).toEqual(['volGone']);
      fake.volumes = fake.volumes.filter((v) => v.id !== 'volGone');
      await R.reconcile(Date.now());
      expect(getDb().select().from(schema.runpodOrphanVolumes).all()).toHaveLength(0);
    } finally {
      getDb().delete(schema.users).where(eq(schema.users.id, 'own')).run();
    }
  });

  test('라우트: 서버 관리자 볼륨 목록은 관리자 아니면 404 · 과정 볼륨 DELETE { volumeId } 는 기록 없는 볼륨', async () => {
    const adminRoute = await import('@/app/api/admin/runpod/volumes/route');
    const volRoute = await import('@/app/api/courses/[id]/runpod/volumes/route');
    current = T1;
    expect((await adminRoute.GET()).status).toBe(404);
    getDb().insert(schema.runpodOrphanVolumes).values({ volumeId: 'vR', name: 'n', dataCenterId: 'EU-RO-1', sizeGb: 1, courseId: 'c1', userId: 's1', keyCourseId: 'c1', firstSeenAt: 1, lastSeenAt: 1 }).run();
    const res = await volRoute.DELETE(req('/x', { method: 'DELETE', headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' }, body: JSON.stringify({ volumeId: 'vR' }) }), ctx());
    expect(res.status).toBe(200);
    expect(getDb().select().from(schema.runpodOrphanVolumes).all()).toHaveLength(0);
    current = null;
  });

  test('볼륨 목록 실패면 아무것도 바꾸지 않는다', async () => {
    setRunpod(VOL);
    getDb().insert(schema.runpodOrphanVolumes).values({ volumeId: 'v0', name: 'n', dataCenterId: 'EU-RO-1', sizeGb: 1, keyCourseId: 'c1', firstSeenAt: 1, lastSeenAt: 1 }).run();
    fake.rest.set('GET /network-volumes', { status: 500, body: { detail: 'x' } });
    await R.reconcile(Date.now());
    expect(getDb().select().from(schema.runpodOrphanVolumes).all()).toHaveLength(1);
  });

  test('과정에서 빠진 교육생 볼륨: 목록에 표시(member false)·켜진 파드 표시, 강사 알림·감사 하루 한 번, 과정 모르는 볼륨은 서버 감사', async () => {
    setRunpod(VOL);
    await P.openPod(S1, 'c1', ORIGIN);
    await P.openPod(S2, 'c1', ORIGIN);
    await P.stopPod(S2, 'c1');
    getDb().delete(schema.courseMembers).where(eq(schema.courseMembers.userId, 's2')).run();
    try {
      const d = BK.listCoursePods(T1, 'c1');
      expect(d.volumes.map((v) => [v.userId, v.member, v.inUse])).toEqual([['s2', false, false], ['s1', true, true]]);
      expect(d.keyProblem).toBeNull();
      fake.volumes.push({ id: 'volUnknown', name: P.volumeNamePrefix() + 'ffffffffffff', size: 20, dataCenter: 'EU-RO-1' });
      const VS = await import('@/server/runpod/volumes');
      const t = Date.now();
      await R.reconcile(t);
      const notices = audits('runpod.volume_orphan_notice');
      expect(notices.map((a) => a.courseId).sort()).toEqual(['c1', null].sort());
      expect(JSON.parse(notices.find((a) => a.courseId === 'c1')!.meta!)).toMatchObject({ removed: 1, untracked: 0 });
      expect(emits.filter((e) => e.event === 'runpod:alert' && e.payload.kind === 'volume_orphan')).toHaveLength(1);
      // 같은 날 다시 — 알림 없음 · 하루 뒤 — 다시
      expect(VS.volumeNotices(t + 60_000)).toEqual([]);
      expect(VS.volumeNotices(t + VS.VOLUME_NOTICE_MS + 60_000).sort()).toEqual(['c1', 'server']);
      // 강사는 빠진 교육생 볼륨을 하나씩 지울 수 있다
      expect((await BK.deleteLearnerVolumes(T1, 'c1', 's2')).results).toEqual([{ userId: 's2', result: 'deleted' }]);
    } finally {
      member('c1', 's2', 'learner');
    }
  });

  test('열기는 과정 소속이 아니면 gate 와 상관없이 거부 — 모두 시작 중 빠진 교육생은 파드가 생기지 않는다', async () => {
    expect(await statusOf(() => P.openFor('c1', { userId: 'x1', actor: 'system', gate: false, origin: ORIGIN }))).toBe(403);
    for (const u of ['s4', 's5', 's6']) {
      addUser(u, '학생' + u);
      member('c1', u, 'learner');
    }
    try {
      fake.rest.set('POST /pods', { delayMs: 120, status: 201, body: { id: 'slowX', status: 'RUNNING', cost: 0.06 } });
      const { promise } = BK.startAllPods(T1, 'c1', ORIGIN);
      await sleep(20);
      // 5·6번째 교육생은 아직 기다리는 중 — 명단에서 뺀다
      getDb().delete(schema.courseMembers).where(eq(schema.courseMembers.userId, 's6')).run();
      const p = await promise;
      expect(p.results.find((x) => x.userId === 's6')?.result).toBe('failed');
      expect(rows().filter((x) => x.userId === 's6')).toHaveLength(0);
    } finally {
      for (const u of ['s4', 's5', 's6']) {
        getDb().delete(schema.courseMembers).where(eq(schema.courseMembers.userId, u)).run();
        getDb().delete(schema.runpodPods).where(eq(schema.runpodPods.userId, u)).run();
        getDb().delete(schema.users).where(eq(schema.users.id, u)).run();
      }
    }
  });
});
