import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { startFakeRunpod, type FakeRunpod } from './helpers/fake-runpod';

// 과정 RunPod 설정·관리 키·실습 방식(src/server/runpod/settings.ts·keys.ts): 검증(이미지 6종·디스크·GPU 목록·보존 방식별 필수 칸)·
// 기본값·권한(강사만 저장, 보조강사 읽기)·감사·비밀 미노출(응답·감사·로그·DB 평문).
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
const notify = vi.fn();
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: (id: string) => notify(id) }));

// 이 파일의 S3 주소(s3.example.com·minio.lan)는 이름 풀이 없이 — 주소 검사(SSRF)는 tests/runpod-s3-guard.test.ts
process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
const tmp = withTempDb();
const KEY = 'rpa_' + 'SETTINGSKEY0123456789ABCDEFGHIJKL';
const S3_SECRET = 'S3SECRET/abcdefghijklmnopqrstuvwxyz0123';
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
const S = await import('@/server/runpod/settings');
const RK = await import('@/server/runpod/keys');
const LK = await import('@/server/learner-keys');
const { CourseError, getCourseForViewer } = await import('@/server/courses');
const { flushLog } = await import('@/server/log');
const keysRoute = await import('@/app/api/courses/[id]/keys/route');
const runpodKeyRoute = await import('@/app/api/courses/[id]/keys/runpod/route');
const settingsRoute = await import('@/app/api/courses/[id]/runpod/settings/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner' = 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
const member = (courseId: string, userId: string, role: 'instructor' | 'assistant' | 'learner') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('a1', '보조');
addUser('s1', '학생');
getDb().insert(schema.courses).values({ id: 'c1', name: 'AI', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
getDb().insert(schema.courses).values({ id: 'c2', name: 'other', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c2', 't2', 'instructor');

const V = (userId: string) => ({ userId, name: userId, kind: 'account' as const });
const T1 = V('t1');
const A1 = V('a1');
const S1 = V('s1');
const T2 = V('t2');
const CPU = 'baem1n/lms-runpod-cpu-lab:261108';
const GPU = 'baem1n/lms-runpod-gpu-lab:261108';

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
const auditRows = (action: string) => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const metaOf = (r: { meta: unknown }) => (typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta) as { changed?: string[] } | null;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) =>
  new Request('http://localhost/api/courses/c1/x', { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const logText = async () => {
  await flushLog();
  const f = join(tmp.dir, 'logs', 'axlab.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

beforeEach(() => {
  fake.reset();
  notify.mockClear();
  current = { userId: 't1', name: 't1', kind: 'account' };
  getDb().delete(schema.courseRunpod).run();
  getDb().delete(schema.runpodPods).run();
  getDb().delete(schema.courseKeys).run();
  getDb().delete(schema.auditEvents).run();
  getDb().update(schema.courses).set({ labBackend: 'client' }).run();
});

describe('설정 기본값·검증', () => {
  test('저장 전에는 기본값(CPU Jupyter, 디스크 20, 유휴 30분, 예산 $50, 동시 50, 8시간, 직접 열기 꺼짐, 교육생 PC)', () => {
    expect(S.getRunpodSettings(T1, 'c1')).toEqual({
      labBackend: 'client', image: CPU, gpuTypes: [], cloudType: 'SECURE', communityFallback: false, diskGb: 20, persistence: 'none', s3: null, volume: null,
      idleMinutes: 30, budgetUsd: 50, maxPods: 50, maxHours: 8, selfStart: false, started: false, schedule: [], saved: false,
    });
  });

  test('이미지는 6종만, GPU 이미지는 GPU 종류 필수·기본 디스크 40', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: 'baem1n/lms-runpod-cpu-lab:latest' }))).toEqual({ status: 400, message: S.BAD_IMAGE });
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: 'evil/x:1' }))).toEqual({ status: 400, message: S.BAD_IMAGE });
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: GPU }))).toEqual({ status: 400, message: S.GPU_TYPES_REQUIRED });
    const s = await S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40', ' NVIDIA GeForce RTX 4090 ', 'NVIDIA A40'] });
    expect(s).toMatchObject({ image: GPU, gpuTypes: ['NVIDIA A40', 'NVIDIA GeForce RTX 4090'], diskGb: 40, saved: true });
    // CPU 로 돌아오면 디스크도 CPU 기본
    expect((await S.saveRunpodSettings(T1, 'c1', { image: CPU })).diskGb).toBe(20);
  });

  test('GPU 목록 순서 = 재고 시도 우선순위(그대로 저장), 커뮤니티도 시도는 GPU 만·boolean', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    const s = await S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA GeForce RTX 4090', 'NVIDIA A40'], communityFallback: true });
    expect(s).toMatchObject({ gpuTypes: ['NVIDIA GeForce RTX 4090', 'NVIDIA A40'], communityFallback: true });
    expect((await S.saveRunpodSettings(T1, 'c1', { gpuTypes: ['NVIDIA A40', 'NVIDIA GeForce RTX 4090'] })).gpuTypes).toEqual(['NVIDIA A40', 'NVIDIA GeForce RTX 4090']);
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { communityFallback: 'yes' }))).toEqual({ status: 400, message: 'Expected boolean' });
    // CPU 이미지는 보안 클라우드만 — 커뮤니티로 넘어가지 않게 false 로 저장
    expect((await S.saveRunpodSettings(T1, 'c1', { image: CPU, communityFallback: true })).communityFallback).toBe(false);
  });

  test('GPU 목록: 11개 이상·이상한 이름·배열 아님 거부', async () => {
    const many = Array.from({ length: 11 }, (_, i) => 'NVIDIA GPU ' + i);
    for (const g of [many, ['NVIDIA ok', 'bad\nname'], 'NVIDIA A40', [123]]) {
      expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: g }))).toEqual({ status: 400, message: S.BAD_GPU_TYPES });
    }
  });

  test('GPU: NVIDIA 만(AMD 거부, 네트워크 없이), RunPod 목록에 있는 것만, 키 없으면 409', async () => {
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['AMD Instinct MI300X OAM'] }))).toEqual({ status: 400, message: S.NVIDIA_ONLY });
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40', 'Radeon Pro W7900'] }))).toEqual({ status: 400, message: S.NVIDIA_ONLY });
    expect(fake.calls).toHaveLength(0);
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40'] }))).toEqual({ status: 409, message: RK.NO_RUNPOD_KEY });
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40', 'NVIDIA H999 Imaginary'] }))).toEqual({ status: 400, message: S.GPU_NOT_IN_LIST });
    expect((await S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40'] })).gpuTypes).toEqual(['NVIDIA A40']);
    // 목록은 캐시 — GPU 종류가 그대로면 다시 묻지 않는다
    const n = fake.calls.filter((c) => String(c.body?.query).includes('gpuTypes')).length;
    await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 20 });
    await S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA GeForce RTX 4090'] });
    expect(fake.calls.filter((c) => String(c.body?.query).includes('gpuTypes')).length).toBe(n);
    // 고를 수 있는 목록(보조강사도) — AMD 없음
    expect((await S.listRunpodGpuTypes(A1, 'c1')).map((g) => g.id)).toEqual(['NVIDIA A40', 'NVIDIA GeForce RTX 4090']);
    expect(await statusOf(() => S.listRunpodGpuTypes(S1, 'c1'))).toBe(403);
  });

  test('첫 클라우드는 늘 SECURE(COMMUNITY 를 보내도) — 커뮤니티는 넘어가기로만, 볼륨 보존이면 넘어가기도 꺼짐으로 저장', async () => {
    expect((await S.saveRunpodSettings(T1, 'c1', { image: CPU, cloudType: 'COMMUNITY' })).cloudType).toBe('SECURE');
    await RK.saveRunpodKey(T1, 'c1', KEY);
    const g = await S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40'], cloudType: 'COMMUNITY', communityFallback: true });
    expect(g).toMatchObject({ cloudType: 'SECURE', communityFallback: true });
    const v = await S.saveRunpodSettings(T1, 'c1', { persistence: 'volume', volume: { dataCenterId: 'EU-RO-1' } });
    expect(v).toMatchObject({ persistence: 'volume', communityFallback: false });
    expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', { cloudType: 'MOON' }))).toBe(400);
  });

  test('디스크 범위: CPU 10~20, GPU 30~500, 정수만', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', { diskGb: 9 }))).toBe(400);
    expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', { diskGb: 21 }))).toBe(400);
    expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', { diskGb: 20.5 }))).toBe(400);
    expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40'], diskGb: 20 }))).toBe(400);
    expect((await S.saveRunpodSettings(T1, 'c1', { image: GPU, gpuTypes: ['NVIDIA A40'], diskGb: 500 })).diskGb).toBe(500);
    const m = await err(() => S.saveRunpodSettings(T1, 'c1', { diskGb: 1000 }));
    expect(m !== 'ok' && m.message).toContain('30~500GB');
  });

  test('비용 안전장치 범위', async () => {
    for (const bad of [{ idleMinutes: 1 }, { idleMinutes: 481 }, { budgetUsd: 0 }, { budgetUsd: 10001 }, { budgetUsd: '50' }, { maxPods: 0 }, { maxHours: 73 }, { selfStart: 'yes' }, { cloudType: 'CHEAP' }, { persistence: 'disk' }]) {
      expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', bad))).toBe(400);
    }
    expect(await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 15, budgetUsd: 12.345, maxPods: 10, maxHours: 4, selfStart: true }))
      .toMatchObject({ idleMinutes: 15, budgetUsd: 12.35, maxPods: 10, maxHours: 4, selfStart: true });
  });

  test('부분 저장: 빠진 칸은 지금 값', async () => {
    await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 45 });
    expect(await S.saveRunpodSettings(T1, 'c1', { maxPods: 7 })).toMatchObject({ idleMinutes: 45, maxPods: 7 });
  });
});

