import { expect, test } from 'vitest';
import { enterSubmits } from '@/components/login/LoginScreen';

// 계정 로그인: 아이디·비밀번호 칸에서 Enter 로 로그인(로그인 단추가 폼 제출이 아닌 링크라 기본 동작이 없었다 — QA 2026-11-02)
test('Enter 는 로그인할 수 있을 때만, 한글 조합 중 Enter 는 제외', () => {
  expect(enterSubmits({ key: 'Enter', nativeEvent: {} }, true)).toBe(true);
  expect(enterSubmits({ key: 'Enter', nativeEvent: { isComposing: true } }, true)).toBe(false);
  expect(enterSubmits({ key: 'Enter', nativeEvent: {} }, false)).toBe(false);
  expect(enterSubmits({ key: 'a', nativeEvent: {} }, true)).toBe(false);
});
