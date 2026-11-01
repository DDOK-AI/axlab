import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());
afterEach(() => {
  delete process.env.AXLAB_MAX_UPLOAD_MB;
});

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const F = await import('@/server/files');
const filesRoute = await import('@/app/api/courses/[id]/files/route');
const fileRoute = await import('@/app/api/courses/[id]/files/[fileId]/route');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
function join_(courseId: string, userId: string, role: 'assistant' | 'learner', perms: Array<'quiz' | 'files' | 'students' | 'notice'> = []) {
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms }).run();
}
addUser('t1', '김강사', 'instructor');
addUser('t2', '다른강사', 'instructor');
addUser('s1', '홍길동', 'learner');
addUser('s2', '이도윤', 'learner');
addUser('af', '자료조교', 'learner');
addUser('an', '일반조교', 'learner');

const as = (userId: string | null) => {
  current = userId ? { userId, name: userId, kind: 'account' } : null;
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ctxF = (id: string, fileId: string) => ({ params: Promise.resolve({ id, fileId }) });

function setup() {
  const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  join_(cid, 's1', 'learner');
  join_(cid, 's2', 'learner');
  join_(cid, 'af', 'assistant', ['files']);
  join_(cid, 'an', 'assistant', ['quiz']);
  return cid;
}

function uploadReq(cid: string, name: string, content: string | Uint8Array, opts: { folder?: string; path?: string; headers?: Record<string, string>; stream?: boolean } = {}) {
  const q = opts.folder ? '?folder=' + opts.folder : '';
  return multipartRequest(`http://10.0.0.5:3000${opts.path ?? `/api/courses/${cid}/files`}${q}`, name, content, { headers: opts.headers, stream: opts.stream });
}
async function upload(cid: string, user: string, name: string, content: string | Uint8Array, folder?: string, stream?: boolean) {
  as(user);
  return filesRoute.POST(await uploadReq(cid, name, content, { folder, stream }), ctx(cid));
}
async function list(cid: string, user: string) {
  as(user);
  const res = await filesRoute.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/files`), ctx(cid));
  return { status: res.status, body: await res.json() };
}
async function download(cid: string, user: string, fileId: string) {
  as(user);
  return fileRoute.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/files/${fileId}`), ctxF(cid, fileId));
}
async function remove(cid: string, user: string, fileId: string) {
  as(user);
  return fileRoute.DELETE(new Request(`http://10.0.0.5:3000/api/courses/${cid}/files/${fileId}`, { method: 'DELETE' }), ctxF(cid, fileId));
}
const rowOf = (id: string) => getDb().select().from(schema.files).where(eq(schema.files.id, id)).get();
const courseDir = (cid: string) => join(tmp.dir, 'files', cid);
const diskFiles = (cid: string) => (existsSync(courseDir(cid)) ? readdirSync(courseDir(cid)) : []);
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';

test('a path-like name is stored under files/<courseId>/<fileId>; the name only lives in the DB', async () => {
  const cid = setup();
  const res = await upload(cid, 't1', '../../etc/passwd', 'root:x:0:0');
  expect(res.status).toBe(201);
  const { file } = await res.json();
  expect(file.name).toBe('passwd');
  expect(file.folder).toBe('data');
  expect(file.owner).toBe('나');
  const row = rowOf(file.id)!;
  const abs = resolve(tmp.dir, row.storagePath);
  expect(abs).toBe(join(courseDir(cid), file.id));
  expect(readFileSync(abs, 'utf8')).toBe('root:x:0:0');
  expect(diskFiles(cid)).toEqual([file.id]);
  expect(existsSync(join(tmp.dir, 'etc'))).toBe(false);

  const dl = await download(cid, 's1', file.id);
  expect(dl.status).toBe(200);
  expect(await dl.text()).toBe('root:x:0:0');
});

