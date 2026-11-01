import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { readTarGz } from './helpers/tar';
import { makeZip, type ZipEntry } from './helpers/zip';

// 실습 자료(spec F4): 여러 파일·zip 하나 → 실제 materials.tar.gz(왕복 확인), zip 안전 규칙, 최신 하나만 보관·version 이어 올리기,
// 자리 토큰 내려받기(401/403/404), 권한, 저장 공간 한도(과정 합계에 셈), 감사, 바뀌면 notifyCourseChanged.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
const notify = vi.fn();
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: (id: string) => notify(id) }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());
beforeEach(() => notify.mockClear());
afterEach(() => {
  delete process.env.AXLAB_COURSE_QUOTA_MB;
  delete process.env.AXLAB_MAX_UPLOAD_MB;
});

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const M = await import('@/server/materials');
const Dv = await import('@/server/devices');
const route = await import('@/app/api/courses/[id]/materials/route');
const seatRoute = await import('@/app/api/seat/materials/route');
const filesRoute = await import('@/app/api/courses/[id]/files/route');
const { multipartRequest } = await import('./helpers/upload');
const { and, eq } = await import('drizzle-orm');

function addUser(id: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', 'instructor');
addUser('a1', 'learner');
addUser('s1', 'learner');

const as = (userId: string) => {
  current = { userId, name: userId, kind: 'account' };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
function setup() {
  const cid = C.createCourse('t1', { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 'a1', role: 'assistant', perms: ['files'] }).run();
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's1', role: 'learner' }).run();
  return cid;
}

