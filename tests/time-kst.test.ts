import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// 모든 시각은 KST(src/lib/time.ts) — 서버 프로세스 시간대(TZ)가 UTC·뉴욕이어도 퀴즈 열림·마감·강제 제출과 화면 문자열이 같아야 한다.
const tmp = withTempDb();
const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
  tmp.cleanup();
});

const T = await import('@/lib/time');
const D = await import('@/lib/course/data');
const { buildNewCourse } = await import('@/lib/courses/data');
const { fmtLast } = await import('@/server/roster');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const Q = await import('@/server/quizzes');

const now = new Date();
getDb().insert(schema.users).values([
  { id: 't1', name: '김강사', email: 't1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'instructor' },
  { id: 's1', name: '홍길동', email: 's1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'learner' },
]).run();
const cid = C.createCourse('t1', { name: '파이썬', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 's1', role: 'learner' }).run();

// 2026-11-01 10:00 KST = 01:00Z
const KST_10 = Date.UTC(2026, 10, 1, 1, 0);
const MIN = 60_000;

describe.each(['UTC', 'America/New_York', 'Asia/Seoul'])('TZ=%s', (tz) => {
  test('프로세스 시간대가 실제로 바뀌었다(지역 해석은 달라진다)', () => {
    process.env.TZ = tz;
    const local = new Date('2026-11-01T10:00').getTime();
    expect(local === KST_10).toBe(tz === 'Asia/Seoul');
  });

  test('parseKst·toKstInput·서식: KST 벽시계', () => {
    process.env.TZ = tz;
    expect(T.parseKst('2026-11-01T10:00')).toBe(KST_10);
    expect(T.parseKst('2026-11-01')).toBe(Date.UTC(2026, 9, 31, 15, 0));
    expect(T.parseKst('2026-02-30T10:00')).toBeNaN();
    expect(T.parseKst('2026-11-01T24:00')).toBeNaN();
    expect(T.parseKst('nope')).toBeNaN();
    expect(T.toKstInput(KST_10)).toBe('2026-11-01T10:00');
    // 23:30Z = 다음날 08:30 KST
    expect(T.toKstInput(Date.UTC(2026, 10, 1, 23, 30))).toBe('2026-11-02T08:30');
    expect(T.kstStamp(KST_10 + 5_000)).toBe('2026.11.01 10:00:05');
    expect(T.kstMonthDay(KST_10)).toBe('11월 1일');
    expect(T.kstHm(Date.UTC(2026, 10, 1, 15, 5))).toBe('00:05');
    expect(D.fmtDT(D.localDT(KST_10))).toBe('11월 1일 10:00');
  });

  test('최근 접속: 오늘·어제 경계는 KST 자정', () => {
    process.env.TZ = tz;
    const nowMs = T.parseKst('2026-11-02T00:10');
    expect(T.fmtLastSeen(T.parseKst('2026-11-02T00:05'), nowMs)).toBe('오늘 00:05');
    expect(T.fmtLastSeen(T.parseKst('2026-11-01T23:50'), nowMs)).toBe('어제 23:50');
    expect(T.fmtLastSeen(T.parseKst('2026-10-30T09:07'), nowMs)).toBe('10.30 09:07');
    expect(fmtLast(new Date(T.parseKst('2026-11-01T23:50')), new Date(nowMs))).toBe('어제 23:50');
  });

  test('과정 상태(곧 시작·진행·종료)는 KST 날짜 경계', () => {
    process.env.TZ = tz;
    const draft = { title: 'C', start: '2026-11-02', end: '2026-11-20', ide: 'Jupyter' };
    expect(buildNewCourse(draft, 'x', 't', new Date(T.parseKst('2026-11-01T23:59'))).state).toBe('soon');
    expect(buildNewCourse(draft, 'x', 't', new Date(T.parseKst('2026-11-02T00:00'))).state).toBe('live');
    expect(buildNewCourse(draft, 'x', 't', new Date(T.parseKst('2026-11-21T00:00'))).state).toBe('done');
  });

  test('퀴즈(화면): 열림·마감 임박·기한 지남은 KST 응시 기간 기준', () => {
    process.env.TZ = tz;
    const z = D.mkQuiz({ id: 'z', title: 'Q', start: '2026-11-01T09:00', end: '2026-11-01T11:00', questions: [{ id: 'q', type: 'mc', prompt: 'p', options: ['a', 'b'], answer: 0 }] });
    vi.useFakeTimers({ now: KST_10 });
    expect(D.quizInfo(z, {}, {})).toMatchObject({ open: true, status: '마감 임박' });
    vi.setSystemTime(T.parseKst('2026-11-01T08:59'));
    expect(D.quizInfo(z, {}, {})).toMatchObject({ before: true, status: '예정' });
    vi.setSystemTime(T.parseKst('2026-11-01T11:01'));
    expect(D.quizInfo(z, {}, {})).toMatchObject({ after: true, status: '기한 지남' });
    expect(D.quizStats(z, [{ id: 's1', name: '홍' }], [], KST_10).rows[0].status).toBe('미응시');
  });

  test('퀴즈(서버): 응시 시작 409/200, 마감 시각, 강제 제출, 결과 공개는 KST 기준', () => {
    process.env.TZ = tz;
    const z = Q.upsertQuiz(cid, null, {
      title: 'KST ' + tz, desc: '', start: '2026-11-01T09:00', end: '2026-11-01T11:00', limit: 0, attempts: 1,
      reveal: 'after', pass: 0, showAnswers: true, shuffleQ: false, shuffleO: false, visible: true,
      questions: [{ type: 'mc', prompt: 'p', options: ['a', 'b'], answer: 0 }],
    });
    const start = T.parseKst('2026-11-01T09:00');
    const end = T.parseKst('2026-11-01T11:00');
    expect(() => Q.startAttempt(z.id, 's1', start - MIN)).toThrowError(expect.objectContaining({ status: 409 }));
    const a = Q.startAttempt(z.id, 's1', KST_10);
    expect(a.resumed).toBe(false);
    expect(Q.deadlineOf(Q.getQuizInCourse(cid, z.id), a.startedAt)).toBe(end);
    expect(Q.sweepExpiredAttempts(end + Q.GRACE_MS - 1, [z.id])).toBe(0);
    expect(Q.sweepExpiredAttempts(end + Q.GRACE_MS + 1, [z.id])).toBe(1);
    const row = getDb().select().from(schema.quizAttempts).all().find((r) => r.id === a.id);
    expect(row).toMatchObject({ submittedAt: end, forced: true });
    expect(() => Q.startAttempt(z.id, 's1', end + MIN)).toThrowError(expect.objectContaining({ status: 409 }));
    expect(Q.isRevealed(z, true, end)).toBe(false);
    expect(Q.isRevealed(z, true, end + Q.GRACE_MS + 1)).toBe(true);
  });
});