describe('보존 방식별 필수 칸', () => {
  const s3 = { endpoint: 'https://s3.example.com', bucket: 'axlab-ws', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: S3_SECRET };

  test('S3: 주소·버킷·접근 키·비밀 키 모두 필요, 형식 확인', async () => {
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 's3' }))).toEqual({ status: 400, message: S.S3_REQUIRED });
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { ...s3, secretAccessKey: '' } }))).toEqual({ status: 400, message: S.S3_REQUIRED });
    for (const bad of [{ endpoint: 'ftp://x' }, { endpoint: 'https://u:p@x.com' }, { endpoint: 'https://x.com/path' }, { endpoint: 'https://x.com/?a=1' }, { bucket: 'Bad_Bucket' }, { prefix: '../up' }, { region: 'US EAST' }]) {
      expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { ...s3, ...bad } }))).toEqual({ status: 400, message: S.BAD_S3 });
    }
  });

  test('S3 저장: 비밀 키는 암호문, 응답엔 있음·끝 4자리만, 비워 두면 그대로, 다른 방식으로 바꾸면 S3 칸을 지움', async () => {
    const st = await S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { ...s3, endpoint: 'http://minio.lan:9000/', prefix: '/team/axlab/' } });
    expect(st.s3).toEqual({ endpoint: 'http://minio.lan:9000', bucket: 'axlab-ws', region: 'us-east-1', accessKeyId: 'AKIAEXAMPLE', prefix: 'team/axlab', hasSecret: true, secretLast4: '0123', unreadable: false });
    expect(JSON.stringify(st)).not.toContain(S3_SECRET);
    const row = getDb().select().from(schema.courseRunpod).get()!;
    expect(row.s3SecretEnc).not.toContain(S3_SECRET);
    expect(S.runpodS3Secret('c1')).toBe(S3_SECRET);
    // 비밀 키 비우고 버킷만 바꿈 → 비밀 키 유지
    expect((await S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { bucket: 'axlab-ws2' } })).s3).toMatchObject({ bucket: 'axlab-ws2', hasSecret: true });
    expect(S.runpodS3Secret('c1')).toBe(S3_SECRET);
    expect(await S.saveRunpodSettings(T1, 'c1', { persistence: 'none' })).toMatchObject({ persistence: 'none', s3: null });
    expect(S.runpodS3Secret('c1')).toBeNull();
    expect(getDb().select().from(schema.courseRunpod).get()).toMatchObject({ s3Endpoint: null, s3AccessKeyId: null, s3SecretEnc: null });
    // 다른 방식에서 s3 칸을 보내도 남기지 않는다
    expect((await S.saveRunpodSettings(T1, 'c1', { persistence: 'none', s3 })).s3).toBeNull();
  });

  test('네트워크 볼륨: 데이터센터 필수·형식, 크기 기본 10·범위, 볼륨을 못 만드는(storageSupport false) 곳 거부', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 'volume', volume: { dataCenterId: 'US-XX-1' } }))).toEqual({ status: 400, message: S.VOLUME_DC_NO_STORAGE });
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 'volume', volume: { dataCenterId: 'AP-IN-3' } }))).toEqual({ status: 400, message: S.VOLUME_DC_NO_STORAGE });
    expect((await S.listRunpodDatacenters(A1, 'c1')).map((d) => d.id)).toEqual(['EU-RO-1']);
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 'volume' }))).toEqual({ status: 400, message: S.VOLUME_REQUIRED });
    expect(await err(() => S.saveRunpodSettings(T1, 'c1', { persistence: 'volume', volume: { dataCenterId: 'eu ro 1' } }))).toEqual({ status: 400, message: S.BAD_VOLUME });
    expect(await statusOf(() => S.saveRunpodSettings(T1, 'c1', { persistence: 'volume', volume: { dataCenterId: 'EU-RO-1', sizeGb: 9 } }))).toBe(400);
    expect(await S.saveRunpodSettings(T1, 'c1', { persistence: 'volume', volume: { dataCenterId: 'EU-RO-1' } })).toMatchObject({ persistence: 'volume', volume: { dataCenterId: 'EU-RO-1', sizeGb: 10 } });
  });

  test('범위가 좁아지기 전에 저장된 CPU 디스크·볼륨 크기는 지금 범위로 읽고, 다른 칸을 저장할 수 있다', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    await S.saveRunpodSettings(T1, 'c1', { image: CPU, persistence: 'volume', volume: { dataCenterId: 'EU-RO-1' } });
    getDb().update(schema.courseRunpod).set({ diskGb: 200, volumeSizeGb: 1 }).where(eq(schema.courseRunpod.courseId, 'c1')).run();
    expect(S.runpodSettingsFor('c1')).toMatchObject({ diskGb: 20, volume: { sizeGb: 10 } });
    expect(await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 15 })).toMatchObject({ idleMinutes: 15, diskGb: 20, volume: { sizeGb: 10 } });
  });

  test('보존 없음: 추가 칸 없이 저장', async () => {
    expect(await S.saveRunpodSettings(T1, 'c1', { persistence: 'none' })).toMatchObject({ persistence: 'none', s3: null, volume: null });
  });
});

