import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { grade, isCorrect, ms } from '@/lib/course/data';
import type { Answers, MyQuiz, Question, Quiz, QuizListView, QuizSub, QuizSubmitResult, Reveal } from '@/lib/course/types';
import { auditIf, type AuditBy } from './audit';
import { josa } from '@/lib/josa';
import { CourseError, requireCourseRole, type CourseRole } from './courses';
import { featureBlocked } from './features';
import { getDb } from './db';
import { courseMembers, quizAttempts, quizQuestions, quizzes } from './db/schema';
import { listMembers } from './roster';
import { log } from './log';

export type { MyQuiz, QuizListView, QuizSub, QuizSubmitResult };

// 퀴즈 저장·응시·채점. 채점과 정답 공개 여부는 서버가 정한다.
//
// 시각: 퀴즈 start/end 는 'YYYY-MM-DDTHH:mm'(시간대 없음) — 서버의 지역 시각으로 읽는다(교육장 서버·브라우저가 같은 시간대라는 전제).
// 응시: 시작(startAttempt) 때 startedAt 을 저장한다. 응시 중 답은 임시 저장(saveDraft)으로 계속 서버에 남는다.
//  - 마감 = min(시작 + limit 분, 응시 기간 종료) (limit 0 = 응시 기간 종료만). deadlineOf.
//  - 마감 + GRACE_MS 가 지나면 마지막 임시 저장 답으로 강제 제출한다(submittedAt = 마감, forced) — 브라우저가 닫혀 있어도.
//    목록·시작·임시 저장·제출 때 그 퀴즈를 먼저 정리하고, 주기 정리(startQuizSweeper, SWEEP_MS)도 돈다.
//  - 마감 + GRACE_MS 안의 제출은 보낸 답으로 채점, 그 뒤 제출은 보낸 답을 버리고 강제 제출된 결과를 돌려준다.
//  - 제출하지 않은 응시가 있으면 새로 만들지 않고 그 응시를(임시 저장 답과 함께) 이어서 쓴다(응시 횟수는 제출한 것만 센다).
// 정답(answer)·해설(explain): 학습자에게는 공개 조건(reveal)과 '정답과 해설 함께 보여 주기'(showAnswers)가 모두 맞을 때만 보낸다.
//  - instant: 내가 한 번이라도 제출한 뒤 · after: 응시 기간 종료(+GRACE_MS) 뒤 · never: 보내지 않는다.
//  - 공개 전에는 점수·정오표도 보내지 않는다(score: null).

export const GRACE_MS = 30_000;

const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const REVEALS: Reveal[] = ['instant', 'after', 'never'];
const MAX_QUESTIONS = 200;
const MAX_OPTIONS = 4; // 화면은 A–D
const SA_MAX = 500;

type QuizRow = typeof quizzes.$inferSelect;
type QuestionRow = typeof quizQuestions.$inferSelect;
type AttemptRow = typeof quizAttempts.$inferSelect;

// ── 권한 ───────────────────────────────────────────────────────────────────

function memberOf(courseId: string, userId: string) {
  return getDb()
    .select()
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
}

function isManager(m: ReturnType<typeof memberOf>): boolean {
  return m?.role === 'instructor' || (m?.role === 'assistant' && (m.perms ?? []).includes('quiz'));
}

// 퀴즈를 만들고 고칠 수 있는 사람: instructor, perms 에 quiz 가 있는 assistant. 아니면 403.
export function requireQuizManager(courseId: string, userId: string): CourseRole {
  const m = memberOf(courseId, userId);
  if (!m || !isManager(m)) throw new CourseError(403, 'Forbidden');
  return m.role;
}

// ── 행 ↔ Quiz ──────────────────────────────────────────────────────────────

