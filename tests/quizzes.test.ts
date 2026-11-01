import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// API 라우트는 getViewerOrNull() 로 로그인한 사람을 읽는다 — 테스트는 아래 값을 그 사람으로 쓴다.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const Q = await import('@/server/quizzes');
const { grade } = await import('@/lib/course/data');
const quizzesRoute = await import('@/app/api/courses/[id]/quizzes/route');
const quizRoute = await import('@/app/api/courses/[id]/quizzes/[quizId]/route');
const attemptsRoute = await import('@/app/api/courses/[id]/quizzes/[quizId]/attempts/route');
const draftRoute = await import('@/app/api/courses/[id]/quizzes/[quizId]/attempts/[attemptId]/draft/route');
const { eq } = await import('drizzle-orm');
const { parseKst, toKstInput } = await import('@/lib/time');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
function join(courseId: string, userId: string, role: 'assistant' | 'learner', perms: Array<'quiz' | 'files' | 'students' | 'notice'> = []) {
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms }).run();
}
addUser('t1', '김강사', 'instructor');
addUser('s1', '홍길동', 'learner');
addUser('s2', '이도윤', 'learner');
addUser('aq', '퀴즈조교', 'learner');
addUser('an', '일반조교', 'learner');

const as = (userId: string | null) => {
  current = userId ? { userId, name: userId, kind: 'account' } : null;
};
const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(`http://10.0.0.5:3000${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ctxQ = (id: string, quizId: string) => ({ params: Promise.resolve({ id, quizId }) });

// 'YYYY-MM-DDTHH:mm'(KST 벽시계) — 지금에서 분 단위로 떨어진 시각
function at(minFromNow: number): string {
  return toKstInput(Date.now() + minFromNow * 60_000);
}

const QUESTIONS = [
  { type: 'mc', prompt: '1 + 1 은?', options: ['1', '2', '3', '4'], answer: 1, explain: '더하기' },
  { type: 'sa', prompt: '판다스 별칭은?', answer: 'pd', explain: 'import pandas as pd' },
  { type: 'mc', prompt: '참은?', options: ['True', 'False'], answer: 0 },
];

function setup() {
  const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  join(cid, 's1', 'learner');
  join(cid, 's2', 'learner');
  join(cid, 'aq', 'assistant', ['quiz']);
  join(cid, 'an', 'assistant', ['files']);
  return cid;
}

function mkQuiz(cid: string, over: Record<string, unknown> = {}) {
  return Q.upsertQuiz(cid, null, {
    title: '1주차 퀴즈', desc: '', start: at(-60), end: at(60), limit: 10, attempts: 1,
    reveal: 'instant', pass: 60, showAnswers: true, shuffleQ: false, shuffleO: false, visible: true,
    questions: QUESTIONS, ...over,
  });
}

async function listAs(cid: string, user: string) {
  as(user);
  const res = await quizzesRoute.GET(req(`/api/courses/${cid}/quizzes`), ctx(cid));
  expect(res.status).toBe(200);
  return res.json();
}
async function start(cid: string, qid: string, user: string) {
  as(user);
  return attemptsRoute.POST(req(`/api/courses/${cid}/quizzes/${qid}/attempts`, 'POST', {}), ctxQ(cid, qid));
}
async function submit(cid: string, qid: string, user: string, attemptId: string, answers: unknown) {
  as(user);
  return attemptsRoute.PATCH(req(`/api/courses/${cid}/quizzes/${qid}/attempts`, 'PATCH', { attemptId, answers }), ctxQ(cid, qid));
}
const hasSecrets = (quiz: { questions: object[] }) => quiz.questions.some((q) => 'answer' in q || 'explain' in q);

test('강사가 API 로 만들고 고친 퀴즈가 저장된다(문제 id 유지)', async () => {
  const cid = setup();
  as('t1');
  const res = await quizzesRoute.POST(req(`/api/courses/${cid}/quizzes`, 'POST', {
    title: '퀴즈', desc: '', start: at(-60), end: at(60), limit: '10', attempts: '1', reveal: 'after', pass: '0',
    showAnswers: true, shuffleQ: false, shuffleO: false, visible: true,
  }), ctx(cid));
  expect(res.status).toBe(201);
  const { quiz } = await res.json();
  // 문제가 없으면 공개되지 않는다
  expect(quiz).toMatchObject({ title: '퀴즈', limit: 10, reveal: 'after', visible: false, questions: [] });

  const r2 = await quizRoute.PATCH(req(`/api/courses/${cid}/quizzes/${quiz.id}`, 'PATCH', { questions: QUESTIONS, visible: true }), ctxQ(cid, quiz.id));
  expect(r2.status).toBe(200);
  const q2 = (await r2.json()).quiz;
  expect(q2.visible).toBe(true);
  expect(q2.questions).toHaveLength(3);
  expect(q2.questions[0]).toMatchObject({ type: 'mc', options: ['1', '2', '3', '4'], answer: 1, explain: '더하기' });

  // 문제 하나 지우기 — 남은 문제 id 는 그대로, 모르는 id 는 새로 만든다
  const kept = q2.questions.slice(1);
  const r3 = await quizRoute.PATCH(req(`/api/courses/${cid}/quizzes/${quiz.id}`, 'PATCH', { questions: [...kept, { id: 'other', type: 'sa', prompt: '새 문제', answer: 'x' }] }), ctxQ(cid, quiz.id));
  const q3 = (await r3.json()).quiz;
  expect(q3.questions.slice(0, 2).map((q: { id: string }) => q.id)).toEqual(kept.map((q: { id: string }) => q.id));
  expect(q3.questions[2].id).not.toBe('other');
});

test('퀴즈 관리는 강사와 quiz 권한 보조강사만 — 학습자·다른 권한 보조강사는 403', async () => {
  const cid = setup();
  const z = mkQuiz(cid);
  for (const u of ['s1', 'an']) {
    as(u);
    expect((await quizzesRoute.POST(req(`/api/courses/${cid}/quizzes`, 'POST', { title: 'x', start: at(0), end: at(10) }), ctx(cid))).status).toBe(403);
    expect((await quizRoute.PATCH(req(`/api/courses/${cid}/quizzes/${z.id}`, 'PATCH', { title: 'y' }), ctxQ(cid, z.id))).status).toBe(403);
    expect((await quizRoute.DELETE(req(`/api/courses/${cid}/quizzes/${z.id}`, 'DELETE'), ctxQ(cid, z.id))).status).toBe(403);
  }
  as('aq');
  expect((await quizRoute.PATCH(req(`/api/courses/${cid}/quizzes/${z.id}`, 'PATCH', { title: '바꿈' }), ctxQ(cid, z.id))).status).toBe(200);
  // 다른 과정의 퀴즈 id 로는 못 고친다
  const other = setup();
  as('t1');
  expect((await quizRoute.PATCH(req(`/api/courses/${other}/quizzes/${z.id}`, 'PATCH', { title: 'z' }), ctxQ(other, z.id))).status).toBe(404);
  // 소속이 아니면 목록도 403, 로그인 안 했으면 401
  as('t1');
  const lone = C.createCourse('t1', { name: '혼자', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  as('s1');
  expect((await quizzesRoute.GET(req(`/api/courses/${lone}/quizzes`), ctx(lone))).status).toBe(403);
  as(null);
  expect((await quizzesRoute.GET(req(`/api/courses/${cid}/quizzes`), ctx(cid))).status).toBe(401);
});

test('학습자 목록에는 제출 전 정답·해설이 없고, instant 는 제출 후에 생긴다', async () => {
  const cid = setup();
  const z = mkQuiz(cid);
  const before = await listAs(cid, 's1');
  expect(before.role).toBe('learner');
  expect(before.quizzes).toHaveLength(1);
  expect(hasSecrets(before.quizzes[0])).toBe(false);
  expect(before.mine[z.id]).toEqual({ used: 0, answers: null, score: null, correct: null });

  const st = await start(cid, z.id, 's1');
  expect(st.status).toBe(201);
  const { attempt } = await st.json();
  const r = await submit(cid, z.id, 's1', attempt.id, { [z.questions[0].id]: 1, [z.questions[1].id]: ' PD ', [z.questions[2].id]: 1 });
  expect(r.status).toBe(200);
  const body = await r.json();
  expect(body.reveal).toBe(true);
  expect(body.score).toBe(2);
  expect(body.correct).toEqual({ [z.questions[0].id]: true, [z.questions[1].id]: true, [z.questions[2].id]: false });
  expect(body.quiz.questions[0]).toMatchObject({ answer: 1, explain: '더하기' });

  const after = await listAs(cid, 's1');
  expect(after.quizzes[0].questions[1]).toMatchObject({ answer: 'pd' });
  expect(after.mine[z.id]).toMatchObject({ used: 1, score: 2 });
  // 다른 학습자에게는 여전히 없다
  const other = await listAs(cid, 's2');
  expect(hasSecrets(other.quizzes[0])).toBe(false);
});

test("reveal:'after' 는 마감 전 제출 후에도 정답·점수가 없고, 마감 후에 생긴다", async () => {
  const cid = setup();
  const z = mkQuiz(cid, { reveal: 'after' });
  const { attempt } = await (await start(cid, z.id, 's1')).json();
  const body = await (await submit(cid, z.id, 's1', attempt.id, { [z.questions[0].id]: 1 })).json();
  expect(body.reveal).toBe(false);
  expect(body.score).toBeNull();
  expect(body.correct).toBeNull();
  expect(hasSecrets(body.quiz)).toBe(false);
  const mid = await listAs(cid, 's1');
  expect(hasSecrets(mid.quizzes[0])).toBe(false);
  expect(mid.mine[z.id]).toMatchObject({ used: 1, score: null, correct: null });

  // 마감(+유예) 뒤
  const later = Date.now() + 2 * 60 * 60_000;
  const view = Q.listQuizzes(cid, { userId: 's1' }, later);
  if (view.role !== 'learner') throw new Error('learner view expected');
  expect(view.quizzes[0].questions[0]).toMatchObject({ answer: 1, explain: '더하기' });
  expect(view.mine[z.id]).toMatchObject({ score: 1 });
});

test("reveal:'never' 와 showAnswers:false 는 정답·해설을 보내지 않는다", async () => {
  const cid = setup();
  const never = mkQuiz(cid, { reveal: 'never', attempts: 0 });
  const scoreOnly = mkQuiz(cid, { reveal: 'instant', showAnswers: false, attempts: 0 });
  for (const z of [never, scoreOnly]) {
    const { attempt } = await (await start(cid, z.id, 's1')).json();
    const body = await (await submit(cid, z.id, 's1', attempt.id, { [z.questions[0].id]: 1 })).json();
    expect(hasSecrets(body.quiz)).toBe(false);
  }
  const later = Q.listQuizzes(cid, { userId: 's1' }, Date.now() + 2 * 60 * 60_000);
  if (later.role !== 'learner') throw new Error('learner view expected');
  for (const q of later.quizzes) expect(hasSecrets(q)).toBe(false);
  // 점수만 공개: 점수·정오는 있다
  expect(later.mine[scoreOnly.id]).toMatchObject({ score: 1, correct: { [scoreOnly.questions[0].id]: true } });
  expect(later.mine[never.id]).toMatchObject({ score: null, correct: null });
});

test('응시 횟수 1 → 제출 뒤 두 번째 시작은 409, 제출 전 다시 시작하면 같은 응시를 이어 쓴다', async () => {
  const cid = setup();
  const z = mkQuiz(cid, { attempts: 1 });
  const a1 = await (await start(cid, z.id, 's1')).json();
  const again = await start(cid, z.id, 's1');
  expect(again.status).toBe(200);
  expect((await again.json()).attempt).toMatchObject({ id: a1.attempt.id, startedAt: a1.attempt.startedAt, resumed: true });
  expect((await submit(cid, z.id, 's1', a1.attempt.id, {})).status).toBe(200);
  // 같은 응시를 다시 제출하면 저장된 결과를 그대로 돌려준다(새 답은 무시, 응시 횟수도 그대로)
  const dup = await submit(cid, z.id, 's1', a1.attempt.id, { [z.questions[0].id]: 1 });
  expect(dup.status).toBe(200);
  expect(await dup.json()).toMatchObject({ used: 1, score: 0, forced: false });
  const second = await start(cid, z.id, 's1');
  expect(second.status).toBe(409);
  expect((await second.json()).error).toBe('No attempts left');
  // 0 = 무제한
  const free = mkQuiz(cid, { attempts: 0 });
  for (let i = 0; i < 3; i++) {
    const a = await (await start(cid, free.id, 's1')).json();
    expect((await submit(cid, free.id, 's1', a.attempt.id, {})).status).toBe(200);
  }
});

test('비공개 퀴즈는 학습자 목록에 없고 시작도 409, 응시 기간 밖도 409', async () => {
  const cid = setup();
  const hidden = mkQuiz(cid, { visible: false });
  const future = mkQuiz(cid, { start: at(60), end: at(120) });
  const past = mkQuiz(cid, { start: at(-120), end: at(-60) });
  const list = await listAs(cid, 's1');
  expect(list.quizzes.map((q: { id: string }) => q.id)).not.toContain(hidden.id);
  for (const z of [hidden, future, past]) expect((await start(cid, z.id, 's1')).status).toBe(409);
  // 스태프는 시작(기록)할 수 없다 — 미리 풀어보기는 화면에서만
  expect((await start(cid, future.id, 't1')).status).toBe(403);
  // 퀴즈 관리자 목록에는 비공개 퀴즈와 정답이 있다
  const mgr = await listAs(cid, 'aq');
  expect(mgr.role).toBe('staff');
  expect(mgr.canManage).toBe(true);
  expect(mgr.quizzes.find((q: { id: string }) => q.id === hidden.id).questions[0].answer).toBe(1);
  // quiz 권한 없는 보조강사: 학습자 모양 — 비공개 퀴즈·정답·해설·명단·응시 현황 없음
  const open = mkQuiz(cid, { attempts: 0 });
  const { attempt } = await (await start(cid, open.id, 's1')).json();
  await submit(cid, open.id, 's1', attempt.id, { [open.questions[0].id]: 1 });
  const plain = await listAs(cid, 'an');
  expect(plain.role).toBe('learner');
  expect(plain).not.toHaveProperty('learners');
  expect(plain).not.toHaveProperty('subs');
  expect(plain.quizzes.map((q: { id: string }) => q.id)).not.toContain(hidden.id);
  for (const q of plain.quizzes) expect(hasSecrets(q)).toBe(false);
  expect(JSON.stringify(plain)).not.toContain('홍길동');
  expect(plain.mine[open.id]).toEqual({ used: 0, answers: null, score: null, correct: null });
});

test('서버 점수 = grade() 결과, 클라이언트가 보낸 점수·소요 시간·엉뚱한 답은 무시', async () => {
  const cid = setup();
  const z = mkQuiz(cid, { attempts: 0 });
  const answers = { [z.questions[0].id]: 1, [z.questions[1].id]: 'df.pd', [z.questions[2].id]: 7, ghost: 1, __time: 1, score: 99 };
  const { attempt } = await (await start(cid, z.id, 's1')).json();
  const body = await (await submit(cid, z.id, 's1', attempt.id, answers)).json();
  const stored = getDb().select().from(schema.quizAttempts).where(eq(schema.quizAttempts.id, attempt.id)).get()!;
  expect(body.score).toBe(grade(Q.getQuizInCourse(cid, z.id), stored.answers));
  expect(stored.score).toBe(body.score);
  // 범위 밖 보기·모르는 문제는 버린다, __time 은 서버가 잰 값
  expect(stored.answers).not.toHaveProperty('ghost');
  expect(stored.answers).not.toHaveProperty(z.questions[2].id);
  expect(stored.answers.__time).toBeLessThan(5);
  // 다른 사람의 응시는 제출할 수 없다
  const a2 = await (await start(cid, z.id, 's2')).json();
  expect((await submit(cid, z.id, 's1', a2.attempt.id, {})).status).toBe(404);
});

// 임시 저장 PUT
async function draft(cid: string, qid: string, user: string, attemptId: string, answers: unknown) {
  as(user);
  return draftRoute.PUT(
    req(`/api/courses/${cid}/quizzes/${qid}/attempts/${attemptId}/draft`, 'PUT', { answers }),
    { params: Promise.resolve({ id: cid, quizId: qid, attemptId }) },
  );
}
const attemptRow = (id: string) => getDb().select().from(schema.quizAttempts).where(eq(schema.quizAttempts.id, id)).get()!;

test('임시 저장만 하고 제출하지 않으면 제한 시간 마감 뒤 그 답으로 강제 제출된다(목록·응시 현황)', async () => {
  const cid = setup();
  const z = mkQuiz(cid, { limit: 1, attempts: 1 });
  const { attempt } = await (await start(cid, z.id, 's1')).json();
  expect((await draft(cid, z.id, 's1', attempt.id, { [z.questions[0].id]: 1, [z.questions[1].id]: 'pd', ghost: 3 })).status).toBe(200);
  // 다시 시작하면 같은 응시 + 임시 저장한 답
  const resumed = await (await start(cid, z.id, 's1')).json();
  expect(resumed.attempt).toMatchObject({ id: attempt.id, resumed: true, answers: { [z.questions[0].id]: 1, [z.questions[1].id]: 'pd' } });

  const dl = attempt.startedAt + 60_000;
  // 마감 + 유예 안에는 아직 열려 있다
  Q.listQuizzes(cid, { userId: 't1' }, dl + 10_000);
  expect(attemptRow(attempt.id).submittedAt).toBeNull();

  const later = dl + 31_000;
  const staff = Q.listQuizzes(cid, { userId: 't1' }, later);
  if (staff.role !== 'staff') throw new Error('staff view expected');
  expect(staff.subs[z.id]).toEqual([{ userId: 's1', score: 2, secs: 60, at: dl, forced: true }]);
  const row = attemptRow(attempt.id);
  expect(row).toMatchObject({ submittedAt: dl, forced: true, score: 2 });
  expect(row.answers).toEqual({ [z.questions[0].id]: 1, [z.questions[1].id]: 'pd', __time: 60 });
  const mine = Q.listQuizzes(cid, { userId: 's1' }, later);
  if (mine.role !== 'learner') throw new Error('learner view expected');
  expect(mine.mine[z.id]).toMatchObject({ used: 1, score: 2 });
  // 마감 뒤 임시 저장은 409
  expect(() => Q.saveDraft(attempt.id, {}, { userId: 's1', now: later })).toThrow(/Already submitted/);
});

test('제한 시간보다 응시 기간 종료가 먼저면 종료 시각에 강제 제출된다', () => {
  const cid = setup();
  const end = at(5);
  const z = mkQuiz(cid, { limit: 60, attempts: 0, end });
  const t0 = Date.now();
  const a = Q.startAttempt(z.id, 's1', t0);
  Q.saveDraft(a.id, { [z.questions[2].id]: 0 }, { userId: 's1', now: t0 + 1000 });
  expect(Q.deadlineOf(Q.getQuizInCourse(cid, z.id), a.startedAt)).toBe(parseKst(end));
  // 아무 요청 없이 주기 정리만으로
  expect(Q.sweepExpiredAttempts(parseKst(end) + 31_000)).toBe(1);
  expect(attemptRow(a.id)).toMatchObject({ submittedAt: parseKst(end), forced: true, score: 1 });
  // 두 번째 정리는 아무것도 안 한다
  expect(Q.sweepExpiredAttempts(parseKst(end) + 60_000)).toBe(0);
});

test('마감 + 유예 뒤 제출은 보낸 답을 버리고 강제 제출된 결과를 돌려준다, 유예 안의 제출은 보낸 답으로 채점', () => {
  const cid = setup();
  const z = mkQuiz(cid, { limit: 1, attempts: 0 });
  const t0 = Date.now();
  const a = Q.startAttempt(z.id, 's1', t0);
  Q.saveDraft(a.id, { [z.questions[0].id]: 0 }, { userId: 's1', now: t0 + 5000 });
  const r = Q.submitAttempt(a.id, { [z.questions[0].id]: 1, [z.questions[1].id]: 'pd' }, { userId: 's1', now: t0 + 5 * 60_000 });
  expect(r).toMatchObject({ forced: true, score: 0, used: 1 });
  expect(r.answers).toEqual({ [z.questions[0].id]: 0, __time: 60 });
  expect(attemptRow(a.id).submittedAt).toBe(t0 + 60_000);
  // 유예(30초) 안: 전송 중이던 제출은 보낸 답으로
  const b = Q.startAttempt(z.id, 's1', t0);
  const rb = Q.submitAttempt(b.id, { [z.questions[0].id]: 1 }, { userId: 's1', now: t0 + 60_000 + 20_000 });
  expect(rb).toMatchObject({ forced: false, score: 1 });
  expect(rb.answers.__time).toBe(60);
});

test('남의 응시에 임시 저장하면 404, 스태프는 403, 제출된 응시는 409', async () => {
  const cid = setup();
  const z = mkQuiz(cid, { attempts: 0 });
  const { attempt } = await (await start(cid, z.id, 's1')).json();
  expect((await draft(cid, z.id, 's2', attempt.id, { [z.questions[0].id]: 1 })).status).toBe(404);
  expect((await draft(cid, z.id, 't1', attempt.id, {})).status).toBe(404);
  expect(attemptRow(attempt.id).answers).toEqual({});
  // URL 의 퀴즈가 다르면 404
  const other = mkQuiz(cid);
  expect((await draft(cid, other.id, 's1', attempt.id, {})).status).toBe(404);
  await submit(cid, z.id, 's1', attempt.id, {});
  expect((await draft(cid, z.id, 's1', attempt.id, {})).status).toBe(409);
  as(null);
  expect((await draftRoute.PUT(req('/x', 'PUT', {}), { params: Promise.resolve({ id: cid, quizId: z.id, attemptId: attempt.id }) })).status).toBe(401);
});

test('마감이 지난 열린 응시는 다음 시작 때 먼저 강제 제출되어 응시 1회로 센다', () => {
  const cid = setup();
  const z = mkQuiz(cid, { limit: 1, attempts: 1 });
  const t0 = Date.now();
  const a = Q.startAttempt(z.id, 's1', t0);
  expect(() => Q.startAttempt(z.id, 's1', t0 + 2 * 60_000)).toThrow(/No attempts left/);
  expect(attemptRow(a.id).forced).toBe(true);
});

test('스태프 목록의 응시 현황: 학습자 명단 + 학습자마다 마지막 제출', async () => {
  const cid = setup();
  const z = mkQuiz(cid, { attempts: 0 });
  for (const [user, ans] of [['s1', 0], ['s1', 1]] as const) {
    const { attempt } = await (await start(cid, z.id, user)).json();
    await submit(cid, z.id, user, attempt.id, { [z.questions[0].id]: ans });
  }
  const staff = await listAs(cid, 't1');
  expect(staff.canManage).toBe(true);
  expect(staff.learners.map((l: { name: string }) => l.name).sort()).toEqual(['이도윤', '홍길동']);
  expect(staff.subs[z.id]).toHaveLength(1);
  expect(staff.subs[z.id][0]).toMatchObject({ userId: 's1', score: 1, forced: false });
});

test('퀴즈 삭제는 응시 기록도 지운다', async () => {
  const cid = setup();
  const z = mkQuiz(cid);
  const { attempt } = await (await start(cid, z.id, 's1')).json();
  await submit(cid, z.id, 's1', attempt.id, {});
  as('t1');
  expect((await quizRoute.DELETE(req(`/api/courses/${cid}/quizzes/${z.id}`, 'DELETE'), ctxQ(cid, z.id))).status).toBe(200);
  expect(getDb().select().from(schema.quizAttempts).where(eq(schema.quizAttempts.quizId, z.id)).all()).toHaveLength(0);
  expect(getDb().select().from(schema.quizQuestions).where(eq(schema.quizQuestions.quizId, z.id)).all()).toHaveLength(0);
});

test('잘못된 입력은 400', () => {
  const cid = setup();
  const base = { title: 't', start: at(0), end: at(10) };
  expect(() => Q.upsertQuiz(cid, null, { ...base, end: at(-10) })).toThrow(/before/);
  expect(() => Q.upsertQuiz(cid, null, { ...base, start: '2026-11-02' })).toThrow(/start/);
  expect(() => Q.upsertQuiz(cid, null, { ...base, reveal: 'sometimes' })).toThrow(/reveal/);
  expect(() => Q.upsertQuiz(cid, null, { ...base, questions: [{ type: 'mc', prompt: 'p', options: ['a'], answer: 0 }] })).toThrow(/options/);
  expect(() => Q.upsertQuiz(cid, null, { ...base, questions: [{ type: 'mc', prompt: 'p', options: ['a', 'b'], answer: 2 }] })).toThrow(/answer/);
  expect(() => Q.upsertQuiz(cid, null, { ...base, questions: [{ type: 'sa', prompt: 'p', answer: ' ' }] })).toThrow(/answer/);
});

// ── 특성 고정: 목록의 응시 현황·내 응시, 강제 제출(sweep) 대상 ─────────────────────────────

function attempt(quizId: string, userId: string, startedAt: number, submittedAt: number | null, answers: Record<string, string | number | undefined> = {}) {
  const id = crypto.randomUUID();
  getDb().insert(schema.quizAttempts).values({ id, quizId, userId, answers, startedAt, submittedAt }).run();
  return id;
}

test('응시 현황: 사람마다 마지막 제출(같은 시각이면 나중에 넣은 것), 순서는 첫 제출이 빠른 사람부터, 열린 응시는 빠진다', () => {
  const cid = setup();
  const z1 = mkQuiz(cid, { attempts: 0 });
  const z2 = mkQuiz(cid, { title: '2주차', attempts: 0 });
  const [q0, q1] = [z1.questions[0].id, z1.questions[1].id];
  const T = Date.now() - 600_000;
  // s2 가 먼저 제출, s1 은 나중. s1 의 마지막 두 제출은 같은 시각 — 나중에 넣은 행(정답)이 남는다
  attempt(z1.id, 's2', T, T + 1000, { [q0]: 0, __time: 3 });
  attempt(z1.id, 's1', T, T + 2000, { [q0]: 0, __time: 4 });
  attempt(z1.id, 's1', T, T + 5000, { [q0]: 0, __time: 5 });
  attempt(z1.id, 's1', T, T + 5000, { [q0]: 1, [q1]: 'pd', __time: 6 });
  attempt(z1.id, 's2', T, null, { [q0]: 1 });
  attempt(z2.id, 's1', T, T + 100, { __time: 1 });
  const v = Q.listQuizzes(cid, { userId: 't1' }, Date.now());
  if (v.role !== 'staff') throw new Error('staff view expected');
  expect(v.subs[z1.id].map((s) => [s.userId, s.secs, s.at])).toEqual([['s2', 3, T + 1000], ['s1', 6, T + 5000]]);
  expect(v.subs[z1.id][1].score).toBe(grade(v.quizzes[0], { [q0]: 1, [q1]: 'pd' }));
  expect(v.subs[z2.id].map((s) => s.userId)).toEqual(['s1']);
  expect(Object.keys(v.subs)).toEqual([z1.id, z2.id]);

  // 학습자: 내 응시만, 마지막 제출의 답·제출 횟수
  const mine = Q.listQuizzes(cid, { userId: 's1' }, Date.now());
  if (mine.role !== 'learner') throw new Error('learner view expected');
  expect(mine.mine[z1.id]).toMatchObject({ used: 3, answers: { [q0]: 1, [q1]: 'pd', __time: 6 } });
  expect(mine.mine[z2.id].used).toBe(1);
  const s2 = Q.listQuizzes(cid, { userId: 's2' }, Date.now());
  if (s2.role !== 'learner') throw new Error('learner view expected');
  expect(s2.mine[z1.id]).toMatchObject({ used: 1, answers: { [q0]: 0, __time: 3 } });
});

test('sweep: 마감 + 유예가 지난 열린 응시만 마감 시각으로 강제 제출, quizIds 로 좁힐 수 있다', () => {
  const cid = setup();
  const base = parseKst(at(0));
  const za = mkQuiz(cid, { start: toKstInput(base - 3600_000), end: toKstInput(base + 3600_000), limit: 10 });
  const zb = mkQuiz(cid, { start: toKstInput(base - 3600_000), end: toKstInput(base + 3600_000), limit: 0 });
  const zc = mkQuiz(cid, { start: toKstInput(base - 3600_000), end: toKstInput(base + 3600_000), limit: 5 });
  const now = base;
  const old = now - 11 * 60_000;
  const a1 = attempt(za.id, 's1', old, null, { [za.questions[0].id]: 1 }); // 10분 제한 — 지남
  const a2 = attempt(za.id, 's2', now - 10 * 60_000 + 1, null); // 아직 유예 안
  const a3 = attempt(zb.id, 's1', old, null); // 제한 없음 — 기간 종료 전
  const a4 = attempt(zc.id, 's2', old, null); // 5분 제한 — 지남
  const a5 = attempt(za.id, 's2', old, old + 1000); // 이미 제출
  expect(Q.sweepExpiredAttempts(now, [zb.id, zc.id])).toBe(1);
  expect(Q.sweepExpiredAttempts(now, [])).toBe(0);
  expect(Q.sweepExpiredAttempts(now)).toBe(1);
  const row = (id: string) => getDb().select().from(schema.quizAttempts).where(eq(schema.quizAttempts.id, id)).get()!;
  expect(row(a1)).toMatchObject({ forced: true, submittedAt: old + 10 * 60_000 });
  expect(row(a1).answers).toMatchObject({ [za.questions[0].id]: 1, __time: 600 });
  expect(row(a1).score).toBe(grade(za, row(a1).answers as never));
  expect(row(a4)).toMatchObject({ forced: true, submittedAt: old + 5 * 60_000 });
  expect(row(a2).submittedAt).toBeNull();
  expect(row(a3).submittedAt).toBeNull();
  expect(row(a5)).toMatchObject({ forced: false, submittedAt: old + 1000 });
  // 다시 돌려도 더 없다
  expect(Q.sweepExpiredAttempts(now)).toBe(0);
});
