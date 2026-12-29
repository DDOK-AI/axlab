import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 교안을 바꾸거나 지울 때 판서가 있으면 confirmInkLoss 가 있어야 한다(없으면 409 + 개수). 개수는 직원만, 개인 필기는 합계만.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const lossRoute = await import('@/app/api/courses/[id]/slides/ink-loss/route');
const fileRoute = await import('@/app/api/courses/[id]/files/[fileId]/route');
const { and, eq } = await import('drizzle-orm');

const now = new Date();
for (const [id, kind] of [['t1', 'instructor'], ['s1', 'learner'], ['s2', 'learner']] as const) {
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind: kind }).run();
}
const as = (userId: string) => { current = { userId, name: userId, kind: 'account' }; };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
const BASE = 'http://10.0.0.5:3000';

function setup() {
  const cid = C.createCourse('t1', { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  for (const u of ['s1', 's2']) getDb().insert(schema.courseMembers).values({ courseId: cid, userId: u, role: 'learner' }).run();
  return cid;
}
async function upload(cid: string, name: string, q = '') {
  as('t1');
  const res = await slidesRoute.POST(await multipartRequest(`${BASE}/api/courses/${cid}/slides${q}`, name, PDF), ctx(cid));
  return { status: res.status, body: (await res.json()) as { slide?: { id: string }; error?: string; inkLoss?: Record<string, number> } };
}
const deckId = (cid: string) => getDb().select().from(schema.courses).where(eq(schema.courses.id, cid)).get()!.slideFileId;
function ink(cid: string, deck: string, owner: string | null, n: number) {
  for (let i = 0; i < n; i++) {
    getDb().insert(schema.annotations).values({ courseId: cid, deckFileId: deck, page: 0, strokeId: `${owner ?? 'shared'}-${i}`, ownerId: owner, ownerKey: owner ?? '', data: { secret: 'private-note' } }).run();
  }
}
const count = (cid: string) => getDb().select().from(schema.annotations).where(eq(schema.annotations.courseId, cid)).all().length;
const audits = (cid: string) => getDb().select().from(schema.auditEvents).where(and(eq(schema.auditEvents.courseId, cid), eq(schema.auditEvents.action, 'ink.cleared_by_deck_replace'))).all();

test('판서 없는 교안은 확인 없이 바꾸고 지운다(감사 없음)', async () => {
  const cid = setup();
  expect((await upload(cid, 'a.pdf')).status).toBe(201);
  expect((await upload(cid, 'b.pdf')).status).toBe(201);
  as('t1');
  expect((await slidesRoute.DELETE(new Request(`${BASE}/api/courses/${cid}/slides`, { method: 'DELETE' }), ctx(cid))).status).toBe(200);
  expect(audits(cid)).toHaveLength(0);
});

test('판서가 있으면 바꾸기는 409 + 개수, 아무것도 바뀌지 않고, 확인하면 바뀌고 감사가 남는다', async () => {
  const cid = setup();
  const first = (await upload(cid, 'a.pdf')).body.slide!.id;
  ink(cid, first, null, 3);
  ink(cid, first, 's1', 2);
  ink(cid, first, 's2', 5);
  const r = await upload(cid, 'b.pdf');
  expect(r.status).toBe(409);
  expect(r.body.inkLoss).toEqual({ sharedStrokes: 3, personalStrokes: 7, personalPeople: 2 });
  expect(deckId(cid)).toBe(first);
  expect(count(cid)).toBe(10);
  const ok = await upload(cid, 'b.pdf', '?confirmInkLoss=true');
  expect(ok.status).toBe(201);
  expect(deckId(cid)).not.toBe(first);
  expect(count(cid)).toBe(0);
  const a = audits(cid);
  expect(a).toHaveLength(1);
  expect(JSON.parse(a[0].meta as string)).toMatchObject({ reason: 'replace', sharedStrokes: 3, personalStrokes: 7, personalPeople: 2 });
  expect(a[0].targetId).toBe(first);
});

test('교안 지우기(slides DELETE)·파일 지우기(files DELETE) 도 판서가 있으면 409, 확인하면 지움 + 감사', async () => {
  const cid = setup();
  const d1 = (await upload(cid, 'a.pdf')).body.slide!.id;
  ink(cid, d1, null, 2);
  as('t1');
  let res = await slidesRoute.DELETE(new Request(`${BASE}/api/courses/${cid}/slides`, { method: 'DELETE' }), ctx(cid));
  expect(res.status).toBe(409);
  expect((await res.json()).inkLoss.sharedStrokes).toBe(2);
  res = await fileRoute.DELETE(new Request(`${BASE}/api/courses/${cid}/files/${d1}`, { method: 'DELETE' }), { params: Promise.resolve({ id: cid, fileId: d1 }) });
  expect(res.status).toBe(409);
  expect(deckId(cid)).toBe(d1);
  res = await slidesRoute.DELETE(new Request(`${BASE}/api/courses/${cid}/slides?confirmInkLoss=true`, { method: 'DELETE' }), ctx(cid));
  expect(res.status).toBe(200);
  expect(count(cid)).toBe(0);
  expect(JSON.parse(audits(cid)[0].meta as string)).toMatchObject({ reason: 'delete', sharedStrokes: 2 });

  const d2 = (await upload(cid, 'b.pdf')).body.slide!.id;
  ink(cid, d2, 's1', 1);
  res = await fileRoute.DELETE(new Request(`${BASE}/api/courses/${cid}/files/${d2}?confirmInkLoss=true`, { method: 'DELETE' }), { params: Promise.resolve({ id: cid, fileId: d2 }) });
  expect(res.status).toBe(200);
  expect(count(cid)).toBe(0);
  expect(audits(cid)).toHaveLength(2);
});

test('ink-loss 엔드포인트: 직원만, 개수만(내용 없음), 교안이 없으면 null', async () => {
  const cid = setup();
  as('t1');
  let res = await lossRoute.GET(new Request(`${BASE}/api/courses/${cid}/slides/ink-loss`), ctx(cid));
  expect(await res.json()).toEqual({ inkLoss: null });
  const d = (await upload(cid, 'a.pdf')).body.slide!.id;
  ink(cid, d, null, 1);
  ink(cid, d, 's1', 4);
  res = await lossRoute.GET(new Request(`${BASE}/api/courses/${cid}/slides/ink-loss`), ctx(cid));
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ inkLoss: { sharedStrokes: 1, personalStrokes: 4, personalPeople: 1 } });
  expect(text).not.toContain('private-note');
  expect(text).not.toContain('s1');
  as('s1');
  res = await lossRoute.GET(new Request(`${BASE}/api/courses/${cid}/slides/ink-loss`), ctx(cid));
  expect(res.status).toBe(403);
  current = null;
  res = await lossRoute.GET(new Request(`${BASE}/api/courses/${cid}/slides/ink-loss`), ctx(cid));
  expect(res.status).toBe(401);
});