function toQuestion(r: QuestionRow): Question {
  const base = {
    id: r.id,
    prompt: r.prompt,
    ...(r.explain ? { explain: r.explain } : {}),
    ...(r.code ? { code: r.code } : {}),
    ...(r.image ? { image: r.image } : {}),
    ...(r.imageAlt ? { imageAlt: r.imageAlt } : {}),
  };
  return r.type === 'mc'
    ? { ...base, type: 'mc', options: r.options ?? [], answer: Number(r.answer) }
    : { ...base, type: 'sa', answer: String(r.answer) };
}

function toQuiz(r: QuizRow, qs: QuestionRow[]): Quiz {
  return {
    id: r.id,
    title: r.title,
    desc: r.desc,
    start: r.start,
    end: r.end,
    limit: r.limit,
    attempts: r.attempts,
    reveal: r.reveal,
    showAnswers: r.showAnswers,
    pass: r.pass,
    shuffleQ: r.shuffleQ,
    shuffleO: r.shuffleO,
    visible: r.visible,
    questions: qs.map(toQuestion),
  };
}

function questionsOf(quizIds: string[]): Map<string, QuestionRow[]> {
  const out = new Map<string, QuestionRow[]>();
  if (!quizIds.length) return out;
  for (const q of getDb()
    .select()
    .from(quizQuestions)
    .where(inArray(quizQuestions.quizId, quizIds))
    .orderBy(asc(quizQuestions.position))
    .all()) {
    const list = out.get(q.quizId) ?? [];
    list.push(q);
    out.set(q.quizId, list);
  }
  return out;
}

// 퀴즈 여러 개를 한 번에(문제 포함) — 두 문장
function loadQuizzes(quizIds: string[]): Map<string, Quiz> {
  const out = new Map<string, Quiz>();
  if (!quizIds.length) return out;
  const rows = getDb().select().from(quizzes).where(inArray(quizzes.id, quizIds)).all();
  const qmap = questionsOf(rows.map((r) => r.id));
  for (const r of rows) out.set(r.id, toQuiz(r, qmap.get(r.id) ?? []));
  return out;
}

// 응시를 퀴즈별로 한 번에 묶는다(각 묶음 안은 받은 순서 그대로)
function byQuiz(atts: AttemptRow[]): Map<string, AttemptRow[]> {
  const out = new Map<string, AttemptRow[]>();
  for (const a of atts) {
    const list = out.get(a.quizId);
    if (list) list.push(a);
    else out.set(a.quizId, [a]);
  }
  return out;
}

function loadQuiz(quizId: string): { row: QuizRow; quiz: Quiz } | null {
  const row = getDb().select().from(quizzes).where(eq(quizzes.id, quizId)).get();
  if (!row) return null;
  return { row, quiz: toQuiz(row, questionsOf([row.id]).get(row.id) ?? []) };
}

// URL 의 과정에 속한 퀴즈만. 아니면 404.
export function getQuizInCourse(courseId: string, quizId: string): Quiz {
  const got = loadQuiz(quizId);
  if (!got || got.row.courseId !== courseId) throw new CourseError(404, 'Quiz not found');
  return got.quiz;
}

// ── 공개 규칙 ───────────────────────────────────────────────────────────────

export function isRevealed(quiz: Pick<Quiz, 'reveal' | 'end'>, submitted: boolean, now: number): boolean {
  if (quiz.reveal === 'instant') return submitted;
  if (quiz.reveal === 'after') return now > ms(quiz.end) + GRACE_MS;
  return false;
}

const submittedOf = (attempts: AttemptRow[]) =>
  attempts.filter((a) => a.submittedAt != null).sort((a, b) => (a.submittedAt as number) - (b.submittedAt as number));

