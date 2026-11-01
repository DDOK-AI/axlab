import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { multipartRequest } from './helpers/upload';

// 과정 기능 켜기·끄기(features)를 서버가 지킨다: 끈 기능은 학습자 API 가 403(퀴즈 목록은 빈 목록).
// 강사·보조강사는 꺼져 있어도 막지 않는다(준비할 수 있게).
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const Q = await import('@/server/quizzes');
const chat = await import('@/server/chat');
const quizzesRoute = await import('@/app/api/courses/[id]/quizzes/route');
const attemptsRoute = await import('@/app/api/courses/[id]/quizzes/[quizId]/attempts/route');
const draftRoute = await import('@/app/api/courses/[id]/quizzes/[quizId]/attempts/[attemptId]/draft/route');
const filesRoute = await import('@/app/api/courses/[id]/files/route');
const fileRoute = await import('@/app/api/courses/[id]/files/[fileId]/route');
const slidesRoute = await import('@/app/api/courses/[id]/slides/route');
const historyRoute = await import('@/app/api/channels/[id]/messages/route');
const { eq } = await import('drizzle-orm');
const { toKstInput } = await import('@/lib/time');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', '김강사', 'instructor');
addUser('s1', '홍길동', 'learner');
addUser('a1', '조교', 'learner');

const as = (userId: string) => {
  current = { userId, name: userId, kind: 'account' };
};
const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(`http://10.0.0.5:3000${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';

function upload(cid: string, name: string, content: string, path = `/api/courses/${cid}/files`) {
  return multipartRequest(`http://10.0.0.5:3000${path}`, name, content);
}

function setup() {
  const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's1', role: 'learner' }).run();
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 'a1', role: 'assistant', perms: [] }).run();
  return cid;
}
const off = (cid: string, f: string) => C.updateCourse(cid, { features: { [f]: false } });

test('퀴즈 꺼짐: 학습자 목록은 빈 목록, 응시 시작·임시 저장·제출 403 — 강사·보조강사는 그대로', async () => {
  const cid = setup();
  const quiz = Q.upsertQuiz(cid, null, {
    title: '퀴즈', desc: '', start: toKstInput(Date.now() - 3_600_000), end: toKstInput(Date.now() + 3_600_000), limit: 10, attempts: 2,
    reveal: 'instant', pass: 60, showAnswers: true, shuffleQ: false, shuffleO: false, visible: true,
    questions: [{ type: 'mc', prompt: '1+1', options: ['1', '2'], answer: 1 }],
  });
  as('s1');
  const started = await attemptsRoute.POST(req('/x', 'POST'), { params: Promise.resolve({ id: cid, quizId: quiz.id }) });
  expect(started.status).toBe(201);
  const attemptId = ((await started.json()) as { attempt: { id: string } }).attempt.id;

  await off(cid, 'quiz');
  const list = await (await quizzesRoute.GET(req('/x'), ctx(cid))).json();
  expect(list).toEqual({ role: 'learner', quizzes: [], mine: {} });
  const qctx = { params: Promise.resolve({ id: cid, quizId: quiz.id }) };
  expect((await attemptsRoute.POST(req('/x', 'POST'), qctx)).status).toBe(403);
  expect((await attemptsRoute.PATCH(req('/x', 'PATCH', { attemptId, answers: {} }), qctx)).status).toBe(403);
  expect((await draftRoute.PUT(req('/x', 'PUT', { answers: {} }), { params: Promise.resolve({ id: cid, quizId: quiz.id, attemptId }) })).status).toBe(403);

  as('t1');
  expect(((await (await quizzesRoute.GET(req('/x'), ctx(cid))).json()) as { quizzes: unknown[] }).quizzes).toHaveLength(1);
  as('a1');
  expect(((await (await quizzesRoute.GET(req('/x'), ctx(cid))).json()) as { quizzes: unknown[] }).quizzes).toHaveLength(1);
});

