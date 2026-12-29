import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { startFakeS3, type FakeS3 } from './helpers/fake-s3';

// 실습 자료·실습 환경 파일·스냅샷 주소(src/server/runpod/delivery.ts·pyproject.ts): S3 / 공개 주소 / 없음 세 모드,
// 교육생 키 분리·만료 7일·내용 주소 재업로드, 공개 주소 서명 토큰(버전 고정·만료·변조 거부), 프리셋 pyproject, 올린 pyproject 검사·권한·감사.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: () => {} }));

// 가짜 S3 가 127.0.0.1(http) — 내부 주소 예외(시험 전용). 주소 검사는 tests/runpod-s3-guard.test.ts
process.env.AXLAB_S3_ALLOW_PRIVATE = 'true';
const tmp = withTempDb();
const AK = 'DELIVERYACCESS01';
const SECRET = 'DeliverySecret/abcdefghijklmnop0123456789';
let s3: FakeS3;
beforeAll(async () => {
  s3 = await startFakeS3({ bucket: 'axlab-bucket', accessKeyId: AK, secret: SECRET });
});
afterAll(async () => {
  await s3.close();
  delete process.env.AXLAB_PUBLIC_URL;
  tmp.cleanup();
});

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const S = await import('@/server/runpod/settings');
const D = await import('@/server/runpod/delivery');
const PY = await import('@/server/runpod/pyproject');
const M = await import('@/server/materials');
const P = await import('@/server/practice');
const { CourseError } = await import('@/server/courses');
const { flushLog } = await import('@/server/log');
const fetchRoute = await import('@/app/api/runpod/fetch/[token]/route');
const pyRoute = await import('@/app/api/courses/[id]/runpod/pyproject/route');
const s3TestRoute = await import('@/app/api/courses/[id]/runpod/s3-test/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, accountKind: 'instructor' | 'learner' = 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
const member = (courseId: string, userId: string, role: 'instructor' | 'assistant' | 'learner') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
addUser('t1', 'instructor');
addUser('a1');
addUser('s1');
addUser('s2');
getDb().insert(schema.courses).values({ id: 'c1', name: 'AI', startDate: '2026-11-01', endDate: '2026-11-30' }).run();
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c1', 's2', 'learner');

const V = (userId: string) => ({ userId, name: userId, kind: 'account' as const });
const T1 = V('t1');
const A1 = V('a1');
const S1 = V('s1');

const err = async (fn: () => unknown): Promise<{ status: number; message: string } | 'ok'> => {
  try {
    await fn();
    return 'ok';
  } catch (e) {
    if (e instanceof CourseError) return { status: e.status, message: e.message };
    throw e;
  }
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const tokenOf = (url: string) => new URL(url).pathname.split('/').pop()!;
const fetchUrl = (url: string) => fetchRoute.GET(new Request(url), { params: Promise.resolve({ token: tokenOf(url) }) });
const get = async (url: string) => {
  const r = await fetch(url);
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
};
const logText = async () => {
  await flushLog();
  const f = join(tmp.dir, 'logs', 'axlab.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};
const useS3 = (prefix?: string) =>
  S.saveRunpodSettings(T1, 'c1', { persistence: 's3', s3: { endpoint: s3.endpoint, bucket: 'axlab-bucket', accessKeyId: AK, secretAccessKey: SECRET, ...(prefix ? { prefix } : {}) } });
const uploadMat = (text: string) => M.uploadMaterials(T1, 'c1', [{ name: 'lab.py', data: Buffer.from(text) }]);
const tarHas = (gz: Buffer, text: string) => gunzipSync(gz).toString('latin1').includes(text);
// 미리 올리기(kickDeliveryUpload)는 늦은 import 뒤 기다리지 않고 돈다 — 끝날 때까지
const settle = async () => {
  await new Promise((r) => setTimeout(r, 30));
  await D.uploadsIdleForTests();
};
const NONE_STATUS = { shared: 'none', pyproject: 'none' };
const retainDir = () => join(tmp.dir, 'runpod-fetch', 'c1');
/** 보관본 mtime 을 25시간 전으로(24시간 지남 흉내) */
const ageRetained = () => {
  if (!existsSync(retainDir())) return;
  const t = new Date(Date.now() - 25 * 3600_000);
  for (const n of readdirSync(retainDir())) utimesSync(join(retainDir(), n), t, t);
};

beforeEach(async () => {
  await settle();
  current = { userId: 't1', name: 't1', kind: 'account' };
  delete process.env.AXLAB_PUBLIC_URL;
  getDb().delete(schema.courseRunpod).run();
  getDb().delete(schema.runpodPyproject).run();
  getDb().delete(schema.auditEvents).run();
  // data 프리셋 = pandas·numpy·matplotlib·seaborn → 프리셋 pyproject 가 있다(base 는 없음)
  getDb().update(schema.courses).set({ labBackend: 'runpod', practicePreset: 'data', practiceExtra: [] }).run();
  if (M.currentMaterials('c1')) M.removeMaterials(T1, 'c1');
  s3.objects.clear();
  s3.requests.length = 0;
  s3.missingCode = 404;
  s3.failPuts = false;
  s3.releasePuts();
  D.resetDeliveryCacheForTests();
  D.setInlineUploadMaxForTests(null);
});

describe('none 모드', () => {
  test('S3 도 공개 주소도 없으면 주소 없음(자료가 있어도), 까닭 no_public_url', async () => {
    await uploadMat('print(1)');
    expect(await D.deliveryUrls('c1', 's1')).toEqual({ mode: 'none', status: NONE_STATUS });
    expect(D.deliveryStatus('c1')).toMatchObject({ mode: 'none', reason: 'no_public_url', ...NONE_STATUS });
  });

  test('볼륨 보존·공개 주소 없음도 none', async () => {
    getDb().insert(schema.courseRunpod).values({
      courseId: 'c1', image: 'baem1n/lms-runpod-cpu-lab:261108', diskGb: 20, persistence: 'volume', volumeDataCenterId: 'EU-RO-1', volumeSizeGb: 10,
      idleMinutes: 30, budgetUsd: 50, maxPods: 50, maxHours: 8, updatedAt: Date.now(),
    }).run();
    expect(await D.deliveryUrls('c1', 's1')).toEqual({ mode: 'none', status: NONE_STATUS });
  });

  test('공개 주소가 http·사설 IP·내부 이름이면 none(파드가 닿지 못한다) — 까닭을 알려 준다', async () => {
    await uploadMat('print(1)');
    const cases: [string, string][] = [
      ['http://lms.example.com', 'public_url_not_https'],
      ['http://192.168.0.145:3000', 'public_url_not_https'],
      ['https://192.168.0.145:3000', 'public_url_private'],
      ['https://10.1.2.3', 'public_url_private'],
      ['https://[fd00::1]', 'public_url_private'],
      ['https://localhost:3000', 'public_url_private'],
      ['https://axlab.local', 'public_url_private'],
      ['https://lms.lan', 'public_url_private'],
      ['https://myserver', 'public_url_private'],
    ];
    for (const [url, reason] of cases) {
      process.env.AXLAB_PUBLIC_URL = url;
      expect(await D.deliveryUrls('c1', 's1')).toEqual({ mode: 'none', status: NONE_STATUS });
      expect(D.deliveryStatus('c1')).toMatchObject({ mode: 'none', reason });
    }
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
    expect(D.deliveryStatus('c1')).toMatchObject({ mode: 'public', shared: 'ready', pyproject: 'ready' });
    // 공개 IP https 는 된다
    process.env.AXLAB_PUBLIC_URL = 'https://203.0.114.10';
    expect(D.deliveryStatus('c1').mode).toBe('public');
  });
});

describe('S3 모드', () => {
  test('교육생마다 다른 스냅샷 키, 만료 604800, 없는 키 코드 404 403, 서명 URL 로 실제 GET·PUT', async () => {
    await useS3();
    const a = await D.deliveryUrls('c1', 's1');
    const b = await D.deliveryUrls('c1', 's2');
    expect(a.mode).toBe('s3');
    expect(a.WS_RESTORE_FRESH_CODES).toBe('404 403');
    const path = (u?: string) => new URL(u!).pathname;
    expect(path(a.WS_RESTORE_URL)).toBe('/axlab-bucket/axlab/c1/s1/workspace.tar.gz');
    expect(path(a.WS_UPLOAD_URL)).toBe('/axlab-bucket/axlab/c1/s1/workspace.tar.gz');
    expect(path(b.WS_RESTORE_URL)).toBe('/axlab-bucket/axlab/c1/s2/workspace.tar.gz');
    for (const u of [a.WS_RESTORE_URL, a.WS_UPLOAD_URL, a.WS_PYPROJECT_URL]) expect(new URL(u!).searchParams.get('X-Amz-Expires')).toBe('604800');
    // 파드에는 자격증명이 가지 않는다(서명 URL 만)
    expect(JSON.stringify(a)).not.toContain(SECRET);

    expect((await get(a.WS_RESTORE_URL!)).status).toBe(404);
    const put = await fetch(a.WS_UPLOAD_URL!, { method: 'PUT', body: 'snapshot-s1' });
    expect(put.status).toBe(200);
    expect((await get(a.WS_RESTORE_URL!)).body.toString()).toBe('snapshot-s1');
    // s1 의 URL 로 s2 키를 못 건드린다(서명이 키에 묶임)
    const forged = new URL(a.WS_UPLOAD_URL!);
    forged.pathname = '/axlab-bucket/axlab/c1/s2/workspace.tar.gz';
    expect((await fetch(forged, { method: 'PUT', body: 'x' })).status).toBe(403);
  });

  test('접두사를 바꾸면 키도 그 아래', async () => {
    await useS3('team/2026');
    const a = await D.deliveryUrls('c1', 's1');
    expect(new URL(a.WS_RESTORE_URL!).pathname).toBe('/axlab-bucket/team/2026/c1/s1/workspace.tar.gz');
  });

  test('S3 로 바꾸면·자료가 바뀌면 미리 올린다 — 열기는 올린 것을 쓰고 다시 올리지 않음', async () => {
    const m1 = await uploadMat('print("v1")');
    await useS3();
    await settle();
    expect(s3.objects.has(`axlab/c1/shared/materials-${m1.sha256}.tar.gz`)).toBe(true);
    expect([...s3.objects.keys()].some((k) => /^axlab\/c1\/shared\/pyproject-[0-9a-f]{16}\.toml$/.test(k))).toBe(true);
    expect(D.deliveryStatus('c1')).toMatchObject({ mode: 's3', shared: 'ready', pyproject: 'ready' });
    const m2 = await uploadMat('print("v2")');
    await settle();
    expect(s3.objects.has(`axlab/c1/shared/materials-${m2.sha256}.tar.gz`)).toBe(true);
    // 프리셋을 바꾸면 pyproject 도
    const before = s3.objects.size;
    P.savePractice(T1, 'c1', { preset: 'web' });
    await settle();
    expect(s3.objects.size).toBe(before + 1);
    s3.requests.length = 0;
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.status).toEqual({ shared: 'ready', pyproject: 'ready' });
    expect(a.WS_SHARED_VERSION).toBe(`v${m2.version}-${m2.sha256.slice(0, 12)}`);
    expect(s3.requests).toHaveLength(0); // 60초 안의 기억은 믿는다
  });

  test('자료·프리셋 pyproject 를 presigned GET 으로, 올린 기억은 60초 뒤 HEAD 로 다시 확인(지워졌으면 다시 올림)', async () => {
    await useS3();
    const m = await uploadMat('print("v1")');
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.WS_SHARED_VERSION).toBe(`v${m.version}-${m.sha256.slice(0, 12)}`);
    expect(new URL(a.WS_SHARED_URL!).pathname).toBe(`/axlab-bucket/axlab/c1/shared/materials-${m.sha256}.tar.gz`);
    expect(tarHas((await get(a.WS_SHARED_URL!)).body, 'print("v1")')).toBe(true);
    const py = (await get(a.WS_PYPROJECT_URL!)).body.toString();
    expect(py).toContain('"pandas==3.0.6"');
    expect(py).not.toContain('"ipykernel');
    expect(a.WS_UVLOCK_URL).toBeUndefined();

    // 60초 지난 것처럼: 운영자가 객체를 지웠다 → HEAD 로 알아채고 다시 올린다
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    try {
      s3.objects.delete(`axlab/c1/shared/materials-${m.sha256}.tar.gz`);
      s3.requests.length = 0;
      const b = await D.deliveryUrls('c1', 's1');
      expect(b.status.shared).toBe('ready');
      expect(s3.requests.filter((r) => r.key.includes('materials-')).map((r) => r.method)).toEqual(['HEAD', 'HEAD', 'PUT']);
      expect(s3.objects.has(`axlab/c1/shared/materials-${m.sha256}.tar.gz`)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    // 재시작 뒤(기억 없음)에는 HEAD 만
    D.resetDeliveryCacheForTests();
    s3.requests.length = 0;
    await D.deliveryUrls('c1', 's1');
    expect(s3.requests.map((r) => r.method)).toEqual(['HEAD', 'HEAD']);
  });

  test('50MB 넘는 자료는 열기가 기다리지 않는다 — 올리는 중이면 자료 없이 열고 status uploading, 끝나면 다음 열기에 주소', async () => {
    await useS3();
    await settle();
    D.setInlineUploadMaxForTests(0); // 모든 자료를 "큰 자료"로
    s3.holdPuts = true;
    const m = await uploadMat('print("big")');
    await new Promise((r) => setTimeout(r, 30));
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.status.shared).toBe('uploading');
    expect(a.WS_SHARED_URL).toBeUndefined();
    expect(a.WS_SHARED_VERSION).toBeUndefined();
    expect(a.WS_RESTORE_URL).toBeTruthy(); // 스냅샷 보존은 그대로
    expect(D.deliveryStatus('c1').shared).toBe('uploading');
    expect(D.MATERIALS_UPLOADING).toBe('자료를 올리는 중이에요 — 잠시 뒤 다시 열면 받아요');
    s3.releasePuts();
    await settle();
    const b = await D.deliveryUrls('c1', 's1');
    expect(b.status.shared).toBe('ready');
    expect(b.WS_SHARED_VERSION).toBe(`v${m.version}-${m.sha256.slice(0, 12)}`);
  });

  test('자료가 바뀌면 새 키로 다시 올리고 버전이 바뀐다', async () => {
    await useS3();
    await uploadMat('print("v1")');
    const a = await D.deliveryUrls('c1', 's1');
    const m2 = await uploadMat('print("v2")');
    const b = await D.deliveryUrls('c1', 's1');
    expect(b.WS_SHARED_VERSION).not.toBe(a.WS_SHARED_VERSION);
    expect(b.WS_SHARED_VERSION).toBe(`v${m2.version}-${m2.sha256.slice(0, 12)}`);
    expect(b.WS_SHARED_URL).not.toBe(a.WS_SHARED_URL);
    expect(tarHas((await get(b.WS_SHARED_URL!)).body, 'print("v2")')).toBe(true);
    await settle();
    expect(s3.requests.filter((r) => r.method === 'PUT' && r.key.includes('materials-')).map((r) => r.key)).toContain(`axlab/c1/shared/materials-${m2.sha256}.tar.gz`);
  });

  test('pyproject 를 올리면(uv.lock 포함) 버전이 바뀌어 다시 올리고 WS_UVLOCK_URL 도', async () => {
    await useS3();
    const a = await D.deliveryUrls('c1', 's1');
    PY.savePracticePyproject(T1, 'c1', { pyproject: '[project]\nname = "x"\nversion = "0"\ndependencies = ["httpx==0.28.1"]\n', uvLock: 'version = 1\n\n[[package]]\nname = "httpx"\n' });
    const b = await D.deliveryUrls('c1', 's1');
    expect(b.WS_PYPROJECT_URL).not.toBe(a.WS_PYPROJECT_URL);
    expect((await get(b.WS_PYPROJECT_URL!)).body.toString()).toContain('httpx==0.28.1');
    expect((await get(b.WS_UVLOCK_URL!)).body.toString()).toContain('[[package]]');
  });

  test('base 프리셋·자료 없음이면 보낼 것 없음(스냅샷 주소만)', async () => {
    await useS3();
    P.savePractice(T1, 'c1', { preset: 'base' });
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.status).toEqual(NONE_STATUS);
    expect(a.WS_PYPROJECT_URL).toBeUndefined();
    expect(a.WS_SHARED_URL).toBeUndefined();
    expect(a.WS_RESTORE_URL).toBeTruthy();
  });

  test('실습 기능이 꺼진 과정은 자료를 보내지 않는다', async () => {
    await useS3();
    await uploadMat('print(1)');
    const row = getDb().select({ f: schema.courses.features }).from(schema.courses).where(eq(schema.courses.id, 'c1')).get();
    getDb().update(schema.courses).set({ features: { ...(row?.f ?? {}), practice: false } as never }).run();
    try {
      const a = await D.deliveryUrls('c1', 's1');
      expect(a.WS_SHARED_URL).toBeUndefined();
      expect(a.WS_SHARED_VERSION).toBeUndefined();
    } finally {
      getDb().update(schema.courses).set({ features: row?.f as never }).run();
    }
  });

  test('S3 올리기 실패는 열기를 막지 않는다(status failed, 문구·로그에 비밀 없음), 고치면 다시 시도', async () => {
    await useS3();
    await settle();
    s3.failPuts = true;
    await uploadMat('print(1)');
    await settle();
    expect(D.deliveryStatus('c1').shared).toBe('failed');
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.status.shared).toBe('failed');
    expect(a.WS_SHARED_URL).toBeUndefined();
    expect(a.WS_RESTORE_URL).toBeTruthy();
    s3.failPuts = false;
    expect((await D.deliveryUrls('c1', 's1')).WS_SHARED_URL).toBeTruthy();
    const logs = await logText();
    expect(logs).toContain('runpod s3 upload failed');
    expect(logs).not.toContain(SECRET);
    expect(logs).not.toContain('X-Amz-Signature');
  });

  test('pyproject 와 uv.lock 은 함께만 — 락 올리기가 실패하면 둘 다 빼고 status failed', async () => {
    await useS3();
    await settle();
    s3.failPuts = true;
    PY.savePracticePyproject(T1, 'c1', { pyproject: '[project]\nname = "x"\nversion = "0"\n', uvLock: 'version = 1\n[[package]]\nname = "x"\n' });
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.status.pyproject).toBe('failed');
    expect(a.WS_PYPROJECT_URL).toBeUndefined();
    expect(a.WS_UVLOCK_URL).toBeUndefined();
  });

  test('저장된 비밀 키를 풀 수 없으면 400(보존 없이 조용히 열지 않는다)', async () => {
    await useS3();
    getDb().update(schema.courseRunpod).set({ s3SecretEnc: 'v1:broken:broken' }).run();
    expect(await err(() => D.deliveryUrls('c1', 's1'))).toEqual({ status: 400, message: D.S3_UNREADABLE });
    expect(D.deliveryStatus('c1')).toMatchObject({ mode: 's3', reason: 's3_unreadable' });
  });

  test('올린 키 기억은 500개까지(LRU)', async () => {
    await useS3();
    for (let i = 0; i < 505; i++) {
      PY.savePracticePyproject(T1, 'c1', { pyproject: `[project]\nname = "x${i}"\nversion = "0"\n` });
    }
    await settle();
    // 처음 것은 잊었다 → 상태 pending, 마지막 것은 ready
    getDb().delete(schema.runpodPyproject).run();
    PY.savePracticePyproject(T1, 'c1', { pyproject: '[project]\nname = "x0"\nversion = "0"\n' });
    expect(D.deliveryStatus('c1').pyproject).not.toBe('ready');
  }, 30_000);

  test('상태 화면 함수: 강사·보조강사만', async () => {
    expect(D.getDeliveryStatus(A1, 'c1').mode).toBe('none');
    expect(await err(() => D.getDeliveryStatus(S1, 'c1'))).toMatchObject({ status: 403 });
  });

  test('연결 시험 라우트: 강사만, 저장된 설정으로', async () => {
    await useS3();
    const call = () => s3TestRoute.POST(new Request('http://localhost/api/courses/c1/runpod/s3-test', { method: 'POST' }), ctx('c1'));
    const r = await call();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ result: { ok: true } });
    current = { userId: 'a1', name: 'a1', kind: 'account' };
    expect((await call()).status).toBe(403);
    current = { userId: 's1', name: 's1', kind: 'account' };
    expect((await call()).status).toBe(403);
    current = { userId: 't1', name: 't1', kind: 'account' };
    getDb().delete(schema.courseRunpod).run();
    expect((await call()).status).toBe(400);
  });
});