// 학습자에게 보내는 퀴즈 — 공개 전(또는 showAnswers 꺼짐)이면 정답·해설을 뺀다.
// 반환형은 Quiz 지만, 정답이 빠진 문제의 answer 는 없다(화면은 공개됐을 때만 answer 를 읽는다).
export function serializeForLearner(quiz: Quiz, myAttempts: AttemptRow[], now: number): Quiz {
  const reveal = isRevealed(quiz, submittedOf(myAttempts).length > 0, now);
  if (reveal && quiz.showAnswers) return quiz;
  return {
    ...quiz,
    questions: quiz.questions.map((q) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { answer, explain, ...rest } = q;
      return rest as Question;
    }),
  };
}

function correctMap(quiz: Quiz, answers: Answers): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const q of quiz.questions) out[q.id] = isCorrect(q, answers[q.id]);
  return out;
}

function myQuiz(quiz: Quiz, myAttempts: AttemptRow[], now: number): MyQuiz {
  const subs = submittedOf(myAttempts);
  const last = subs[subs.length - 1];
  const reveal = isRevealed(quiz, subs.length > 0, now);
  const answers = last ? (last.answers as Answers) : null;
  return {
    used: subs.length,
    answers,
    score: answers && reveal ? grade(quiz, answers) : null,
    correct: answers && reveal ? correctMap(quiz, answers) : null,
  };
}

// ── 목록 ───────────────────────────────────────────────────────────────────

// 과정의 퀴즈. 퀴즈 관리자(강사·quiz 권한 보조강사)는 정답 포함 전체 + 응시 현황(학습자 명단·점수).
// 그 외(학습자, quiz 권한 없는 보조강사)는 공개된(문제가 있는) 퀴즈만 학습자용으로 — 명단·다른 사람 점수는 없다.
export function listQuizzes(courseId: string, viewer: { userId: string }, now: number = Date.now()): QuizListView {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant', 'learner']);
  const db = getDb();
  const rows = db.select().from(quizzes).where(eq(quizzes.courseId, courseId)).orderBy(asc(quizzes.createdAt)).all();
  const qmap = questionsOf(rows.map((r) => r.id));
  const all = rows.map((r) => toQuiz(r, qmap.get(r.id) ?? []));
  const ids = all.map((z) => z.id);
  // 마감이 지난 열린 응시는 읽기 전에 강제 제출(목록·응시 현황이 늘 맞도록)
  sweepExpiredAttempts(now, ids);
  // 퀴즈 기능이 꺼져 있으면 학습자에게는 빈 목록(src/server/features.ts)
  if (featureBlocked(courseId, viewer.userId, 'quiz')) return { role: 'learner', quizzes: [], mine: {} };

  if (isManager(memberOf(courseId, viewer.userId))) {
    const learners = listMembers(courseId).students.map((s) => ({ id: s.id as string, name: s.name || s.email }));
    const subs: Record<string, QuizSub[]> = {};
    const atts = byQuiz(ids.length ? db.select().from(quizAttempts).where(inArray(quizAttempts.quizId, ids)).all() : []);
    for (const z of all) {
      const last = new Map<string, AttemptRow>();
      for (const a of submittedOf(atts.get(z.id) ?? [])) last.set(a.userId, a);
      subs[z.id] = [...last.values()].map((a) => ({
        userId: a.userId,
        score: grade(z, a.answers as Answers),
        secs: Number((a.answers as Answers).__time ?? 0),
        at: a.submittedAt as number,
        forced: a.forced,
      }));
    }
    return { role: 'staff', canManage: true, quizzes: all, learners, subs };
  }

  const shown = all.filter((z) => z.visible && z.questions.length > 0);
  const mineAtts = byQuiz(
    shown.length
      ? db
          .select()
          .from(quizAttempts)
          .where(and(inArray(quizAttempts.quizId, shown.map((z) => z.id)), eq(quizAttempts.userId, viewer.userId)))
          .all()
      : [],
  );
  const mine: Record<string, MyQuiz> = {};
  const quizzesOut = shown.map((z) => {
    const my = mineAtts.get(z.id) ?? [];
    mine[z.id] = myQuiz(z, my, now);
    return serializeForLearner(z, my, now);
  });
  return { role: 'learner', quizzes: quizzesOut, mine };
}