describe('권한·감사', () => {
  test('강사만 저장·방식 바꾸기, 보조강사는 읽기, 학습자·다른 과정 강사 403', async () => {
    expect(S.getRunpodSettings(A1, 'c1').saved).toBe(false);
    expect(await statusOf(() => S.saveRunpodSettings(A1, 'c1', { idleMinutes: 10 }))).toBe(403);
    expect(await statusOf(() => S.setLabBackend(A1, 'c1', 'runpod'))).toBe(403);
    for (const who of [S1, T2]) {
      expect(await statusOf(() => S.getRunpodSettings(who, 'c1'))).toBe(403);
      expect(await statusOf(() => S.saveRunpodSettings(who, 'c1', {}))).toBe(403);
      expect(await statusOf(() => S.setLabBackend(who, 'c1', 'runpod'))).toBe(403);
    }
    expect(getDb().select().from(schema.courseRunpod).all()).toHaveLength(0);
  });

  test('보조강사에게는 S3 접근 키 id 도 끝 4자리만(강사는 전체)', async () => {
    await S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { endpoint: 'https://s3.example.com', bucket: 'axlab-ws', accessKeyId: 'AKIAEXAMPLE1234', secretAccessKey: S3_SECRET } });
    expect(S.getRunpodSettings(T1, 'c1').s3?.accessKeyId).toBe('AKIAEXAMPLE1234');
    const a = S.getRunpodSettings(A1, 'c1');
    expect(a.s3?.accessKeyId).toBe('••••1234');
    expect(JSON.stringify(a)).not.toContain('AKIAEXAMPLE');
    current = { userId: 'a1', name: 'a1', kind: 'account' };
    expect(await (await settingsRoute.GET(req('GET'), ctx('c1'))).text()).not.toContain('AKIAEXAMPLE');
  });

  test('저장 감사: 바뀐 칸 이름만, S3 비밀 키 없음. 안 바뀌면 다시 남기지 않음', async () => {
    await S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { endpoint: 'https://s3.example.com', bucket: 'axlab-ws', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: S3_SECRET }, idleMinutes: 20 });
    await S.saveRunpodSettings(T1, 'c1', { idleMinutes: 20 });
    const a = auditRows('runpod.settings_saved');
    expect(a).toHaveLength(1);
    expect(metaOf(a[0])?.changed).toEqual(expect.arrayContaining(['persistence', 's3', 'idleMinutes']));
    expect(JSON.stringify(a)).not.toContain(S3_SECRET);
  });

  test('실습 방식: client ↔ runpod, 과정 응답에 보이고 감사·프레임 알림, 이상한 값 400', async () => {
    expect(getCourseForViewer('c1', 't1')!.course.labBackend).toBe('client');
    // 키·설정을 저장하기 전에는 RunPod 로 못 바꾼다
    expect(await err(() => S.setLabBackend(T1, 'c1', 'runpod'))).toEqual({ status: 400, message: S.RUNPOD_NOT_READY });
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(await err(() => S.setLabBackend(T1, 'c1', 'runpod'))).toEqual({ status: 400, message: S.RUNPOD_NOT_READY });
    await S.saveRunpodSettings(T1, 'c1', {});
    expect(S.setLabBackend(T1, 'c1', 'runpod')).toEqual({ labBackend: 'runpod' });
    expect(getCourseForViewer('c1', 't1')!.course.labBackend).toBe('runpod');
    expect(S.getRunpodSettings(A1, 'c1').labBackend).toBe('runpod');
    expect(notify).toHaveBeenCalledWith('c1');
    const a = auditRows('course.settings').filter((r) => metaOf(r)?.changed?.includes('labBackend'));
    expect(a).toHaveLength(1);
    expect(await statusOf(() => S.setLabBackend(T1, 'c1', 'k3s'))).toBe(400);
    S.setLabBackend(T1, 'c1', 'runpod');
    expect(auditRows('course.settings').filter((r) => metaOf(r)?.changed?.includes('labBackend'))).toHaveLength(1);
  });

  test('라우트: GET(보조강사)·PUT·PATCH, 다른 출처 거부', async () => {
    current = { userId: 'a1', name: 'a1', kind: 'account' };
    expect((await settingsRoute.GET(req('GET'), ctx('c1'))).status).toBe(200);
    expect((await settingsRoute.PUT(req('PUT', { idleMinutes: 10 }), ctx('c1'))).status).toBe(403);
    current = { userId: 't1', name: 't1', kind: 'account' };
    const r = await settingsRoute.PUT(req('PUT', { idleMinutes: 10 }), ctx('c1'));
    expect(r.status).toBe(200);
    expect((await r.json()).settings.idleMinutes).toBe(10);
    expect((await settingsRoute.PATCH(req('PATCH', { labBackend: 'runpod' }), ctx('c1'))).status).toBe(400);
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(await (await settingsRoute.PATCH(req('PATCH', { labBackend: 'runpod' }), ctx('c1'))).json()).toEqual({ labBackend: 'runpod' });
    const xo = new Request('http://localhost/api/courses/c1/runpod/settings', { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, body: '{}' });
    expect((await settingsRoute.PUT(xo, ctx('c1'))).status).toBe(403);
    current = null;
    expect((await settingsRoute.GET(req('GET'), ctx('c1'))).status).toBe(401);
  });
});