describe('공개 주소 모드', () => {
  test('S3 가 아니고 AXLAB_PUBLIC_URL 이 공개 https 면 서버 서명 주소, 스냅샷 주소 없음', async () => {
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
    const m = await uploadMat('print("pub")');
    const a = await D.deliveryUrls('c1', 's1');
    expect(a.mode).toBe('public');
    expect(a.status).toEqual({ shared: 'ready', pyproject: 'ready' });
    expect(a.WS_RESTORE_URL).toBeUndefined();
    expect(a.WS_UPLOAD_URL).toBeUndefined();
    expect(a.WS_RESTORE_FRESH_CODES).toBeUndefined();
    expect(a.WS_UVLOCK_URL).toBeUndefined();
    expect(a.WS_SHARED_VERSION).toBe(`v${m.version}-${m.sha256.slice(0, 12)}`);
    expect(a.WS_SHARED_URL).toMatch(/^https:\/\/lms\.example\.com\/api\/runpod\/fetch\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const shared = await fetchUrl(a.WS_SHARED_URL!);
    expect(shared.status).toBe(200);
    expect(shared.headers.get('content-type')).toBe('application/gzip');
    expect(tarHas(Buffer.from(await shared.arrayBuffer()), 'print("pub")')).toBe(true);
    const py = await fetchUrl(a.WS_PYPROJECT_URL!);
    expect(py.status).toBe(200);
    expect(await py.text()).toContain('requires-python = ">=3.12"');
  });

  test('토큰: 변조·종류 바꿔치기·만료·과정이 RunPod 아님·공개 주소 없음/http → 404', async () => {
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
    await uploadMat('print("a")');
    const a = await D.deliveryUrls('c1', 's1');
    const url = a.WS_SHARED_URL!;
    const [body, sig] = tokenOf(url).split('.');
    // 서명 첫 글자·마지막 글자 바꿈(마지막 글자는 남는 비트만 달라 같은 바이트로 풀리는 꼴도 거부)
    for (const flipped of [(sig[0] === 'A' ? 'B' : 'A') + sig.slice(1), sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A')]) {
      expect((await fetchRoute.GET(new Request(url), { params: Promise.resolve({ token: `${body}.${flipped}` }) })).status).toBe(404);
    }
    // 내용(종류)을 바꿔 붙이면 서명이 안 맞는다
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...p, k: 'pyproject' })).toString('base64url');
    expect((await fetchRoute.GET(new Request(url), { params: Promise.resolve({ token: `${forged}.${sig}` }) })).status).toBe(404);
    expect((await fetchRoute.GET(new Request(url), { params: Promise.resolve({ token: 'garbage' }) })).status).toBe(404);
    // 만료 7일
    expect(p.e - Date.now()).toBeGreaterThan(604800_000 - 60_000);
    expect(D.verifyFetchToken(tokenOf(url))).not.toBeNull();
    expect(D.verifyFetchToken(tokenOf(url), Date.now() + 604800_000 + 1000)).toBeNull();
    // 과정이 RunPod 가 아니면
    getDb().update(schema.courses).set({ labBackend: 'client' }).run();
    expect((await fetchUrl(url)).status).toBe(404);
    getDb().update(schema.courses).set({ labBackend: 'runpod' }).run();
    // 공개 주소를 없애거나 http 로 바꾸면
    delete process.env.AXLAB_PUBLIC_URL;
    expect((await fetchUrl(url)).status).toBe(404);
    process.env.AXLAB_PUBLIC_URL = 'http://lms.example.com';
    expect((await fetchUrl(url)).status).toBe(404);
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
    expect((await fetchUrl(url)).status).toBe(200);
  });

  test('바뀐 뒤에도 이전 버전은 24시간 받을 수 있다(다시 켜지는 파드), 지나면 404', async () => {
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
    await uploadMat('print("a")');
    const a = await D.deliveryUrls('c1', 's1');
    await uploadMat('print("b")');
    // 이전 자료 — materials.ts 가 원본을 지웠어도 보관본(하드 링크)으로
    const old = await fetchUrl(a.WS_SHARED_URL!);
    expect(old.status).toBe(200);
    expect(tarHas(Buffer.from(await old.arrayBuffer()), 'print("a")')).toBe(true);
    const b = await D.deliveryUrls('c1', 's1');
    expect(tarHas(Buffer.from(await (await fetchUrl(b.WS_SHARED_URL!)).arrayBuffer()), 'print("b")')).toBe(true);
    // pyproject 도
    P.savePractice(T1, 'c1', { preset: 'web' });
    const oldPy = await fetchUrl(a.WS_PYPROJECT_URL!);
    expect(oldPy.status).toBe(200);
    expect(await oldPy.text()).toContain('pandas==3.0.6');
    // 24시간 지나면
    ageRetained();
    expect((await fetchUrl(a.WS_SHARED_URL!)).status).toBe(404);
    expect((await fetchUrl(a.WS_PYPROJECT_URL!)).status).toBe(404);
    // 지금 버전은 그대로(보관본이 아니라 본래 자리에서)
    expect((await fetchUrl(b.WS_SHARED_URL!)).status).toBe(200);
    // 다음 주소 만들 때 지난 보관본을 지운다(지금 버전 것은 남김)
    await D.deliveryUrls('c1', 's1');
    const left = readdirSync(retainDir());
    expect(left).not.toContain(`shared-${a.WS_SHARED_VERSION}`);
    expect(left).toContain(`shared-${b.WS_SHARED_VERSION}`);
    // 자료를 지우면 이전 버전도 내주지 않는다
    M.removeMaterials(T1, 'c1');
    expect((await fetchUrl(b.WS_SHARED_URL!)).status).toBe(404);
  });

  test('uv.lock 이 있으면 WS_UVLOCK_URL, 지우면(프리셋으로) 이전 주소는 24시간 보관본으로', async () => {
    process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
    PY.savePracticePyproject(T1, 'c1', { pyproject: '[project]\nname = "x"\nversion = "0"\n', uvLock: 'version = 1\n[[package]]\nname = "x"\n' });
    const a = await D.deliveryUrls('c1', 's1');
    const lock = await fetchUrl(a.WS_UVLOCK_URL!);
    expect(lock.status).toBe(200);
    expect(await lock.text()).toContain('[[package]]');
    PY.clearPracticePyproject(T1, 'c1');
    expect((await D.deliveryUrls('c1', 's1')).WS_UVLOCK_URL).toBeUndefined();
    expect((await fetchUrl(a.WS_UVLOCK_URL!)).status).toBe(200);
    ageRetained();
    expect((await fetchUrl(a.WS_UVLOCK_URL!)).status).toBe(404);
    expect((await fetchUrl(a.WS_PYPROJECT_URL!)).status).toBe(404);
  });
});

