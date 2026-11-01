import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 저장 공간 한도(src/server/files-quota.ts): 학습자는 과정마다 사람당 합계(AXLAB_UPLOAD_QUOTA_MB), 과정은 전체 합계(AXLAB_COURSE_QUOTA_MB).
// 스태프 업로드는 과정 한도에만 센다. 넘으면 413 'Storage quota exceeded' — 디스크·DB 에 남는 것 없음.

let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());
afterEach(() => {
  delete process.env.AXLAB_UPLOAD_QUOTA_MB;
  delete process.env.AXLAB_COURSE_QUOTA_MB;
  delete process.env.AXLAB_MAX_UPLOAD_MB;
});

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const Q = await import('@/server/files-quota');
const filesRoute = await import('@/app/api/courses/[id]/files/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', 'instructor');
addUser('s1', 'learner');
addUser('s2', 'learner');
addUser('af', 'learner');

function setup() {
  const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's1', role: 'learner', perms: [] }).run();
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's2', role: 'learner', perms: [] }).run();
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 'af', role: 'assistant', perms: ['files'] }).run();
  return cid;
}
async function upload(cid: string, user: string, size: number, stream = false) {
  current = { userId: user, name: user, kind: 'account' };
  const req = await multipartRequest(`http://10.0.0.5:3000/api/courses/${cid}/files`, 'f.bin', new Uint8Array(size), { stream });
  const res = await filesRoute.POST(req, { params: Promise.resolve({ id: cid }) });
  return { status: res.status, body: await res.json() };
}
const KB = 1 / 1024; // MB 단위 환경 변수로 1 KB
const rows = (cid: string) => getDb().select().from(schema.files).where(eq(schema.files.courseId, cid)).all();
const diskCount = (cid: string) => {
  const d = join(tmp.dir, 'files', cid);
  return existsSync(d) ? readdirSync(d).length : 0;
};

test('기본값: 학습자 500MB · 과정 5GB, 환경 변수로 바꾼다(잘못된 값은 기본값)', () => {
  expect(Q.uploadQuotaMb()).toBe(500);
  expect(Q.courseQuotaMb()).toBe(5120);
  process.env.AXLAB_UPLOAD_QUOTA_MB = '50';
  process.env.AXLAB_COURSE_QUOTA_MB = '1000';
  expect([Q.uploadQuotaMb(), Q.courseQuotaMb()]).toEqual([50, 1000]);
  process.env.AXLAB_UPLOAD_QUOTA_MB = 'abc';
  process.env.AXLAB_COURSE_QUOTA_MB = '-1';
  expect([Q.uploadQuotaMb(), Q.courseQuotaMb()]).toEqual([500, 5120]);
});

test('학습자 사람당 합계를 넘으면 413 Storage quota exceeded — 다른 학습자는 따로 센다', async () => {
  const cid = setup();
  process.env.AXLAB_UPLOAD_QUOTA_MB = String(2 * KB);
  expect((await upload(cid, 's1', 1024)).status).toBe(201);
  expect((await upload(cid, 's1', 1024)).status).toBe(201);
  const over = await upload(cid, 's1', 1);
  expect(over).toEqual({ status: 413, body: { error: Q.QUOTA_EXCEEDED } });
  expect(rows(cid)).toHaveLength(2);
  expect(diskCount(cid)).toBe(2);
  // 다른 학습자는 자기 한도
  expect((await upload(cid, 's2', 1024)).status).toBe(201);
});

test('남은 공간보다 큰 파일은 흘려 쓰다가 끊고(413 한도 문구) 아무것도 남기지 않는다', async () => {
  const cid = setup();
  process.env.AXLAB_UPLOAD_QUOTA_MB = String(2 * KB);
  expect((await upload(cid, 's1', 1500)).status).toBe(201);
  const over = await upload(cid, 's1', 1000, true);
  expect(over).toEqual({ status: 413, body: { error: Q.QUOTA_EXCEEDED } });
  expect(rows(cid)).toHaveLength(1);
  expect(diskCount(cid)).toBe(1);
});

test('파일 하나 상한이 남은 공간보다 작으면 기존 413 File too large 문구 그대로', async () => {
  const cid = setup();
  process.env.AXLAB_MAX_UPLOAD_MB = String(KB);
  expect((await upload(cid, 's1', 2048, true)).body).toEqual({ error: 'File too large' });
});

test('스태프 업로드는 학습자 한도와 무관하게 과정 한도에만 센다', async () => {
  const cid = setup();
  process.env.AXLAB_UPLOAD_QUOTA_MB = String(KB);
  process.env.AXLAB_COURSE_QUOTA_MB = String(4 * KB);
  expect((await upload(cid, 't1', 2048)).status).toBe(201);
  expect((await upload(cid, 'af', 1024)).status).toBe(201);
  // 과정 남은 공간 1KB: 학습자는 사람 한도(1KB)와 과정 남은 공간 중 작은 쪽
  expect((await upload(cid, 's1', 1024)).status).toBe(201);
  // 과정이 꽉 찼다 — 스태프도 413
  expect(await upload(cid, 't1', 1)).toEqual({ status: 413, body: { error: Q.QUOTA_EXCEEDED } });
  expect(await upload(cid, 's2', 1)).toEqual({ status: 413, body: { error: Q.QUOTA_EXCEEDED } });
  // 다른 과정은 따로 센다
  const other = setup();
  expect((await upload(other, 't1', 1024)).status).toBe(201);
});

test('동시에 올려도 합계가 한도를 넘지 않는다(넣기 직전 다시 확인)', async () => {
  const cid = setup();
  process.env.AXLAB_UPLOAD_QUOTA_MB = String(2 * KB);
  const results = await Promise.all([upload(cid, 's1', 1500), upload(cid, 's1', 1500), upload(cid, 's1', 1500)]);
  expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  expect(results.filter((r) => r.status === 413)).toHaveLength(2);
  expect(rows(cid).reduce((n, r) => n + r.size, 0)).toBeLessThanOrEqual(2048);
  expect(diskCount(cid)).toBe(1);
});