describe('RunPod 관리 키', () => {
  test('계정 조회로 확인한 뒤 암호문 저장, 응답·감사·로그·DB 에 평문 없음', async () => {
    expect(await err(() => RK.saveRunpodKey(T1, 'c1', 'rpa_WRONGWRONGWRONGWRONGWRONG'))).toEqual({ status: 400, message: RK.BAD_RUNPOD_KEY });
    expect(getDb().select().from(schema.courseKeys).all()).toHaveLength(0);
    const st = await RK.saveRunpodKey(T1, 'c1', ` ${KEY} `);
    expect(st).toMatchObject({ hasKey: true, last4: KEY.slice(-4), unreadable: false });
    const c = fake.calls.at(-1)!;
    expect(c).toMatchObject({ method: 'GET', path: '/v2/account', auth: `Bearer ${KEY}` });
    expect(c.url).not.toContain(KEY);
    const row = getDb().select().from(schema.courseKeys).get()!;
    expect(row.provider).toBe('runpod');
    expect(row.keyEnc).not.toContain(KEY);
    expect(RK.storedRunpodKey('c1')).toBe(KEY);
    expect(auditRows('keys.runpod_saved')).toHaveLength(1);
    expect(JSON.stringify(auditRows('keys.runpod_saved'))).not.toContain(KEY);
    expect(await logText()).not.toContain(KEY);
  });

  test('형식이 틀리면 400, 연결 안 되면 502 + 연결 문구', async () => {
    expect(await statusOf(() => RK.saveRunpodKey(T1, 'c1', 'short'))).toBe(400);
    expect(await statusOf(() => RK.testRunpodKey(T1, 'c1', 'has space in it 12345'))).toBe(400);
    const prev = process.env.AXLAB_RUNPOD_API;
    process.env.AXLAB_RUNPOD_API = 'http://127.0.0.1:1/v2';
    try {
      expect(await err(() => RK.testRunpodKey(T1, 'c1', KEY))).toEqual({ status: 502, message: RK.RUNPOD_UNREACHABLE });
    } finally {
      process.env.AXLAB_RUNPOD_API = prev;
    }
  });

  test('OpenRouter 관리 키와 따로 저장·삭제된다(provider)', async () => {
    getDb().insert(schema.courseKeys).values({ courseId: 'c1', provider: 'openrouter', keyEnc: 'v1:x:y', last4: 'OR00', savedAt: 1 }).run();
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(LK.getManagementKeyState(T1, 'c1')).toMatchObject({ hasKey: true, last4: 'OR00' });
    expect(RK.getRunpodKeyState(T1, 'c1')).toMatchObject({ hasKey: true, last4: KEY.slice(-4) });
    RK.removeRunpodKey(T1, 'c1');
    expect(RK.getRunpodKeyState(T1, 'c1').hasKey).toBe(false);
    expect(LK.getManagementKeyState(T1, 'c1').hasKey).toBe(true);
    expect(auditRows('keys.runpod_removed')).toHaveLength(1);
    LK.removeManagementKey(T1, 'c1');
    expect(getDb().select().from(schema.courseKeys).all()).toHaveLength(0);
  });

  test('켜진 파드가 있는 동안 다른 RunPod 계정 키로 못 바꾼다(같은 계정 키 교체는 됨), 파드가 없으면 바꿀 수 있다', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    expect(getDb().select().from(schema.courseKeys).get()!.accountId).toBe('user-1');
    getDb().insert(schema.runpodPods).values({ courseId: 'c1', userId: 's1', podId: 'p1', name: 'axlab-x-1', status: 'RUNNING', image: CPU, startedAt: 1, lastActivityAt: 1 }).run();
    // 같은 계정의 다른 키(가짜 서버는 아무 키나 user-1) → 허용
    const SAME = 'rpa_' + 'SAMEACCOUNTKEY0123456789ABCDEFGH';
    fake.key = SAME;
    await RK.saveRunpodKey(T1, 'c1', SAME);
    // 다른 계정 키 → 409
    const OTHER = 'rpa_' + 'OTHERACCOUNTKEY0123456789ABCDEFG';
    fake.key = OTHER;
    fake.rest.set('GET /account', { body: { id: 'user-2' } });
    expect(await err(() => RK.saveRunpodKey(T1, 'c1', OTHER))).toEqual({ status: 409, message: RK.OTHER_ACCOUNT_WHILE_RUNNING });
    expect(RK.storedRunpodKey('c1')).toBe(SAME);
    getDb().update(schema.runpodPods).set({ stoppedAt: 2 }).run();
    await RK.saveRunpodKey(T1, 'c1', OTHER);
    expect(getDb().select().from(schema.courseKeys).get()!.accountId).toBe('user-2');
  });

  test('켜진 파드가 있으면 키를 지우지 않는다(정리기가 끌 수 있게) — 문구에 "모두 정지" 안내', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    getDb().insert(schema.runpodPods).values({ courseId: 'c1', userId: 's1', podId: 'p1', name: 'axlab-x-1', status: 'RUNNING', image: CPU, startedAt: 1, lastActivityAt: 1 }).run();
    expect(await err(() => RK.removeRunpodKey(T1, 'c1'))).toEqual({ status: 409, message: RK.PODS_STILL_RUNNING });
    expect(RK.PODS_STILL_RUNNING).toContain('모두 정지');
    getDb().update(schema.runpodPods).set({ stoppedAt: 2 }).run();
    RK.removeRunpodKey(T1, 'c1');
    expect(RK.getRunpodKeyState(T1, 'c1').hasKey).toBe(false);
  });

  test('권한: 강사만 저장·확인·삭제, 보조강사 상태만, 학습자·다른 과정 403', async () => {
    for (const who of [A1, S1, T2]) {
      expect(await statusOf(() => RK.saveRunpodKey(who, 'c1', KEY))).toBe(403);
      expect(await statusOf(() => RK.testRunpodKey(who, 'c1', KEY))).toBe(403);
      expect(await statusOf(() => RK.removeRunpodKey(who, 'c1'))).toBe(403);
    }
    expect(RK.getRunpodKeyState(A1, 'c1').hasKey).toBe(false);
    expect(await statusOf(() => RK.getRunpodKeyState(S1, 'c1'))).toBe(403);
    expect(fake.calls).toHaveLength(0);
  });

  test('저장된 키 없이 시험 → 409 안내', async () => {
    expect(await err(() => RK.testRunpodKey(T1, 'c1'))).toEqual({ status: 409, message: RK.NO_RUNPOD_KEY });
    expect(() => RK.storedRunpodKey('c1')).toThrow(RK.NO_RUNPOD_KEY);
  });

  test('라우트: /keys/runpod PUT·POST·DELETE, GET /keys 에 runpod 상태(키 값 없음)', async () => {
    const put = await runpodKeyRoute.PUT(req('PUT', { key: KEY }), ctx('c1'));
    expect(put.status).toBe(200);
    const body = await put.text();
    expect(body).not.toContain(KEY);
    expect(JSON.parse(body).management.last4).toBe(KEY.slice(-4));
    expect(await (await runpodKeyRoute.POST(req('POST', {}), ctx('c1'))).json()).toEqual({ ok: true });
    const all = await (await keysRoute.GET(req('GET'), ctx('c1'))).text();
    expect(all).not.toContain(KEY);
    expect(JSON.parse(all)).toMatchObject({ management: { hasKey: false }, runpod: { hasKey: true, last4: KEY.slice(-4) } });
    expect((await runpodKeyRoute.DELETE(req('DELETE'), ctx('c1'))).status).toBe(200);
    expect(RK.getRunpodKeyState(T1, 'c1').hasKey).toBe(false);
  });
});