describe('실습 환경 파일(pyproject)', () => {
  test('프리셋 → 최소 pyproject: requires-python >=3.12, 묶음 패키지 + 직접 추가, ipykernel·torch 는 빼고(이미지 것)', () => {
    P.savePractice(T1, 'c1', { preset: 'ml', extra: ['torch==2.6.0', 'httpx==0.28.1', 'pandas==3.0.5'] });
    const p = PY.practicePyproject('c1')!;
    expect(p.source).toBe('preset');
    expect(p.uvLock).toBeNull();
    expect(p.pyproject).toContain('[project]');
    expect(p.pyproject).toContain(`requires-python = ">=3.12"`);
    for (const d of ['scikit-learn==1.9.1', 'numpy==2.4.6', 'matplotlib==3.11.2', 'httpx==0.28.1', 'pandas==3.0.5']) expect(p.pyproject).toContain(`"${d}"`);
    expect(p.pyproject).not.toContain('pandas==3.0.6'); // 직접 추가가 이긴다
    expect(p.pyproject).not.toMatch(/"torch|"ipykernel/);
    expect(p.version).toMatch(/^[0-9a-f]{16}$/);
    // 프리셋 바닥이 고정 버전이 받는 Python(3.11 이상)보다 낮으면 uv lock 이 실패한다 — 이미지 3.12 에 맞춘다
    expect(PY.PRESET_REQUIRES_PYTHON).toBe('>=3.12');
  });

  test('base·none 프리셋(직접 추가 없음)은 pyproject 없음, base + 직접 추가는 추가한 것만', () => {
    P.savePractice(T1, 'c1', { preset: 'base', extra: [] });
    expect(PY.practicePyproject('c1')).toBeNull();
    P.savePractice(T1, 'c1', { preset: 'none' });
    expect(PY.practicePyproject('c1')).toBeNull();
    P.savePractice(T1, 'c1', { preset: 'base', extra: ['httpx==0.28.1'] });
    const p = PY.practicePyproject('c1')!;
    expect(p.pyproject).toContain('"httpx==0.28.1"');
    expect(p.pyproject.match(/^\s+"/gm)).toHaveLength(1);
    for (const preset of ['data', 'ml', 'web'] as const) expect(PY.presetDependencies({ preset, extra: [] }).some((d) => d.startsWith('ipykernel'))).toBe(false);
  });

  // 실제 uv 로 프리셋 pyproject 가 Python 3.12 에서 풀리는지(uv·네트워크가 없으면 건너뜀)
  const uvBin = (() => {
    try {
      return execFileSync('uv', ['--version'], { encoding: 'utf8' }) ? 'uv' : null;
    } catch {
      return null;
    }
  })();
  test.skipIf(!uvBin)('실제 uv lock --python 3.12 로 data·ml·web 프리셋이 풀린다', (ctx) => {
    for (const preset of ['data', 'ml', 'web'] as const) {
      const dir = mkdtempSync(join(tmp.dir, `uvlock-${preset}-`));
      writeFileSync(join(dir, 'pyproject.toml'), PY.presetPyproject({ preset, extra: [] })!);
      const r = spawnSync('uv', ['lock', '--python', '3.12', '--no-progress'], { cwd: dir, encoding: 'utf8', timeout: 120_000, env: { ...process.env, UV_PYTHON_DOWNLOADS: 'automatic' } });
      const out = `${r.stdout}\n${r.stderr}`;
      if (r.status !== 0 && /Failed to fetch|dns error|error sending request|Could not connect|No interpreter found|timed out|offline/i.test(out)) return ctx.skip();
      expect(r.status, out).toBe(0);
      expect(readFileSync(join(dir, 'uv.lock'), 'utf8')).toContain('requires-python = ">=3.12"');
    }
  }, 300_000);

  test('올린 파일이 프리셋보다 우선, 지우면 프리셋으로', () => {
    const info = PY.savePracticePyproject(T1, 'c1', { pyproject: '[project]\nname = "mine"\nversion = "1"\n' });
    expect(info).toMatchObject({ source: 'uploaded', hasUvLock: false });
    expect(PY.practicePyproject('c1')?.pyproject).toContain('"mine"');
    expect(PY.clearPracticePyproject(T1, 'c1').source).toBe('preset');
  });

  test('검사: [project] 필수, 256KB, uv 소스 path/git, 직접 참조, torch 제약 바꾸기, 깨진 텍스트, uv.lock 단독·형식', async () => {
    const save = (pyproject: unknown, uvLock?: unknown) => err(() => PY.savePracticePyproject(T1, 'c1', { pyproject, uvLock }));
    const base = '[project]\nname = "x"\nversion = "0"\n';
    expect(await save('[tool.uv]\n')).toEqual({ status: 400, message: PY.PYPROJECT_NO_PROJECT });
    expect(await save(base + '#'.repeat(256 * 1024))).toEqual({ status: 400, message: PY.PYPROJECT_TOO_LARGE });
    expect(await save(base + '[tool.uv.sources]\nmylib = { path = "../mylib" }\n')).toEqual({ status: 400, message: PY.PYPROJECT_LOCAL_SOURCE });
    expect(await save(base + '[tool.uv.sources]\nmylib = { git = "https://example.com/x.git" }\n')).toEqual({ status: 400, message: PY.PYPROJECT_LOCAL_SOURCE });
    expect(await save(base + '[tool.uv]\nsources = { mylib = { path = "./x" } }\n')).toEqual({ status: 400, message: PY.PYPROJECT_LOCAL_SOURCE });
    expect(await save('[project]\nname = "x"\ndependencies = ["mylib @ file:///home/me/mylib"]\n')).toEqual({ status: 400, message: PY.PYPROJECT_DIRECT_REF });
    expect(await save('[project]\nname = "x"\ndependencies = ["mylib @ git+https://example.com/x.git"]\n')).toEqual({ status: 400, message: PY.PYPROJECT_DIRECT_REF });
    // constraint-/override-dependencies 는 무엇을 적었든 거부(있기만 해도 부팅 스크립트가 이미지 torch 고정을 넣지 않는다)
    const C = { status: 400, message: PY.PYPROJECT_CONSTRAINTS };
    expect(await save(base + '[tool.uv]\nconstraint-dependencies = ["torch==2.5.0"]\n')).toEqual(C);
    expect(await save(base + '[tool.uv]\nconstraint-dependencies = ["numpy<3"]\n')).toEqual(C);
    expect(await save(base + '[tool.uv]\noverride-dependencies = [\n  "numpy[x]<2",\n  "torch>=2.4",\n]\n')).toEqual(C);
    expect(await save(base + '[tool.uv]\nconstraint-dependencies = ["numpy[x]", "torch==2"]\n')).toEqual(C);
    expect(await save(base + '[tool.uv]\n"constraint-dependencies" = []\n')).toEqual(C);
    expect(await save('tool.uv.constraint-dependencies = ["numpy<3"]\n' + base)).toEqual(C);
    expect(await save(base + '[tool]\nuv.override-dependencies = ["x"]\n')).toEqual(C);
    expect(await save(base + '[tool]\nuv = { constraint-dependencies = ["x"] }\n')).toEqual(C);
    // 머리글 앞 점 키·[tool.uv.sources.이름] 표 꼴의 path/git
    expect(await save('tool.uv.sources.mylib = { git = "https://example.com/x.git" }\n' + base)).toEqual({ status: 400, message: PY.PYPROJECT_LOCAL_SOURCE });
    expect(await save(base + '[tool.uv.sources.mylib]\npath = "../mylib"\n')).toEqual({ status: 400, message: PY.PYPROJECT_LOCAL_SOURCE });
    expect(await save(base + '[tool.uv]\nsources.mylib = { path = "./x" }\n')).toEqual({ status: 400, message: PY.PYPROJECT_LOCAL_SOURCE });
    expect(await save(base + 'x = "\u0000"\n')).toEqual({ status: 400, message: PY.PYPROJECT_BAD_TEXT });
    expect(await save(123)).toEqual({ status: 400, message: PY.PYPROJECT_BAD_TEXT });
    expect(await save(undefined, 'version = 1\n[[package]]\n')).toEqual({ status: 400, message: PY.UVLOCK_NEEDS_PYPROJECT });
    expect(await save(base, 'not a lock')).toEqual({ status: 400, message: PY.UVLOCK_BAD });
    // 통과: torch 를 의존성에 적는 것(이미지 torch 로 고정됨)·https 인덱스·문자열 안의 단어("constraint-dependencies" 설명)
    expect(await save(base.replace('version = "0"\n', 'version = "0"\ndescription = "no constraint-dependencies = here"\ndependencies = [\n  "torch",\n  "torchvision",\n]\n') +
      '[[tool.uv.index]]\nname = "pt"\nurl = "https://download.pytorch.org/whl/cpu"\n')).toBe('ok');
  });

  test('권한·감사: 저장·지우기 = 강사(감사 runpod.pyproject_saved, 내용 없음), 정보 = 강사·보조강사, 같은 내용은 감사 없음', async () => {
    const audits = () => getDb().select().from(schema.auditEvents).where(eq(schema.auditEvents.action, 'runpod.pyproject_saved')).all();
    const text = '[project]\nname = "secret-project-name"\nversion = "0"\n';
    expect(await err(() => PY.savePracticePyproject(A1, 'c1', { pyproject: text }))).toMatchObject({ status: 403 });
    expect(await err(() => PY.savePracticePyproject(S1, 'c1', { pyproject: text }))).toMatchObject({ status: 403 });
    expect(await err(() => PY.getPyprojectInfo(S1, 'c1'))).toMatchObject({ status: 403 });
    PY.savePracticePyproject(T1, 'c1', { pyproject: text });
    PY.savePracticePyproject(T1, 'c1', { pyproject: text });
    expect(audits()).toHaveLength(1);
    expect(JSON.stringify(audits())).not.toContain('secret-project-name');
    expect(PY.getPyprojectInfo(A1, 'c1')).toMatchObject({ source: 'uploaded', hasUvLock: false });
    expect(await err(() => PY.clearPracticePyproject(A1, 'c1'))).toMatchObject({ status: 403 });
    PY.clearPracticePyproject(T1, 'c1');
    PY.clearPracticePyproject(T1, 'c1');
    expect(audits()).toHaveLength(2);
  });

  test('라우트 GET·PUT·DELETE /api/courses/<id>/runpod/pyproject', async () => {
    const req = (method: string, body?: unknown) =>
      new Request('http://localhost/api/courses/c1/runpod/pyproject', { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const put = await pyRoute.PUT(req('PUT', { pyproject: '[project]\nname = "r"\nversion = "0"\n' }), ctx('c1'));
    expect(put.status).toBe(200);
    expect((await put.json()).pyproject).toMatchObject({ source: 'uploaded' });
    expect((await pyRoute.PUT(req('PUT', { pyproject: 'nope' }), ctx('c1'))).status).toBe(400);
    expect((await (await pyRoute.GET(req('GET'), ctx('c1'))).json()).pyproject.source).toBe('uploaded');
    const del = await pyRoute.DELETE(req('DELETE'), ctx('c1'));
    expect((await del.json()).pyproject.source).toBe('preset');
    current = { userId: 's1', name: 's1', kind: 'account' };
    expect((await pyRoute.PUT(req('PUT', { pyproject: '[project]\n' }), ctx('c1'))).status).toBe(403);
    current = null;
    expect((await pyRoute.GET(req('GET'), ctx('c1'))).status).toBe(401);
  });
});
