import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import MyInfoModal from '@/components/me/MyInfoModal';

// 내 정보 모달: 이름 칸 규칙(강사·보조강사 본인 / PIN 익명 별명 / 수강생 읽기만)과 비밀번호 칸(PIN 익명에게는 없음)
const base = { name: '홍길동', close() {}, renamed() {}, toast() {} };
const html = (p: { canEditName: boolean; anonymous?: boolean; hasPassword: boolean }) => renderToStaticMarkup(createElement(MyInfoModal, { ...base, ...p }));

test('계정 강사: 이름 저장 + 비밀번호 바꾸기', () => {
  const h = html({ canEditName: true, hasPassword: true });
  expect(h).toContain('표시 이름');
  expect(h).toContain('저장');
  expect(h).toContain('현재 비밀번호');
});

test('수강생 계정: 이름은 읽기만, 비밀번호는 바꿀 수 있다', () => {
  const h = html({ canEditName: false, hasPassword: true });
  expect(h).toContain('readOnly');
  expect(h).toContain('이름은 담당 강사가 정해요');
  expect(h).toContain('현재 비밀번호');
});

test('PIN 익명: 별명을 바꿀 수 있고 비밀번호 칸은 없다', () => {
  const h = html({ canEditName: true, anonymous: true, hasPassword: false });
  expect(h).toContain('별명');
  expect(h).not.toContain('담당 강사가 정해요');
  expect(h).not.toContain('현재 비밀번호');
  expect(h).toContain('비밀번호가 없어요');
});