describe('화면 왕복(Task 5) — 설정 화면이 보내는 본문 그대로 저장되고, 목록·전달 방식 라우트', async () => {
  const V2 = await import('@/lib/course/runpod-view');
  const gpuRoute = await import('@/app/api/courses/[id]/runpod/gpu-types/route');
  const dcRoute = await import('@/app/api/courses/[id]/runpod/datacenters/route');
  const deliveryRoute = await import('@/app/api/courses/[id]/runpod/delivery/route');

  test('기본값 → 화면 초안 → 저장 본문이 그대로 저장되고, 다시 읽은 값이 같다(CPU·보존 없음)', async () => {
    const before = S.getRunpodSettings(T1, 'c1');
    const saved = await S.saveRunpodSettings(T1, 'c1', V2.rpSaveBody(V2.rpDraftOf(before)));
    expect({ ...saved, saved: true }).toEqual({ ...before, saved: true });
    expect(V2.rpDraftDirty(V2.rpDraftOf(saved), saved)).toBe(false);
  });

  test('GPU·S3: 우선순위 순서·커뮤니티·S3 칸이 왕복되고 비밀 키는 끝 4자리만 — 비밀 키 칸을 비워 다시 저장하면 그대로', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    const d0 = V2.rpWithImage(V2.rpDraftOf(S.getRunpodSettings(T1, 'c1')), GPU);
    expect(d0.diskGb).toBe('40');
    const d = { ...d0, gpuTypes: ['NVIDIA A40', 'NVIDIA GeForce RTX 4090'], communityFallback: true, persistence: 's3' as const,
      s3: { endpoint: 'https://s3.example.com', bucket: 'my-bucket', region: 'ap-northeast-2', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: S3_SECRET, prefix: 'lab' } };
    expect(V2.rpDraftProblems(d, null)).toEqual({});
    const s1 = await S.saveRunpodSettings(T1, 'c1', V2.rpSaveBody(d));
    expect(s1).toMatchObject({ image: GPU, gpuTypes: ['NVIDIA A40', 'NVIDIA GeForce RTX 4090'], communityFallback: true, diskGb: 40, persistence: 's3' });
    expect(s1.s3).toMatchObject({ endpoint: 'https://s3.example.com', bucket: 'my-bucket', hasSecret: true, secretLast4: S3_SECRET.slice(-4) });
    expect(JSON.stringify(s1)).not.toContain(S3_SECRET);
    const again = V2.rpDraftOf(s1);
    expect(again.s3.secretAccessKey).toBe('');
    expect(V2.rpSaveBody(again).s3).not.toHaveProperty('secretAccessKey');
    expect(V2.rpDraftProblems(again, s1)).toEqual({});
    const s2 = await S.saveRunpodSettings(T1, 'c1', V2.rpSaveBody({ ...again, gpuTypes: ['NVIDIA GeForce RTX 4090', 'NVIDIA A40'] }));
    expect(s2.gpuTypes).toEqual(['NVIDIA GeForce RTX 4090', 'NVIDIA A40']);
    expect(s2.s3?.hasSecret).toBe(true);
  });

  test('화면 문구가 서버 문구와 같다(필수 칸 안내)', () => {
    expect(V2.RP_S3_REQUIRED).toBe(S.S3_REQUIRED);
    expect(V2.RP_VOLUME_REQUIRED).toBe(S.VOLUME_REQUIRED);
    expect(V2.RP_GPU_TYPES_REQUIRED).toBe(S.GPU_TYPES_REQUIRED);
  });

  test('GPU 종류·데이터센터 목록: 강사·보조강사는 받고(NVIDIA 만 · 볼륨 되는 곳만) 교육생은 403', async () => {
    await RK.saveRunpodKey(T1, 'c1', KEY);
    current = { userId: 'a1', name: 'a1', kind: 'account' };
    const g = await (await gpuRoute.GET(req('GET'), ctx('c1'))).json();
    expect(g.gpuTypes.map((x: { id: string }) => x.id).sort()).toEqual(['NVIDIA A40', 'NVIDIA GeForce RTX 4090']);
    const dc = await (await dcRoute.GET(req('GET'), ctx('c1'))).json();
    expect(dc.datacenters.map((x: { id: string }) => x.id)).toEqual(['EU-RO-1']);
    const del = await (await deliveryRoute.GET(req('GET'), ctx('c1'))).json();
    expect(del.delivery).toMatchObject({ mode: expect.stringMatching(/^(none|public)$/) });
    current = { userId: 's1', name: 's1', kind: 'account' };
    expect((await gpuRoute.GET(req('GET'), ctx('c1'))).status).toBe(403);
    expect((await dcRoute.GET(req('GET'), ctx('c1'))).status).toBe(403);
    expect((await deliveryRoute.GET(req('GET'), ctx('c1'))).status).toBe(403);
    const calls = fake.calls.map((c) => c.url).join(' ');
    expect(calls).not.toContain(KEY);
  });
});