// ── 저장 ───────────────────────────────────────────────────────────────────

const bad = (what: string) => new CourseError(400, 'Invalid ' + what);

function text(raw: unknown, what: string, max: number, required: boolean): string {
  if (raw == null && !required) return '';
  if (typeof raw !== 'string') throw bad(what);
  const s = raw.trim();
  if ((required && !s) || s.length > max) throw bad(what);
  return s;
}

function int(raw: unknown, what: string, min: number, max: number): number {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw bad(what);
  return n;
}

function dt(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || !DT_RE.test(raw) || Number.isNaN(ms(raw))) throw bad(what);
  return raw;
}

function bool(raw: unknown, what: string): boolean {
  if (typeof raw !== 'boolean') throw bad(what);
  return raw;
}

// 코드 블록은 들여쓰기를 지킨다(뒤쪽 공백만 뺀다)
function codeText(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || raw.length > 20000) throw bad('code');
  return raw.trim() ? raw.replace(/\s+$/, '') : null;
}

type QuestionInsert = typeof quizQuestions.$inferInsert;

function cleanQuestion(raw: unknown, quizId: string, position: number, keepIds: Set<string>, used: Set<string>): QuestionInsert {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('question');
  const q = raw as Record<string, unknown>;
  // 같은 퀴즈의 기존 문제 id 만 이어 쓴다(응시 기록의 답이 문제 id 로 묶여 있다). 그 외는 새 id.
  const id = typeof q.id === 'string' && keepIds.has(q.id) && !used.has(q.id) ? q.id : crypto.randomUUID();
  used.add(id);
  const common = {
    id,
    quizId,
    position,
    prompt: text(q.prompt, 'prompt', 2000, true),
    explain: text(q.explain, 'explain', 2000, false) || null,
    code: codeText(q.code),
    image: text(q.image, 'image', 2048, false) || null,
    imageAlt: text(q.imageAlt, 'imageAlt', 200, false) || null,
  };
  if (q.type === 'mc') {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > MAX_OPTIONS) throw bad('options');
    const options = q.options.map((o) => text(o, 'option', 500, true));
    const answer = int(q.answer, 'answer', 0, options.length - 1);
    return { ...common, type: 'mc', options, answer };
  }
  if (q.type === 'sa') return { ...common, type: 'sa', options: null, answer: text(q.answer, 'answer', SA_MAX, true) };
  throw bad('question type');
}

type QuizFields = Omit<typeof quizzes.$inferInsert, 'id' | 'courseId' | 'createdAt'>;