test('자료 꺼짐: 학습자 목록·내려받기·올리기 403(교안은 교안 기능을 따른다) — 강사·보조강사는 그대로', async () => {
  const cid = setup();
  as('t1');
  const data = (await (await filesRoute.POST(await upload(cid, 'a.csv', 'x,y'), ctx(cid))).json()) as { file: { id: string } };
  const deck = (await (await slidesRoute.POST(await upload(cid, 'deck.pdf', PDF, `/api/courses/${cid}/slides`), ctx(cid))).json()) as { file: { id: string } };
  await off(cid, 'files');

  as('s1');
  expect((await filesRoute.GET(req('/x'), ctx(cid))).status).toBe(403);
  expect((await filesRoute.POST(await upload(cid, 'hw.txt', 'hi'), ctx(cid))).status).toBe(403);
  const fctx = (fileId: string) => ({ params: Promise.resolve({ id: cid, fileId }) });
  expect((await fileRoute.GET(req('/x'), fctx(data.file.id))).status).toBe(403);
  // 교안 파일은 교안 기능이 켜져 있으면 받을 수 있다
  expect((await fileRoute.GET(req('/x'), fctx(deck.file.id))).status).toBe(200);
  expect((await slidesRoute.GET(req('/x'), ctx(cid))).status).toBe(200);

  as('a1');
  expect((await filesRoute.GET(req('/x'), ctx(cid))).status).toBe(200);
  expect((await fileRoute.GET(req('/x'), fctx(data.file.id))).status).toBe(200);
});

test('교안 꺼짐: 학습자 교안 403(자료 메뉴로 교안 파일을 받는 것도) — 강사는 그대로', async () => {
  const cid = setup();
  as('t1');
  const deck = (await (await slidesRoute.POST(await upload(cid, 'deck.pdf', PDF, `/api/courses/${cid}/slides`), ctx(cid))).json()) as { file: { id: string } };
  await off(cid, 'slides');
  as('s1');
  expect((await slidesRoute.GET(req('/x'), ctx(cid))).status).toBe(403);
  expect((await fileRoute.GET(req('/x'), { params: Promise.resolve({ id: cid, fileId: deck.file.id }) })).status).toBe(403);
  const { getSlideDeck } = await import('@/server/files');
  expect(getSlideDeck(cid, 's1')).toBeNull();
  as('t1');
  expect((await slidesRoute.GET(req('/x'), ctx(cid))).status).toBe(200);
});

test('소통 꺼짐: 학습자 과정 방 입장·보내기·반응·기록 403, 첫 값의 채널은 빈 목록 — 강사·보조강사는 그대로', async () => {
  const cid = setup();
  const ch = getDb().select().from(schema.channels).where(eq(schema.channels.courseId, cid)).all().find((c) => c.posting === 'all')!;
  const msg = chat.sendMessage('t1', { channelId: ch.id, text: '안녕하세요' });
  await off(cid, 'chat');

  expect(() => chat.requireChatMember(cid, 's1')).toThrow(expect.objectContaining({ status: 403 }));
  expect(() => chat.sendMessage('s1', { channelId: ch.id, text: '질문' })).toThrow(expect.objectContaining({ status: 403 }));
  expect(() => chat.toggleReaction('s1', { messageId: msg.id, emoji: '👍' })).toThrow(expect.objectContaining({ status: 403 }));
  expect(() => chat.openDm('s1', { courseId: cid, userId: 't1' })).toThrow(expect.objectContaining({ status: 403 }));
  as('s1');
  expect((await historyRoute.GET(req('/x'), ctx(ch.id))).status).toBe(403);
  expect(chat.chatInit(cid, 's1').channels).toEqual([]);

  expect(chat.requireChatMember(cid, 'a1')).toBe(cid);
  expect(chat.sendMessage('a1', { channelId: ch.id, text: '준비 중' }).text).toBe('준비 중');
  as('t1');
  expect((await historyRoute.GET(req('/x'), ctx(ch.id))).status).toBe(200);
  expect(chat.chatInit(cid, 't1').channels.length).toBeGreaterThan(0);
});

test('강제 제출(sweep)은 퀴즈가 꺼져 있어도 돈다', async () => {
  const cid = setup();
  const quiz = Q.upsertQuiz(cid, null, {
    title: '퀴즈', desc: '', start: toKstInput(Date.now() - 3_600_000), end: toKstInput(Date.now() + 3_600_000), limit: 1, attempts: 1,
    reveal: 'instant', pass: 60, showAnswers: true, shuffleQ: false, shuffleO: false, visible: true,
    questions: [{ type: 'mc', prompt: '1+1', options: ['1', '2'], answer: 1 }],
  });
  const a = Q.startAttempt(quiz.id, 's1');
  await off(cid, 'quiz');
  expect(Q.sweepExpiredAttempts(Date.now() + 5 * 60_000)).toBeGreaterThanOrEqual(1);
  const row = getDb().select().from(schema.quizAttempts).where(eq(schema.quizAttempts.id, a.id)).get();
  expect(row?.submittedAt).not.toBeNull();
});
