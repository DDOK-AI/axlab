import { expect, test } from 'vitest';
import { hasBatchim, josa } from '@/lib/josa';

test('josa: 마지막 한글 음절 받침으로 고르고, 한글이 아니면 둘 다', () => {
  expect(josa('딥러닝', '을/를')).toBe('을');
  expect(josa('퀴즈', '을/를')).toBe('를');
  expect(josa('3번 자리', '을/를')).toBe('를');
  expect(josa('1주차 퀴즈 ', '을/를')).toBe('를');
  expect(josa('강의', '이/가')).toBe('가');
  expect(josa('교안', '은/는')).toBe('은');
  expect(josa('week1.pdf', '을/를')).toBe('을(를)');
  expect(josa('자료7', '을/를')).toBe('을(를)');
  expect(josa('', '이/가')).toBe('이(가)');
  expect(hasBatchim('닭')).toBe(true);
  expect(hasBatchim('가')).toBe(false);
  expect(hasBatchim('ㄱ')).toBe(null);
  expect(hasBatchim('🙂')).toBe(null);
});
