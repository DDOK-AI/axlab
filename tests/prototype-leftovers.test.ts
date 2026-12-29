import { expect, test } from 'vitest';

// 원본 프로토타입에서 온 빈 자리표시 상수(서버가 정해야 할 값)를 다시 들이지 않는다 — 빈 배열로 남아 '확인하는 척'만 했다(QA 2026-11-02)
test('빈 프로토타입 상수(TAKEN_PINS·genPin·COURSES·LEARNERS·TAKEN)가 없다', async () => {
  const course = await import('@/lib/course/data');
  const courses = await import('@/lib/courses/data');
  const login = await import('@/lib/login/data');
  for (const k of ['TAKEN_PINS', 'genPin']) expect(course).not.toHaveProperty(k);
  for (const k of ['COURSES', 'LEARNERS']) expect(courses).not.toHaveProperty(k);
  expect(login).not.toHaveProperty('TAKEN');
  // 닉네임은 여전히 피할 목록을 지킨다
  const avoid = login.ADJ.slice(0, 10).flatMap((a) => login.ANIMALS.map((n) => a + ' ' + n)); // 절반
  for (let i = 0; i < 50; i++) expect(avoid).not.toContain(login.makeNick(avoid));
});