// 파일 여러 개를 한 요청으로(multipart — Blob 으로 굳혀 보낸다, tests/helpers/upload.ts 와 같은 이유)
async function multiRequest(url: string, files: Array<[string, string | Uint8Array]>): Promise<Request> {
  const fd = new FormData();
  for (const [name, content] of files) fd.append('file', new File([content as BlobPart], name));
  const encoded = new Request(url, { method: 'POST', body: fd });
  return new Request(url, { method: 'POST', body: await encoded.blob(), headers: { 'content-type': encoded.headers.get('content-type')! } });
}
async function upload(cid: string, files: Array<[string, string | Uint8Array]>, user = 't1') {
  as(user);
  const res = await route.POST(await multiRequest(`http://10.0.0.5:3000/api/courses/${cid}/materials`, files), ctx(cid));
  return { status: res.status, body: (await res.json()) as { materials?: { version: number; sha256: string; size: number; fileCount: number; by: string }; error?: string } };
}
async function download(cid: string, user = 't1') {
  as(user);
  return route.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials?download=1`), ctx(cid));
}
const contents = async (res: Response) => readTarGz(Buffer.from(await res.arrayBuffer())).map((e) => [e.path, e.data.toString()]);
const courseDisk = (cid: string) => {
  const d = join(tmp.dir, 'files', cid);
  return existsSync(d) ? readdirSync(d).filter((n) => n.startsWith('materials-')) : [];
};
const stagingLeft = () => {
  const d = join(tmp.dir, 'tmp');
  return existsSync(d) ? readdirSync(d) : [];
};
const audits = (cid: string, action: string) =>
  getDb().select().from(schema.auditEvents).where(and(eq(schema.auditEvents.courseId, cid), eq(schema.auditEvents.action, action))).all();

test('여러 파일 → materials.tar.gz: 정렬된 경로·내용 일치, sha256·크기·파일 수, 감사·알림', async () => {
  const cid = setup();
  const up = await upload(cid, [['b.py', 'print("b")\n'], ['a.csv', 'x,y\n1,2\n'], ['데이터.txt', '가나다']]);
  expect(up.status).toBe(201);
  expect(up.body.materials).toMatchObject({ version: 1, fileCount: 3, by: '나' });
  const res = await download(cid);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/gzip');
  expect(res.headers.get('content-disposition')).toContain('materials.tar.gz');
  expect(res.headers.get('x-axlab-materials-version')).toBe('1');
  const buf = Buffer.from(await res.clone().arrayBuffer());
  expect(createHash('sha256').update(buf).digest('hex')).toBe(up.body.materials!.sha256);
  expect(res.headers.get('x-axlab-materials-sha256')).toBe(up.body.materials!.sha256);
  expect(buf.length).toBe(up.body.materials!.size);
  expect(await contents(res)).toEqual([['a.csv', 'x,y\n1,2\n'], ['b.py', 'print("b")\n'], ['데이터.txt', '가나다']]);
  expect(M.currentMaterials(cid)).toMatchObject({ version: 1, fileCount: 3, sha256: up.body.materials!.sha256 });
  const a = audits(cid, 'materials.upload');
  expect(a).toHaveLength(1);
  expect(JSON.parse(a[0].meta!)).toMatchObject({ version: 1, fileCount: 3, from: 'files' });
  expect(notify).toHaveBeenCalledWith(cid);
  expect(stagingLeft()).toEqual([]);
});

test('zip 하나 → 풀어서 다시 묶는다(하위 폴더 유지, macOS 부산물 뺌), mtime = 올린 시각', async () => {
  const cid = setup();
  const zip = makeZip([
    { name: 'lab/' },
    { name: 'lab/main.ipynb', data: '{"cells":[]}', deflate: true },
    { name: 'lab/data/train.csv', data: 'a,b\n' },
    { name: 'README.md', data: '# 실습' },
    { name: '__MACOSX/lab/._main.ipynb', data: 'junk' },
    { name: 'lab/.DS_Store', data: 'junk' },
  ]);
  const before = Math.floor(Date.now() / 1000);
  const up = await upload(cid, [['자료.zip', zip]]);
  expect(up.status).toBe(201);
  expect(up.body.materials!.fileCount).toBe(3);
  const entries = readTarGz(Buffer.from(await (await download(cid)).arrayBuffer()));
  expect(entries.map((e) => [e.path, e.data.toString()])).toEqual([['README.md', '# 실습'], ['lab/data/train.csv', 'a,b\n'], ['lab/main.ipynb', '{"cells":[]}']]);
  expect(entries[0].mtime).toBeGreaterThanOrEqual(before);
  expect(entries[0].mtime).toBeLessThanOrEqual(Math.ceil(Date.now() / 1000));
  expect(JSON.parse(audits(cid, 'materials.upload')[0].meta!)).toMatchObject({ from: 'zip' });
});

test('zip 거부: .. · 절대 경로 · 심볼릭 링크 · 파일 5,000개 넘음 · 풀린 크기 1GB 넘음(머리글) · 크기 속임 — 남는 것 없음', async () => {
  const cid = setup();
  const lie = Buffer.from(makeZip([{ name: 'big.bin', data: 'x', deflate: true }]));
  // 중앙 디렉터리의 풀린 크기를 1GB+1 로(풀기 전에 머리글 합계로 거부)
  const cd = lie.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  lie.writeUInt32LE(M.MATERIALS_MAX_BYTES + 1, cd + 24);
  // 머리글은 1바이트라 하고 실제로는 더 풀리는 항목(validateEntrySizes)
  const small = Buffer.from(makeZip([{ name: 'a.txt', data: 'x'.repeat(5000), deflate: true }]));
  const cd2 = small.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  small.writeUInt32LE(1, cd2 + 24);
  const bad: Array<[Uint8Array, number, string]> = [
    [makeZip([{ name: 'ok.txt', data: 'x' }, { name: '../x', data: 'evil' }]), 400, M.MATERIALS_BAD_PATH],
    [makeZip([{ name: 'a/../../x', data: 'evil' }]), 400, M.MATERIALS_BAD_PATH],
    [makeZip([{ name: '/etc/x', data: 'evil' }]), 400, M.MATERIALS_BAD_PATH],
    [makeZip([{ name: 'a//b.txt', data: 'x' }]), 400, M.MATERIALS_BAD_PATH],
    [makeZip([{ name: './a.txt', data: 'x' }]), 400, M.MATERIALS_BAD_PATH],
    [makeZip([{ name: 'link', data: '/etc/passwd', symlink: true }]), 400, M.MATERIALS_BAD_PATH],
    [makeZip(Array.from({ length: M.MATERIALS_MAX_FILES + 1 }, (_, i): ZipEntry => ({ name: `f${i}.txt`, data: 'x' }))), 400, M.MATERIALS_TOO_MANY],
    [new Uint8Array(lie), 413, 'File too large'],
    [new Uint8Array(small), 400, M.MATERIALS_BAD_ZIP],
    [makeZip([{ name: 'a', data: '1' }, { name: 'a/b', data: '2' }]), 400, M.MATERIALS_CONFLICT],
    [makeZip([{ name: 'empty/' }]), 400, M.MATERIALS_NO_FILES],
  ];
  for (const [zip, status, error] of bad) {
    const r = await upload(cid, [['x.zip', zip]]);
    expect([r.status, r.body.error]).toEqual([status, error]);
  }
  expect(M.currentMaterials(cid)).toBeNull();
  expect(courseDisk(cid)).toEqual([]);
  expect(stagingLeft()).toEqual([]);
  expect(audits(cid, 'materials.upload')).toHaveLength(0);
  expect(notify).not.toHaveBeenCalled();
});

test('여러 파일: 같은 이름 두 번은 400, zip 이 다른 파일과 함께면 그대로 넣는다(풀지 않음)', async () => {
  const cid = setup();
  expect((await upload(cid, [['a.txt', '1'], ['a.txt', '2']])).body.error).toBe(M.MATERIALS_CONFLICT);
  const zip = makeZip([{ name: 'in.txt', data: 'z' }]);
  const up = await upload(cid, [['x.zip', zip], ['b.txt', 'b']]);
  expect(up.status).toBe(201);
  expect((await contents(await download(cid))).map(([p]) => p)).toEqual(['b.txt', 'x.zip']);
});

test('새 버전이면 이전 tar.gz 를 지우고 version 이 오른다, 지운 뒤 다시 올려도 version 은 이어진다', async () => {
  const cid = setup();
  await upload(cid, [['a.txt', '1']]);
  const first = courseDisk(cid);
  expect(first).toHaveLength(1);
  const v2 = await upload(cid, [['b.txt', '2']]);
  expect(v2.body.materials!.version).toBe(2);
  const second = courseDisk(cid);
  expect(second).toHaveLength(1);
  expect(second[0]).not.toBe(first[0]);
  expect(await contents(await download(cid))).toEqual([['b.txt', '2']]);

  as('t1');
  const del = await route.DELETE(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`, { method: 'DELETE' }), ctx(cid));
  expect(del.status).toBe(200);
  expect(courseDisk(cid)).toEqual([]);
  expect(M.currentMaterials(cid)).toBeNull();
  expect((await download(cid)).status).toBe(404);
  expect(audits(cid, 'materials.delete')).toHaveLength(1);
  expect(notify).toHaveBeenCalledTimes(3);
  expect((await upload(cid, [['c.txt', '3']])).body.materials!.version).toBe(3);
  expect((await route.DELETE(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`, { method: 'DELETE' }), ctx(cid))).status).toBe(200);
  expect((await route.DELETE(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`, { method: 'DELETE' }), ctx(cid))).status).toBe(404);
});