test('over the size limit: 413 and nothing left on disk or in the DB', async () => {
  const cid = setup();
  process.env.AXLAB_MAX_UPLOAD_MB = String(1 / 1024); // 1 KB
  // content-length 없이 흘려 보낸다 → 흘려 쓰다가 끊는 경로
  const res = await upload(cid, 't1', 'big.bin', new Uint8Array(4096), undefined, true);
  expect(res.status).toBe(413);
  expect(diskFiles(cid)).toEqual([]);
  expect(getDb().select().from(schema.files).where(eq(schema.files.courseId, cid)).all()).toEqual([]);
  // content-length 가 크면 본문을 읽지 않고 거절
  as('t1');
  const res2 = await filesRoute.POST(await uploadReq(cid, 'big.bin', 'x', { headers: { 'content-length': String(10 * 1024 * 1024) } }), ctx(cid));
  expect(res2.status).toBe(413);
  // 상한 안이면 된다
  expect((await upload(cid, 't1', 'ok.bin', new Uint8Array(1024))).status).toBe(201);
});

test('a user of another course cannot download (403); a non-member cannot list; no session is 401', async () => {
  const cid = setup();
  const other = C.createCourse('t2', { name: '다른 과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  const { file } = await (await upload(cid, 't1', 'a.csv', 'a,b')).json();
  expect((await download(cid, 't2', file.id)).status).toBe(403);
  expect((await list(cid, 't2')).status).toBe(403);
  // 자기 과정 URL 로 남의 과정 파일 id 를 넣어도 없다
  expect((await download(other, 't2', file.id)).status).toBe(404);
  as(null);
  expect((await filesRoute.GET(new Request('http://x/'), ctx(cid))).status).toBe(401);
});

test('download headers: attachment with UTF-8 filename*, nosniff, octet-stream', async () => {
  const cid = setup();
  const { file } = await (await upload(cid, 't1', '3주차 자료(최종).html', '<script>alert(1)</script>')).json();
  expect(file.name).toBe('3주차 자료(최종).html');
  const res = await download(cid, 's1', file.id);
  expect(res.headers.get('content-type')).toBe('application/octet-stream');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  const cd = res.headers.get('content-disposition')!;
  expect(cd.startsWith('attachment;')).toBe(true);
  expect(cd).toContain("filename*=UTF-8''" + encodeURIComponent('3주차 자료').replace(/$/, '%28') + encodeURIComponent('최종') + '%29.html');
  // 따옴표·역슬래시가 머리글을 깨지 않는다
  expect(F.attachmentName('a"b\\c.txt')).toBe(`attachment; filename="a_b_c.txt"; filename*=UTF-8''a%22b%5Cc.txt`);
});

test('delete removes the disk file and the row, and clears chat message attachments', async () => {
  const cid = setup();
  const { file } = await (await upload(cid, 'af', 'notes.txt', 'hello')).json();
  const ch = getDb().select().from(schema.channels).where(eq(schema.channels.courseId, cid)).get()!;
  const msg = getDb().insert(schema.messages).values({ channelId: ch.id, authorId: 't1', text: '첨부', fileId: file.id }).returning().get();
  const abs = resolve(tmp.dir, rowOf(file.id)!.storagePath);
  expect(existsSync(abs)).toBe(true);

  expect((await remove(cid, 's1', file.id)).status).toBe(403);
  expect((await remove(cid, 'an', file.id)).status).toBe(403);
  expect((await remove(cid, 'af', file.id)).status).toBe(200);
  expect(existsSync(abs)).toBe(false);
  expect(rowOf(file.id)).toBeUndefined();
  expect(getDb().select().from(schema.messages).where(eq(schema.messages.id, msg.id)).get()!.fileId).toBeNull();
  expect((await remove(cid, 't1', file.id)).status).toBe(404);
});

test('upload permissions: learners only to submit; assistants need the files perm', async () => {
  const cid = setup();
  expect((await upload(cid, 's1', 'x.txt', 'x', 'data')).status).toBe(403);
  expect((await upload(cid, 'an', 'x.txt', 'x', 'ref')).status).toBe(403);
  expect((await upload(cid, 't1', 'x.txt', 'x', 'slides')).status).toBe(400);
  expect((await upload(cid, 't1', 'x.txt', 'x', 'nope')).status).toBe(400);
  const r = await upload(cid, 's1', '과제1.ipynb', '{}');
  expect(r.status).toBe(201);
  expect((await r.json()).file.folder).toBe('submit');
  expect((await upload(cid, 'af', '참고.pdf', 'x', 'ref')).status).toBe(201);
  expect(diskFiles(cid).length).toBe(2);
});

test('learners see all non-submit files and only their own submit files; staff see all', async () => {
  const cid = setup();
  const a = (await (await upload(cid, 's1', '홍길동_과제.ipynb', '{}')).json()).file;
  const b = (await (await upload(cid, 's2', '이도윤_과제.ipynb', '{}')).json()).file;
  const d = (await (await upload(cid, 't1', 'sales.csv', 'a,b')).json()).file;

  const s1 = (await list(cid, 's1')).body;
  expect(s1.files.map((f: { id: string }) => f.id).sort()).toEqual([a.id, d.id].sort());
  expect(s1.canManage).toBe(false);
  expect(s1.maxMb).toBe(200);
  expect(s1.files.find((f: { id: string }) => f.id === d.id).owner).toBe('김강사 강사');
  expect((await download(cid, 's1', b.id)).status).toBe(404);

  for (const u of ['t1', 'af', 'an']) {
    const v = (await list(cid, u)).body;
    expect(v.files.length).toBe(3);
    expect(v.canManage).toBe(u !== 'an');
  }
  expect((await download(cid, 'an', b.id)).status).toBe(200);
});

test('course slides: one PDF, magic bytes checked, replacing deletes the old file', async () => {
  const cid = setup();
  const post = async (user: string, name: string, content: string) => {
    as(user);
    return slidesRoute.POST(await uploadReq(cid, name, content, { path: `/api/courses/${cid}/slides` }), ctx(cid));
  };
  const getPdf = () => slidesRoute.GET(new Request(`http://x/api/courses/${cid}/slides`), ctx(cid));

  as('s1');
  expect((await getPdf()).status).toBe(404);
  expect((await post('s1', 'a.pdf', PDF)).status).toBe(403);
  expect((await post('an', 'a.pdf', PDF)).status).toBe(403);
  expect((await post('t1', 'fake.pdf', 'PK\u0003\u0004 not a pdf')).status).toBe(400);
  expect((await post('t1', 'slides.txt', PDF)).status).toBe(400);
  expect(diskFiles(cid)).toEqual([]);

  const r1 = await post('t1', '1주차.pdf', PDF);
  expect(r1.status).toBe(201);
  const s1 = await r1.json();
  expect(s1.slide.name).toBe('1주차.pdf');
  expect(s1.file.folder).toBe('slides');
  expect(F.getSlideDeck(cid, 's1')!.id).toBe(s1.slide.id);

  as('s1');
  const pdf = await getPdf();
  expect(pdf.status).toBe(200);
  expect(pdf.headers.get('content-type')).toBe('application/pdf');
  expect(pdf.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await pdf.text()).toBe(PDF);

  const r2 = await post('af', '2주차.pdf', PDF + '2');
  expect(r2.status).toBe(201);
  const s2 = await r2.json();
  expect(s2.replaced).toBe(s1.slide.id);
  expect(rowOf(s1.slide.id)).toBeUndefined();
  expect(diskFiles(cid)).toEqual([s2.slide.id]);
  expect((await list(cid, 's1')).body.files.map((f: { id: string }) => f.id)).toEqual([s2.slide.id]);

  // 자료 목록에서 교안 파일을 지우면 과정 교안도 빈다
  expect((await remove(cid, 't1', s2.slide.id)).status).toBe(200);
  expect(F.getSlideDeck(cid, 't1')).toBeNull();
  expect(diskFiles(cid)).toEqual([]);

  await post('t1', '3주차.pdf', PDF);
  as('t1');
  expect((await slidesRoute.DELETE(new Request('http://x/', { method: 'DELETE' }), ctx(cid))).status).toBe(200);
  expect(F.getSlideDeck(cid, 't1')).toBeNull();
  expect(diskFiles(cid)).toEqual([]);
});

test('cleanFileName keeps the last path segment and drops control characters', () => {
  expect(F.cleanFileName('..\\..\\a\u0000b.txt')).toBe('ab.txt');
  expect(F.cleanFileName('../..')).toBe('file');
  expect(F.cleanFileName('')).toBe('file');
  expect(F.cleanFileName('a'.repeat(300) + '.pdf')).toHaveLength(200);
});

test('saveUpload accepts a File directly and an aborted stream leaves no partial file', async () => {
  const cid = setup();
  const item = await F.saveUpload(cid, 't1', 'ref', new File(['hi'], 'hi.txt'));
  expect(item.name).toBe('hi.txt');
  const broken = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(10));
      c.error(new Error('client went away'));
    },
  });
  await expect(F.saveUpload(cid, 't1', 'ref', { name: 'x.bin', stream: () => broken })).rejects.toThrow('client went away');
  expect(diskFiles(cid)).toEqual([item.id]);
});