describe('S3 연결 시험 — 저장하지 않은 값(리뷰 Task 5 1차)', () => {
  test('빠진 칸·빈 비밀 키는 저장된 값, 적은 칸은 그 값 · 형식이 틀리면 400 · 저장된 것이 없으면 필수 칸 안내', async () => {
    expect(await err(() => S.resolveS3Draft('c1', { endpoint: 'https://s3.example.com', bucket: 'b-1', accessKeyId: 'AK1' }))).toEqual({ status: 400, message: S.S3_REQUIRED });
    await S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { endpoint: 'https://s3.example.com', bucket: 'saved-b', accessKeyId: 'AKSAVED', secretAccessKey: S3_SECRET } });
    const d = await S.resolveS3Draft('c1', { bucket: 'draft-b', region: 'ap-northeast-2' });
    expect(d).toMatchObject({ endpoint: 'https://s3.example.com', bucket: 'draft-b', region: 'ap-northeast-2', accessKeyId: 'AKSAVED', secretAccessKey: S3_SECRET, prefix: 'axlab' });
    expect((await S.resolveS3Draft('c1', { secretAccessKey: 'NEWSECRET-123456' })).secretAccessKey).toBe('NEWSECRET-123456');
    expect(await statusOf(() => S.resolveS3Draft('c1', { bucket: 'Bad_Bucket' }))).toBe(400);
    expect(await statusOf(() => S.resolveS3Draft('c1', { endpoint: 'ftp://x' }))).toBe(400);
  });
});