test('권한: 올리기·지우기는 강사만, 정보·내려받기는 강사·보조강사, 학습자·남의 과정 403, 로그인 없으면 401, 다른 출처 403', async () => {
  const cid = setup();
  await upload(cid, [['a.txt', '1']]);
  expect((await upload(cid, [['b.txt', '2']], 'a1')).status).toBe(403);
  expect((await upload(cid, [['b.txt', '2']], 's1')).status).toBe(403);
  as('a1');
  const info = await route.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`), ctx(cid));
  expect(((await info.json()) as { materials: { by: string; version: number } }).materials).toMatchObject({ by: 't1', version: 1 });
  expect((await download(cid, 'a1')).status).toBe(200);
  expect((await route.DELETE(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`, { method: 'DELETE' }), ctx(cid))).status).toBe(403);
  expect((await download(cid, 's1')).status).toBe(403);
  const other = C.createCourse('t1', { name: '다른 과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  expect((await download(other, 'a1')).status).toBe(403);
  current = null;
  expect((await route.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`), ctx(cid))).status).toBe(401);
  as('t1');
  const xo = await multiRequest(`http://10.0.0.5:3000/api/courses/${cid}/materials`, [['x.txt', 'x']]);
  const cross = new Request(xo, { headers: { ...Object.fromEntries(xo.headers), origin: 'http://evil.example' } });
  expect((await route.POST(cross, ctx(cid))).status).toBe(403);
  expect(M.currentMaterials(cid)!.version).toBe(1);
});

test('자리 토큰 내려받기: 토큰 없음·틀림 401, 착석 없음 403, 다른 과정 403, 자료 없음 404, 앉은 과정이면 같은 바이트', async () => {
  const cid = setup();
  const other = C.createCourse('t1', { name: '다른 과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  const get = (token?: string, course?: string) =>
    seatRoute.GET(new Request('http://10.0.0.5:3000/api/seat/materials' + (course ? '?course=' + course : ''), { headers: token ? { authorization: 'Bearer ' + token } : {} }));
  const dev = Dv.registerDevice({ name: '자리1' });
  expect((await get()).status).toBe(401);
  expect((await get('x'.repeat(43))).status).toBe(401);
  expect((await get(dev.token)).status).toBe(403); // 아직 앉지 않음
  Dv.pairSeat(dev.pairCode, 's1', cid);
  expect((await get(dev.token)).status).toBe(404); // 자료 없음
  const up = await upload(cid, [['a.txt', 'A']]);
  const res = await get(dev.token, cid);
  expect(res.status).toBe(200);
  expect(res.headers.get('x-axlab-materials-version')).toBe('1');
  const buf = Buffer.from(await res.arrayBuffer());
  expect(createHash('sha256').update(buf).digest('hex')).toBe(up.body.materials!.sha256);
  expect((await get(dev.token)).status).toBe(200); // course 를 안 주면 앉은 과정
  expect((await get(dev.token, other)).status).toBe(403);
  Dv.revokeDevice(dev.deviceId);
  expect((await get(dev.token, cid)).status).toBe(401);
});

test('저장 공간: tar.gz 크기를 과정 한도에 센다(바꿀 때는 이전 묶음 빼고) — 넘으면 413, 남는 것 없음', async () => {
  const cid = setup();
  process.env.AXLAB_COURSE_QUOTA_MB = String(4 / 1024); // 4 KB
  const rnd = (n: number) => new Uint8Array(randomBytes(n)); // 압축되지 않게
  const up = await upload(cid, [['a.bin', rnd(2500)]]);
  expect(up.status).toBe(201);
  // 바꾸기: 이전 묶음(약 2.6KB)은 빼고 센다 — 같은 크기면 들어간다
  expect((await upload(cid, [['b.bin', rnd(2500)]])).status).toBe(201);
  // 자료 업로드도 남은 공간(약 1.4KB)만 쓸 수 있다
  as('t1');
  const f = await filesRoute.POST(await multipartRequest(`http://10.0.0.5:3000/api/courses/${cid}/files`, 'f.bin', new Uint8Array(2000)), ctx(cid));
  expect(f.status).toBe(413);
  // 너무 큰 묶음은 413 — 지금 묶음은 그대로
  const big = await upload(cid, [['c.bin', rnd(6000)]]);
  expect([big.status, big.body.error]).toEqual([413, 'Storage quota exceeded']);
  expect(M.currentMaterials(cid)!.version).toBe(2);
  expect(courseDisk(cid)).toHaveLength(1);
  expect(stagingLeft()).toEqual([]);
});

test('업로드 합계 상한(AXLAB_MAX_UPLOAD_MB)을 넘으면 413, 파일 없는 요청은 400', async () => {
  const cid = setup();
  process.env.AXLAB_MAX_UPLOAD_MB = String(1 / 1024); // 1 KB
  const r = await upload(cid, [['a.bin', new Uint8Array(600)], ['b.bin', new Uint8Array(600)]]);
  expect([r.status, r.body.error]).toEqual([413, 'File too large']);
  expect(stagingLeft()).toEqual([]);
  as('t1');
  const fd = new FormData();
  fd.append('note', 'x');
  const enc = new Request('http://10.0.0.5:3000/x', { method: 'POST', body: fd });
  const empty = new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials`, { method: 'POST', body: await enc.blob(), headers: { 'content-type': enc.headers.get('content-type')! } });
  const res = await route.POST(empty, ctx(cid));
  expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([400, M.MATERIALS_NO_FILES]);
  expect(stagingLeft()).toEqual([]);
  // 도메인 함수 바로: 빈 목록 400
  await expect(M.uploadMaterials({ userId: 't1', name: 't1', kind: 'account' }, cid, [])).rejects.toMatchObject({ status: 400 });
});

// ── 리뷰 1차 ─────────────────────────────────────────────────────────────────

test('대소문자·NFC 만 다른 이름은 거부(두 이름을 적은 한국어 문구) — 여러 파일·zip 모두, 폴더 이름 대소문자도', async () => {
  const cid = setup();
  const nfc = '한글.txt';
  const nfd = nfc.normalize('NFD');
  expect(nfd).not.toBe(nfc);
  const cases: Array<[Array<[string, string | Uint8Array]>, string, string]> = [
    [[['Data.csv', '1'], ['data.csv', '2']], 'Data.csv', 'data.csv'],
    [[[nfc, '1'], [nfd, '2']], nfc, nfd],
    [[['x.zip', makeZip([{ name: 'lab/A.py', data: '1' }, { name: 'lab/a.py', data: '2' }])]], 'lab/A.py', 'lab/a.py'],
    [[['x.zip', makeZip([{ name: 'lab/x.py', data: '1' }, { name: 'Lab/y.py', data: '2' }])]], 'lab/x.py', 'Lab/y.py'],
    [[['x.zip', makeZip([{ name: 'data', data: '1' }, { name: 'DATA/y.csv', data: '2' }])]], 'data', 'DATA/y.csv'],
    [[['x.zip', makeZip([{ name: `${nfd}`, data: '1' }, { name: nfc, data: '2' }])]], nfd, nfc],
  ];
  for (const [files, a, b] of cases) {
    const r = await upload(cid, files);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(`대소문자나 글자 조합만 다른 같은 이름이 있어요: "${a}" · "${b}"`);
  }
  expect(M.currentMaterials(cid)).toBeNull();
  expect(stagingLeft()).toEqual([]);
  // NFD 이름 하나는 받아서 묶음 안에서는 NFC 로
  expect((await upload(cid, [[nfd, '가']])).status).toBe(201);
  expect((await contents(await download(cid))).map(([p]) => p)).toEqual([nfc]);
});

test('Windows 에서 쓸 수 없는 이름은 거부 — 금지 글자·예약 장치 이름(확장자·대소문자 무관)·끝의 점/공백', async () => {
  const cid = setup();
  const bad = ['a:b.txt', 'q?.txt', 'x*.py', 'p|q', 'r<s', 't>u', 'CON', 'nul.txt', 'Com1.log', 'lpt9', 'aux.tar.gz', 'end.'];
  for (const name of bad) {
    const r = await upload(cid, [[name, 'x']]);
    expect([r.status, r.body.error]).toEqual([400, `Windows에서 쓸 수 없는 이름이 있어요: "${name}"`]);
  }
  // '"' 는 multipart 파일 이름에서 %22 로 바뀌어 오므로 zip 으로 시험한다
  for (const name of ['dir/aux.c/x.py', 'sp /x.py', 'dot./x.py', 'a/b:c', 'v"w.txt']) {
    const r = await upload(cid, [['x.zip', makeZip([{ name, data: 'x' }])]]);
    expect([r.status, r.body.error]).toEqual([400, `Windows에서 쓸 수 없는 이름이 있어요: "${name}"`]);
  }
  // 비슷하지만 괜찮은 이름
  const ok = await upload(cid, [['console.py', '1'], ['com10.txt', '2'], ['auxiliary.md', '3'], ['.env.example', '4']]);
  expect(ok.status).toBe(201);
});

test('파일 5,000개 상한은 파일만 센다(폴더 항목은 빼고), 문구는 파일', async () => {
  const cid = setup();
  const entries: ZipEntry[] = [];
  for (let d = 0; d < 20; d++) entries.push({ name: `d${d}/` });
  for (let i = 0; i < 4990; i++) entries.push({ name: `d${i % 20}/f${i}.txt`, data: 'x' });
  const r = await upload(cid, [['many.zip', makeZip(entries)]]);
  expect(r.status).toBe(201);
  expect(r.body.materials!.fileCount).toBe(4990);
}, 30_000);

test('저장 공간 사전 확인: 남은 공간보다 큰 업로드·머리글 합계가 남은 공간보다 큰 zip 은 풀지 않고 413', async () => {
  const cid = setup();
  process.env.AXLAB_COURSE_QUOTA_MB = String(4 / 1024); // 4 KB
  const r1 = await upload(cid, [['a.txt', 'a'.repeat(5000)]]);
  expect([r1.status, r1.body.error]).toEqual([413, 'Storage quota exceeded']);
  // zip 자체는 작지만(압축) 풀면 남은 공간을 넘는다
  const r2 = await upload(cid, [['z.zip', makeZip([{ name: 'big.txt', data: 'z'.repeat(20000), deflate: true }])]]);
  expect([r2.status, r2.body.error]).toEqual([413, 'Storage quota exceeded']);
  expect(stagingLeft()).toEqual([]);
  expect(courseDisk(cid)).toEqual([]);
});

test('바꾸는 중 내려받기: 먼저 연 내려받기는 이전 버전을 끝까지, 이전 파일이 지워져도', async () => {
  const cid = setup();
  await upload(cid, [['old.txt', 'OLD'.repeat(2000)]]);
  const before = M.currentMaterials(cid)!;
  const opened = M.openMaterialsFor({ userId: 't1', name: 't1', kind: 'account' }, cid);
  await upload(cid, [['new.txt', 'NEW']]);
  expect(courseDisk(cid)).toHaveLength(1);
  const buf = Buffer.from(await new Response(opened.stream).arrayBuffer());
  expect(createHash('sha256').update(buf).digest('hex')).toBe(before.sha256);
  expect(opened.version).toBe(before.version);
  expect(readTarGz(buf).map((e) => e.path)).toEqual(['old.txt']);
  // 그 뒤 연 것은 새 버전
  expect(await contents(await download(cid))).toEqual([['new.txt', 'NEW']]);
});

test('지우기는 보고 있던 버전일 때만: 그 사이 새 버전이면 409 — 새 자료는 그대로', async () => {
  const cid = setup();
  await upload(cid, [['a.txt', '1']]);
  await upload(cid, [['b.txt', '2']]);
  as('t1');
  const del = (q: string) => route.DELETE(new Request(`http://10.0.0.5:3000/api/courses/${cid}/materials${q}`, { method: 'DELETE' }), ctx(cid));
  expect((await del('?version=1')).status).toBe(409);
  expect((await del('?version=x')).status).toBe(400);
  expect(M.currentMaterials(cid)!.version).toBe(2);
  expect(courseDisk(cid)).toHaveLength(1);
  expect(audits(cid, 'materials.delete')).toHaveLength(0);
  expect((await del('?version=2')).status).toBe(200);
  expect(M.currentMaterials(cid)).toBeNull();
});

test('자리 내려받기는 과정의 실습 기능이 켜져 있을 때만(꺼지면 404)', async () => {
  const cid = setup();
  const dev = Dv.registerDevice({ name: '자리2' });
  Dv.pairSeat(dev.pairCode, 's1', cid);
  await upload(cid, [['a.txt', 'A']]);
  const get = () => seatRoute.GET(new Request('http://10.0.0.5:3000/api/seat/materials', { headers: { authorization: 'Bearer ' + dev.token } }));
  expect((await get()).status).toBe(200);
  as('t1');
  await C.updateCourse(cid, { features: { practice: false } });
  const off = await get();
  expect([off.status, ((await off.json()) as { error: string }).error]).toEqual([404, M.MATERIALS_NONE]);
  // 강사 확인용 내려받기는 그대로
  expect((await download(cid)).status).toBe(200);
});

test('시작할 때 정리: 남은 임시 폴더와 DB 가 가리키지 않는 materials-*.tar.gz 를 지운다(지금 묶음·다른 파일은 그대로)', async () => {
  const cid = setup();
  await upload(cid, [['a.txt', '1']]);
  const keep = courseDisk(cid)[0];
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(tmp.dir, 'tmp', 'materials-dead', 'x'), { recursive: true });
  writeFileSync(join(tmp.dir, 'tmp', 'materials-dead', 'x', 'f'), 'x');
  mkdirSync(join(tmp.dir, 'tmp', 'other'), { recursive: true });
  writeFileSync(join(tmp.dir, 'files', cid, 'materials-orphan.tar.gz'), 'x');
  writeFileSync(join(tmp.dir, 'files', cid, 'unrelated.bin'), 'x');
  // 나이 조건: 방금 만든 것은 minAgeMs 안이면 남긴다
  expect(M.sweepMaterials({ minAgeMs: 60_000 })).toBe(0);
  // 파일 시각이 Date.now() 보다 아주 조금 앞설 수 있다(파일 시스템 시계) — 기준 시각을 1초 뒤로
  expect(M.sweepMaterials({ now: Date.now() + 1000 })).toBe(2);
  expect(stagingLeft()).toEqual(['other']);
  expect(courseDisk(cid)).toEqual([keep]);
  expect(existsSync(join(tmp.dir, 'files', cid, 'unrelated.bin'))).toBe(true);
  expect((await download(cid)).status).toBe(200);
  const { rmSync } = await import('node:fs');
  rmSync(join(tmp.dir, 'tmp', 'other'), { recursive: true });
});
