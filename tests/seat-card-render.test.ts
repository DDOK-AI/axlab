import { expect, test } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import SeatCard from '@/components/course/seats/SeatCard';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';
import type { SeatDto, SeatStats } from '@/lib/seats';

// 자리 카드(강사 자리 대시보드 SeatsView 의 한 칸)를 실제로 그린다 — 실습 패키지 상태·자료 결과 줄.
function make(): CourseStoreApi {
  return createCourseStore({
    viewerRole: 'staff', initialTab: 'seats', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    labBackend: 'client',
  });
}
const seat = (stats: SeatStats | null): SeatDto => ({ labId: 'lab-1', name: '1번', hostname: 'PC-1', os: 'macOS', ide: 'jupyter', userId: 'u1', userName: '학생1', online: true, origin: null, stats, lastSignalAt: null });
const render = (s: SeatDto) => {
  const store = make();
  store.getInitialState = store.getState;
  return renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi }) => ReactNode, { store }, createElement(SeatCard, { seat: s, now: 0 })));
};

test('실패한 설치는 client 가 보낸 한 줄을 오류 색으로, 자료 결과는 버전·건너뜀', () => {
  const html = render(seat({ cpu: 3, practice: { state: 'failed', error: '패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요' }, materials: { version: 4, skipped: 2, failed: 0 } }));
  expect(html).toContain('<span style="color:#A12D17">패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요</span>');
  expect(html).toContain('실습 자료 v4 · 건너뜀 2');
});

test('설치 중·준비됨은 보통 글자, 보고가 없으면 줄이 없다', () => {
  expect(render(seat({ practice: { state: 'installing' } }))).toContain('<span>실습 패키지 설치 중</span>');
  expect(render(seat({ practice: { state: 'ready' } }))).toContain('<span>실습 패키지 준비됨</span>');
  const none = render(seat({ cpu: 1 }));
  expect(none).not.toContain('실습 패키지');
  expect(none).not.toContain('실습 자료');
});

test('준비됐지만 IDE 에 잇지 못하면 경고 한 줄(오류 색)', () => {
  const html = render(seat({ practice: { state: 'ready', warning: 'VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요' } }));
  expect(html).toContain('<span style="color:#A12D17">VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요</span>');
  expect(html).not.toContain('실습 패키지 준비됨');
});