// 만들기(quizId = null) 또는 고치기. input 에 있는 필드만 바꾸고, questions 가 있으면 문제 목록을 통째로 바꾼다.
// 문제가 없는 퀴즈는 공개할 수 없다(visible = false 로 저장).
// 권한 확인은 부르는 쪽(requireQuizManager)에서 한다.
// by 가 있으면 공개(visible false→true)는 quiz.publish, 공개 해제(true→false)는 quiz.close 로 감사 기록.
export function upsertQuiz(courseId: string, quizId: string | null, input: Record<string, unknown>, by?: AuditBy): Quiz {
  const db = getDb();
  const cur = quizId ? getQuizInCourse(courseId, quizId) : null;
  const pick = <K extends keyof Quiz>(k: K) => (input[k] !== undefined ? input[k] : cur?.[k]);
  const f: QuizFields = {
    title: text(pick('title'), 'title', 100, true),
    desc: text(pick('desc') ?? '', 'desc', 2000, false),
    start: dt(pick('start'), 'start'),
    end: dt(pick('end'), 'end'),
    limit: int(pick('limit') ?? 10, 'limit', 0, 1440),
    attempts: int(pick('attempts') ?? 1, 'attempts', 0, 100),
    reveal: (() => {
      const r = pick('reveal') ?? 'instant';
      if (!REVEALS.includes(r as Reveal)) throw bad('reveal');
      return r as Reveal;
    })(),
    showAnswers: bool(pick('showAnswers') ?? true, 'showAnswers'),
    pass: int(pick('pass') ?? 0, 'pass', 0, 100),
    shuffleQ: bool(pick('shuffleQ') ?? false, 'shuffleQ'),
    shuffleO: bool(pick('shuffleO') ?? false, 'shuffleO'),
    visible: bool(pick('visible') ?? false, 'visible'),
  };
  if (ms(f.end) <= ms(f.start)) throw new CourseError(400, 'End is before start');

  const id = cur?.id ?? crypto.randomUUID();
  let qs: QuestionInsert[] | null = null;
  if (input.questions !== undefined) {
    if (!Array.isArray(input.questions) || input.questions.length > MAX_QUESTIONS) throw bad('questions');
    const keep = new Set((cur?.questions ?? []).map((q) => q.id));
    const used = new Set<string>();
    qs = input.questions.map((q, i) => cleanQuestion(q, id, i, keep, used));
  }
  const count = qs ? qs.length : (cur?.questions.length ?? 0);
  if (!count) f.visible = false;

  db.transaction((tx) => {
    if (cur) tx.update(quizzes).set(f).where(eq(quizzes.id, id)).run();
    else tx.insert(quizzes).values({ ...f, id, courseId }).run();
    if (qs) {
      tx.delete(quizQuestions).where(eq(quizQuestions.quizId, id)).run();
      if (qs.length) tx.insert(quizQuestions).values(qs).run();
    }
  });
  const was = cur?.visible ?? false;
  if (was !== f.visible) {
    auditIf(by, f.visible
      ? { courseId, action: 'quiz.publish', targetType: 'quiz', targetId: id, summary: `퀴즈 "${f.title}"${josa(f.title, '을/를')} 공개했어요` }
      : { courseId, action: 'quiz.close', targetType: 'quiz', targetId: id, summary: `퀴즈 "${f.title}"${josa(f.title, '을/를')} 마감했어요(비공개)` });
  }
  return getQuizInCourse(courseId, id);
}

// 퀴즈 삭제 — 문제·응시 기록도 함께(외래 키 cascade).
export function deleteQuiz(courseId: string, quizId: string): void {
  getQuizInCourse(courseId, quizId);
  getDb().delete(quizzes).where(eq(quizzes.id, quizId)).run();
}

// ── 응시 ───────────────────────────────────────────────────────────────────

// 응시 마감 시각: 제한 시간(limit 분)이 있으면 min(시작 + limit, 응시 기간 종료), 없으면 응시 기간 종료.
export function deadlineOf(quiz: Pick<Quiz, 'limit' | 'end'>, startedAt: number): number {
  const end = ms(quiz.end);
  return quiz.limit > 0 ? Math.min(startedAt + quiz.limit * 60_000, end) : end;
}

// 제출 답 정리: 이 퀴즈 문제의 답만, 객관식은 원래 보기 순서의 인덱스(정수), 단답형은 문자열.
function cleanAnswers(quiz: Quiz, raw: unknown): Answers {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Answers = {};
  for (const q of quiz.questions) {
    const v = src[q.id];
    if (q.type === 'mc') {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < q.options.length) out[q.id] = v;
    } else if (typeof v === 'string' && v.trim()) {
      out[q.id] = v.slice(0, SA_MAX);
    }
  }
  return out;
}

// 열린 응시를 제출 상태로 바꾼다. 아직 제출 안 된 행일 때만 바뀐다(동시에 두 번 와도 하나만) — 바뀌었으면 true.
function closeAttempt(a: AttemptRow, quiz: Quiz, raw: unknown, submittedAt: number, forced: boolean): boolean {
  let secs = Math.max(0, Math.floor((submittedAt - a.startedAt) / 1000));
  if (quiz.limit > 0) secs = Math.min(secs, quiz.limit * 60);
  const answers: Answers = { ...cleanAnswers(quiz, raw), __time: secs };
  const res = getDb()
    .update(quizAttempts)
    .set({ answers, score: grade(quiz, answers), submittedAt, forced })
    .where(and(eq(quizAttempts.id, a.id), isNull(quizAttempts.submittedAt)))
    .run();
  return res.changes === 1;
}

