import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { parseKst, toKstInput } from '@/lib/time';
import { createCourseStore } from '@/lib/course/store';
import type { Quiz } from '@/lib/course/types';

// 응시 화면 스토어: 마감 자동 제출은 한 번만(토스트도 한 번), 실패해도 다시 시도하지 않는다. 답은 1초 뒤 임시 저장.

const T0 = parseKst('2026-11-02T10:00');
const local = (t: number) => toKstInput(t);

function quiz(over: Partial<Quiz> = {}): Quiz {
  return {
    id: 'z1', title: '퀴즈', desc: '', start: local(T0 - 3600_000), end: local(T0 + 3600_000), limit: 1, attempts: 1,
    reveal: 'instant', showAnswers: true, pass: 0, shuffleQ: false, shuffleO: false, visible: true,
    questions: [{ id: 'q1', type: 'mc', prompt: 'p', options: ['a', 'b'] } as unknown as Quiz['questions'][number]],
    ...over,
  };
}

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let pendingSubmit: ((r: Response) => void) | null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  calls = [];
  pendingSubmit = null;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'POST' && url.endsWith('/attempts')) return Promise.resolve(Response.json({ attempt: { id: 'a1', startedAt: T0, elapsedMs: 0, resumed: false, answers: {} } }, { status: 201 }));
    if (method === 'PATCH' && url.endsWith('/attempts')) return new Promise<Response>((res) => { pendingSubmit = res; });
    if (method === 'PUT') return Promise.resolve(Response.json({ ok: true }));
    return Promise.resolve(Response.json({ error: 'x' }, { status: 500 }));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function makeStore(z: Quiz) {
  const store = createCourseStore({
    viewerRole: 'student', initialTab: 'quiz', courseId: 'c1',
    quiz: { role: 'learner', quizzes: [z], mine: {} },
  });
  const toasts: string[] = [];
  store.subscribe((s, prev) => { if (s.toast && s.toast !== prev.toast) toasts.push(s.toast); });
  return { store, toasts };
}
const submits = () => calls.filter((c) => c.method === 'PATCH');

test('제한 시간이 끝나면 한 번만 자동 제출하고 토스트도 한 번, 실패하면 오류 토스트 한 번 뒤 다시 시도하지 않는다', async () => {
  const { store, toasts } = makeStore(quiz({ limit: 1 }));
  await store.getState().startQuiz('z1');
  expect(store.getState().quizView).toBe('take');
  await vi.advanceTimersByTimeAsync(61_000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(submits()).toHaveLength(1);
  expect(toasts.filter((t) => t === '제한 시간이 끝나 자동으로 제출했어요')).toHaveLength(1);

  pendingSubmit!(Response.json({ error: 'boom' }, { status: 500 }));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(submits()).toHaveLength(1);
  expect(toasts.filter((t) => t === '제출하지 못했어요. 잠시 후 다시 시도해 주세요')).toHaveLength(1);
  // 화면은 그대로 — 직접 다시 제출할 수 있다
  expect(store.getState().quizView).toBe('take');
  expect(store.getState().attemptId).toBe('a1');
  store.getState().dispose();
});

test('응시 기간 종료가 먼저 오면 기간 종료 문구로 한 번만 자동 제출', async () => {
  const { store, toasts } = makeStore(quiz({ limit: 0, end: local(T0 + 120_000) }));
  await store.getState().startQuiz('z1');
  await vi.advanceTimersByTimeAsync(Math.ceil((parseKst(local(T0 + 120_000)) - T0) / 1000) * 1000 + 5_000);
  expect(submits()).toHaveLength(1);
  expect(toasts.filter((t) => t === '응시 기간이 끝나 자동으로 제출했어요')).toHaveLength(1);
  expect(toasts).not.toContain('제한 시간이 끝나 자동으로 제출했어요');
  pendingSubmit!(Response.json({ score: 1, correct: { q1: true }, answers: { q1: 1, __time: 120 }, reveal: true, used: 1, forced: false, quiz: quiz() }));
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getState().quizView).toBe('result');
  store.getState().dispose();
});

test('답을 고르면 1초 뒤 한 번 임시 저장, 문제를 옮기면 바로 저장', async () => {
  const { store } = makeStore(quiz({ limit: 0 }));
  await store.getState().startQuiz('z1');
  store.getState().setAnswer('q1', 0);
  store.getState().setAnswer('q1', 1);
  await vi.advanceTimersByTimeAsync(1_100);
  const puts = calls.filter((c) => c.method === 'PUT');
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ url: '/api/courses/c1/quizzes/z1/attempts/a1/draft', body: { answers: { q1: 1 } } });
  store.getState().goQ(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
  store.getState().dispose();
});
