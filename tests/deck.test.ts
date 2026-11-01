import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';
import { makeZip, type ZipEntry } from './helpers/zip';

// HTML 교안: .html 하나 또는 index.html 이 든 .zip. 샌드박스 CSP 로 보내고, 주소의 열쇠로 소속을 확인한다.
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
const D = await import('@/server/deck');
const F = await import('@/server/files');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const deckRoute = await import('@/app/api/courses/[id]/deck/[...path]/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', 'instructor');
addUser('s1', 'learner');
addUser('x1', 'learner');

const as = (userId: string) => {
  current = { userId, name: userId, kind: 'account' };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
const HTML = '<!doctype html><title>deck</title><script src="app.js"></script><p>slide</p>';

function setup() {
  const cid = C.createCourse('t1', { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's1', role: 'learner' }).run();
  return cid;
}
async function uploadDeck(cid: string, name: string, content: string | Uint8Array) {
  as('t1');
  const res = await slidesRoute.POST(await multipartRequest(`http://10.0.0.5:3000/api/courses/${cid}/slides`, name, content), ctx(cid));
  return { status: res.status, body: (await res.json()) as { slide?: { id: string; kind?: string; url?: string }; error?: string } };
}
// '/api/courses/<cid>/deck/<key>/a/b' → 라우트 호출
function get(cid: string, segments: string[]) {
  return deckRoute.GET(new Request(`http://10.0.0.5:3000/api/courses/${cid}/deck/${segments.join('/')}`), { params: Promise.resolve({ id: cid, path: segments }) });
}
const segsOf = (url: string) => url.split('/deck/')[1].split('/').map(decodeURIComponent);
const deckFiles = (cid: string, fileId: string) => readdirSync(D.deckDir(cid, fileId), { recursive: true }).map(String).sort();
const courseRow = (cid: string) => getDb().select().from(schema.courses).where(eq(schema.courses.id, cid)).get()!;

test('.html 하나 → kind html, 열쇠 주소로 샌드박스 CSP·nosniff·text/html 로 보낸다', async () => {
  const cid = setup();
  const up = await uploadDeck(cid, '강의.html', HTML);
  expect(up.status).toBe(201);
  expect(up.body.slide).toMatchObject({ kind: 'html', name: '강의.html' });
  expect(courseRow(cid).slideKind).toBe('html');
  const s = F.getSlideDeck(cid, 's1')!;
  expect(s.url).toMatch(new RegExp(`^/api/courses/${cid}/deck/[^/]+/index\\.html$`));
  const res = await get(cid, segsOf(s.url!));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-popups allow-forms');
  expect(res.headers.get('content-security-policy')).not.toContain('allow-same-origin');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(await res.text()).toBe(HTML);
  // PDF 교안 API 는 HTML 교안이면 404
  as('s1');
  expect((await slidesRoute.GET(new Request('http://x/'), ctx(cid))).status).toBe(404);
});

test('.zip: 맨 위 폴더 하나 안의 index.html 도 진입점, 하위 파일 MIME, 이전 교안 폴더는 바꾸면 지운다', async () => {
  const cid = setup();
  const first = await uploadDeck(cid, 'a.html', HTML);
  const firstId = first.body.slide!.id;
  const zip = makeZip([
    { name: 'deck/' },
    { name: 'deck/index.html', data: HTML, deflate: true },
    { name: 'deck/app.js', data: 'parent.postMessage({type:"axlab:state",page:1,total:3},"*")' },
    { name: 'deck/img/logo.svg', data: '<svg/>' },
    { name: '__MACOSX/deck/._index.html', data: 'junk' },
  ]);
  const up = await uploadDeck(cid, 'deck.zip', zip);
  expect(up.status).toBe(201);
  const id = up.body.slide!.id;
  expect(deckFiles(cid, id)).toEqual(['app.js', 'img', 'img/logo.svg', 'index.html']);
  expect(existsSync(D.deckDir(cid, firstId))).toBe(false);

  const [key] = segsOf(F.getSlideDeck(cid, 's1')!.url!);
  const js = await get(cid, [key, 'app.js']);
  expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
  expect(js.headers.get('content-security-policy')).toContain('sandbox');
  expect((await get(cid, [key, 'img', 'logo.svg'])).headers.get('content-type')).toBe('image/svg+xml');
  expect((await get(cid, [key])).status).toBe(200); // 경로 없으면 index.html

  // 자료에서 교안 파일을 지우면 폴더도 지운다
  F.deleteFile(cid, id);
  expect(existsSync(D.deckDir(cid, id))).toBe(false);
  expect(courseRow(cid)).toMatchObject({ slideFileId: null, slideKind: null });
});

test('zip 거부: ../ 경로·절대 경로·역슬래시·심볼릭 링크·index.html 없음·파일 너무 많음 — 올린 파일도 남기지 않는다', async () => {
  const cid = setup();
  const bad: Array<[ZipEntry[], number]> = [
    [[{ name: 'index.html', data: HTML }, { name: '../x', data: 'evil' }], 400],
    [[{ name: 'index.html', data: HTML }, { name: 'a/../../x', data: 'evil' }], 400],
    [[{ name: 'index.html', data: HTML }, { name: '/etc/x', data: 'evil' }], 400],
    [[{ name: 'index.html', data: HTML }, { name: 'a\\..\\x', data: 'evil' }], 400],
    [[{ name: 'index.html', data: HTML }, { name: 'link', data: '/etc/passwd', symlink: true }], 400],
    [[{ name: 'main.html', data: HTML }], 400],
    [[{ name: 'a/index.html', data: HTML }, { name: 'b/x.css', data: '' }], 400],
    [Array.from({ length: D.DECK_MAX_ENTRIES + 1 }, (_, i) => ({ name: i ? `f${i}.txt` : 'index.html', data: 'x' })), 400],
  ];
  for (const [entries, status] of bad) {
    const up = await uploadDeck(cid, 'deck.zip', makeZip(entries));
    expect(up.status, JSON.stringify(entries[1]?.name ?? entries[0].name)).toBe(status);
  }
  expect(getDb().select().from(schema.files).where(eq(schema.files.courseId, cid)).all()).toEqual([]);
  expect(readdirSync(join(tmp.dir, 'files', cid))).toEqual([]);
  expect(existsSync(join(tmp.dir, 'files', 'x'))).toBe(false);
  // 확장자가 다르면 400, zip 이 아닌 .zip 도 400
  expect((await uploadDeck(cid, 'deck.pptx', 'x')).status).toBe(400);
  expect((await uploadDeck(cid, 'deck.zip', 'not a zip at all')).status).toBe(400);
});

test('zip 폭탄: 풀린 크기 합이 AXLAB_MAX_UPLOAD_MB 를 넘으면 413', async () => {
  const cid = setup();
  process.env.AXLAB_MAX_UPLOAD_MB = '1';
  const zeros = new Uint8Array(2 * 1024 * 1024);
  const zip = makeZip([{ name: 'index.html', data: HTML }, { name: 'big.bin', data: zeros, deflate: true }]);
  expect(zip.length).toBeLessThan(64 * 1024);
  expect((await uploadDeck(cid, 'deck.zip', zip)).status).toBe(413);
  expect(getDb().select().from(schema.files).where(eq(schema.files.courseId, cid)).all()).toEqual([]);
});

test('열쇠: 소속이 아니면·위조·만료·교안이 바뀌면·교안 기능이 꺼지면(학습자) 403', async () => {
  const cid = setup();
  const up = await uploadDeck(cid, 'deck.html', HTML);
  const fileId = up.body.slide!.id;
  // 열쇠 없음
  expect((await get(cid, [])).status).toBe(403);
  expect((await get(cid, ['nope', 'index.html'])).status).toBe(403);
  // 소속이 아닌 사람의 열쇠(서버가 만들어 줘도)
  expect((await get(cid, [D.deckKey(cid, fileId, 'x1'), 'index.html'])).status).toBe(403);
  // 다른 과정 열쇠
  const other = setup();
  expect((await get(other, [D.deckKey(cid, fileId, 's1'), 'index.html'])).status).toBe(403);
  // 위조(서명 바꿈)
  const k = D.deckKey(cid, fileId, 's1');
  expect((await get(cid, [k.slice(0, -2) + (k.endsWith('AA') ? 'BB' : 'AA'), 'index.html'])).status).toBe(403);
  // 만료
  expect((await get(cid, [D.deckKey(cid, fileId, 's1', Date.now() - D.DECK_KEY_TTL_MS - 1000), 'index.html'])).status).toBe(403);
  expect((await get(cid, [k, 'index.html'])).status).toBe(200);
  // 교안 꺼짐: 학습자 403, 강사 200
  await C.updateCourse(cid, { features: { slides: false } });
  expect((await get(cid, [k, 'index.html'])).status).toBe(403);
  expect((await get(cid, [D.deckKey(cid, fileId, 't1'), 'index.html'])).status).toBe(200);
  await C.updateCourse(cid, { features: { slides: true } });
  // 교안을 바꾸면 옛 열쇠는 403
  await uploadDeck(cid, 'deck2.html', HTML);
  expect((await get(cid, [k, 'index.html'])).status).toBe(403);
});

test('경로 조작: .. · 인코딩된 / · 없는 파일·폴더 → 404', async () => {
  const cid = setup();
  const up = await uploadDeck(cid, 'deck.zip', makeZip([{ name: 'index.html', data: HTML }, { name: 'css/a.css', data: 'p{}' }]));
  const k = D.deckKey(cid, up.body.slide!.id, 's1');
  for (const p of [['..', '..', 'axlab.db'], ['..', 'secret'], ['css', '..', '..', 'x'], ['../../axlab.db'], ['css%2F..'], ['.'], ['css'], ['nope.js'], ['a\\b'], ['']]) {
    expect((await get(cid, [k, ...p])).status, p.join('|')).toBe(404);
  }
  expect((await get(cid, [k, 'css', 'a.css'])).status).toBe(200);
});

test('PDF 교안은 그대로(kind pdf, url 없음, /slides 로 PDF)', async () => {
  const cid = setup();
  const up = await uploadDeck(cid, 'deck.pdf', PDF);
  expect(up.status).toBe(201);
  expect(up.body.slide).toMatchObject({ kind: 'pdf' });
  expect(up.body.slide!.url).toBeUndefined();
  expect(courseRow(cid).slideKind).toBe('pdf');
  as('s1');
  const res = await slidesRoute.GET(new Request('http://x/'), ctx(cid));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/pdf');
  expect((await uploadDeck(cid, 'fake.pdf', 'not pdf')).status).toBe(400);
});

test('zip 거부: 파일 a 와 폴더 a/b 가 함께·같은 경로 두 번 → 400(분명한 문구), 남는 파일 없음', async () => {
  const cid = setup();
  for (const entries of [
    [{ name: 'index.html', data: HTML }, { name: 'a', data: 'file' }, { name: 'a/b', data: 'in dir' }],
    [{ name: 'index.html', data: HTML }, { name: 'a/b', data: 'in dir' }, { name: 'a', data: 'file' }],
    [{ name: 'index.html', data: HTML }, { name: 'x.css', data: '1' }, { name: 'x.css', data: '2' }],
  ]) {
    const up = await uploadDeck(cid, 'deck.zip', makeZip(entries));
    expect(up.status).toBe(400);
    expect(up.body.error).toBe(D.DECK_CONFLICT);
  }
  expect(getDb().select().from(schema.files).where(eq(schema.files.courseId, cid)).all()).toEqual([]);
  expect(readdirSync(join(tmp.dir, 'files', cid))).toEqual([]);
});

test('교안 응답은 예상 못 한 오류(500)여도 샌드박스 CSP·nosniff 를 단다', async () => {
  const cid = setup();
  const up = await uploadDeck(cid, 'deck.html', HTML);
  const k = D.deckKey(cid, up.body.slide!.id, 's1');
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const saved = process.env.AXLAB_DATA_DIR;
  // 데이터 폴더 자리에 파일 → 비밀 읽기가 예상 못 한 오류로 실패
  const bogus = join(tmp.dir, 'axlab.db');
  process.env.AXLAB_DATA_DIR = bogus;
  try {
    const res = await get(cid, [k, 'index.html']);
    expect(res.status).toBe(500);
    expect(res.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-popups allow-forms');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  } finally {
    process.env.AXLAB_DATA_DIR = saved;
    err.mockRestore();
  }
});