// 마감(+유예)이 지난 열린 응시를 마지막 임시 저장 답으로 강제 제출한다(submittedAt = 마감, forced).
// 브라우저를 닫았거나 오프라인이어도 결과가 남는다. quizIds 를 주면 그 퀴즈들만. 강제 제출한 수를 돌려준다.
export function sweepExpiredAttempts(now: number = Date.now(), quizIds?: string[]): number {
  if (quizIds && !quizIds.length) return 0;
  const db = getDb();
  const open = db
    .select()
    .from(quizAttempts)
    .where(quizIds ? and(isNull(quizAttempts.submittedAt), inArray(quizAttempts.quizId, quizIds)) : isNull(quizAttempts.submittedAt))
    .all();
  // 열린 응시의 퀴즈를 한 번에 읽는다(퀴즈마다 따로 읽지 않는다)
  const quizMap = loadQuizzes([...new Set(open.map((a) => a.quizId))]);
  let n = 0;
  for (const a of open) {
    const quiz = quizMap.get(a.quizId);
    if (!quiz) continue;
    const dl = deadlineOf(quiz, a.startedAt);
    if (now > dl + GRACE_MS && closeAttempt(a, quiz, a.answers, dl, true)) n++;
  }
  return n;
}

// 주기 정리: 프로세스마다 한 번만 켠다(src/instrumentation.ts). 아무도 화면을 열지 않아도 응시 현황이 맞도록.
export const SWEEP_MS = 30_000;
export function startQuizSweeper(): void {
  const g = globalThis as unknown as { __axlabQuizSweep?: ReturnType<typeof setInterval> };
  if (g.__axlabQuizSweep) return;
  g.__axlabQuizSweep = setInterval(() => {
    try {
      sweepExpiredAttempts();
    } catch (e) {
      log.error('[quiz] sweep failed', { err: e });
    }
  }, SWEEP_MS);
  g.__axlabQuizSweep.unref?.();
}

function ownAttempt(attemptId: string, userId: string, quizId?: string): { a: AttemptRow; quiz: Quiz } {
  const a = getDb().select().from(quizAttempts).where(eq(quizAttempts.id, attemptId)).get();
  if (!a || a.userId !== userId || (quizId !== undefined && a.quizId !== quizId)) throw new CourseError(404, 'Attempt not found');
  const got = loadQuiz(a.quizId);
  if (!got) throw new CourseError(404, 'Quiz not found');
  requireCourseRole(got.row.courseId, userId, ['learner']);
  return { a, quiz: got.quiz };
}