// ── 미리보기(?preview=1) ───────────────────────────────────────────────────
async function preview(cid: string, user: string, fileId: string) {
  as(user);
  return fileRoute.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/files/${fileId}?preview=1`), ctxF(cid, fileId));
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

test('preview: 이미지·텍스트는 inline + sandbox CSP + nosniff, 저장된 MIME 이 아니라 바이트로 정한다', async () => {
  const cid = setup();
  const png = (await (await upload(cid, 't1', 'a.png', PNG)).json()).file;
  const txt = (await (await upload(cid, 't1', '메모.txt', '안녕하세요')).json()).file;
  for (const [f, type] of [[png, 'image/png'], [txt, 'text/plain; charset=utf-8']] as const) {
    const res = await preview(cid, 's1', f.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(type);
    expect(res.headers.get('content-disposition')!.startsWith('inline;')).toBe(true);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
  }
  expect(await (await preview(cid, 's1', txt.id)).text()).toBe('안녕하세요');
});

test('preview: SVG·HTML·이름만 png 인 가짜·UTF-8 아닌 텍스트·1MB 넘는 텍스트·그 밖 형식은 attachment', async () => {
  const cid = setup();
  const cases: Array<[string, string | Uint8Array]> = [
    ['x.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['x.html', '<script>alert(1)</script>'],
    ['fake.png', '<script>alert(1)</script>'],
    ['fake.txt.html', 'hello'],
    ['bad.txt', Buffer.from([0xff, 0xfe, 0x41, 0x80])],
    ['big.txt', 'a'.repeat(1024 * 1024 + 1)],
    ['data.zip', 'PK'],
    ['a.pdf', '%PDF-1.4\n%%EOF'], // PDF 는 서버가 inline 으로 주지 않는다 — 화면이 받아 pdf.js 로 그린다
  ];
  for (const [name, content] of cases) {
    const { file } = await (await upload(cid, 't1', name, content)).json();
    const res = await preview(cid, 's1', file.id);
    expect(res.status, name).toBe(200);
    expect(res.headers.get('content-disposition')!.startsWith('attachment;'), name).toBe(true);
    expect(res.headers.get('content-type'), name).toBe('application/octet-stream');
    expect(res.headers.get('x-content-type-options'), name).toBe('nosniff');
  }
});

test('preview: 권한은 내려받기와 같다(남의 제출 파일 404, 소속 아님 403)', async () => {
  const cid = setup();
  const { file } = await (await upload(cid, 's1', 'mine.txt', 'hi', 'submit')).json();
  expect((await preview(cid, 's2', file.id)).status).toBe(404);
  expect((await preview(cid, 't2', file.id)).status).toBe(403);
  expect((await preview(cid, 's1', file.id)).status).toBe(200);
});