// 응시 시작. 학습자만(스태프의 미리 풀어보기는 기록하지 않는다 — 화면에서만).
// 비공개·문제 없음·응시 기간 밖·응시 횟수 초과면 409. 제출하지 않은 응시가 있으면 그것을(임시 저장한 답과 함께) 돌려준다.
// 마감이 지난 열린 응시는 먼저 강제 제출된다(응시 1회로 센다). elapsedMs = 서버 기준 경과 시간(브라우저 시계와 무관하게 타이머를 맞춘다).
export function startAttempt(
  quizId: string,
  userId: string,
  now: number = Date.now(),
): { id: string; startedAt: number; elapsedMs: number; resumed: boolean; answers: Answers } {
  const got = loadQuiz(quizId);
  if (!got) throw new CourseError(404, 'Quiz not found');
  const { quiz, row } = got;
  requireCourseRole(row.courseId, userId, ['learner']);
  sweepExpiredAttempts(now, [quizId]);
  if (!quiz.visible || !quiz.questions.length) throw new CourseError(409, 'Quiz is not open');
  if (now < ms(quiz.start) || now > ms(quiz.end)) throw new CourseError(409, 'Quiz is not open');
  const db = getDb();
  const mine = db.select().from(quizAttempts).where(and(eq(quizAttempts.quizId, quizId), eq(quizAttempts.userId, userId))).all();
  const open = mine.find((a) => a.submittedAt == null);
  if (open) return { id: open.id, startedAt: open.startedAt, elapsedMs: Math.max(0, now - open.startedAt), resumed: true, answers: cleanAnswers(quiz, open.answers) };
  if (quiz.attempts > 0 && submittedOf(mine).length >= quiz.attempts) throw new CourseError(409, 'No attempts left');
  const id = crypto.randomUUID();
  db.insert(quizAttempts).values({ id, quizId, userId, answers: {}, startedAt: now }).run();
  return { id, startedAt: now, elapsedMs: 0, resumed: false, answers: {} };
}

// 응시 중 임시 저장(답만, 채점하지 않는다). 내 열린 응시만, 마감(+유예) 전까지.
// 이미 제출됐거나 마감이 지났으면 409(마감이 지났으면 그 자리에서 강제 제출한다).
export function saveDraft(attemptId: string, answers: unknown, by: { userId: string; quizId?: string; now?: number }): void {
  const { userId, now = Date.now() } = by;
  const { a, quiz } = ownAttempt(attemptId, userId, by.quizId);
  if (a.submittedAt != null) throw new CourseError(409, 'Already submitted');
  if (now > deadlineOf(quiz, a.startedAt) + GRACE_MS) {
    sweepExpiredAttempts(now, [quiz.id]);
    throw new CourseError(409, 'Already submitted');
  }
  getDb()
    .update(quizAttempts)
    .set({ answers: cleanAnswers(quiz, answers) })
    .where(and(eq(quizAttempts.id, a.id), isNull(quizAttempts.submittedAt)))
    .run();
}

// 제출·채점. 내 응시만. 점수는 grade()(src/lib/course/data.ts)로 서버가 매긴다. by.quizId 를 주면 그 퀴즈의 응시여야 한다.
//  - 마감 + GRACE_MS 안: 보낸 답으로 채점한다(전송 중이던 요청을 받는다).
//  - 그 뒤: 보낸 답은 버리고 마지막 임시 저장 답으로 강제 제출된 결과를 돌려준다.
//  - 이미 제출된 응시: 저장된 결과를 그대로 돌려준다(다시 채점하지 않는다 — 응답을 못 받고 다시 보낸 경우).
export function submitAttempt(attemptId: string, answers: unknown, by: { userId: string; quizId?: string; now?: number }): QuizSubmitResult {
  const { userId, now = Date.now() } = by;
  const { a, quiz } = ownAttempt(attemptId, userId, by.quizId);
  if (a.submittedAt == null) {
    if (now > deadlineOf(quiz, a.startedAt) + GRACE_MS) sweepExpiredAttempts(now, [quiz.id]);
    else closeAttempt(a, quiz, answers, now, false);
  }
  const db = getDb();
  const mine = db.select().from(quizAttempts).where(and(eq(quizAttempts.quizId, quiz.id), eq(quizAttempts.userId, userId))).all();
  const done = mine.find((x) => x.id === a.id);
  if (!done || done.submittedAt == null) throw new CourseError(409, 'Attempt is still open');
  const stored = done.answers as Answers;
  const reveal = isRevealed(quiz, true, now);
  return {
    score: reveal ? grade(quiz, stored) : null,
    answers: stored,
    reveal,
    correct: reveal ? correctMap(quiz, stored) : null,
    used: submittedOf(mine).length,
    forced: done.forced,
    quiz: serializeForLearner(quiz, mine, now),
  };
}
