import { expect, test } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import SeatCard from '@/components/course/seats/SeatCard';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';
import { classroomRows, classroomSummary, type SeatDto, type SeatStats } from '@/lib/seats';

// 자리 카드(강사 강의실 화면 SeatsView 의 한 칸)를 실제로 그린다 — 실습 패키지 상태·자료 결과 줄.
function make(): CourseStoreApi {
  return createCourseStore({
    viewerRole: 'staff', initialTab: 'seats', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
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

test('강의실 배치: 자리 이름을 숫자 크기 순서로 고정하고 둘씩 붙인다 — 연결이 끊겨도 위치 그대로', () => {
  const s = (name: string, online = true): SeatDto => ({ ...seat(null), labId: 'lab-' + name, name, online });
  const names = (x: SeatDto[]) => classroomRows(x).map((p) => p.map((y) => y.name));
  const want = [['PC-1', 'PC-2'], ['PC-10']];
  expect(names([s('PC-10'), s('PC-2'), s('PC-1')])).toEqual(want);
  expect(names([s('PC-1'), s('PC-2', false), s('PC-10')])).toEqual(want);
  expect(classroomRows([])).toEqual([]);
});

test('강의실 머리 한 줄: 접속은 늘, 끊김·패키지 문제는 있을 때만', () => {
  const ok = seat({ practice: { state: 'ready' } });
  expect(classroomSummary([])).toBe('0명 접속');
  expect(classroomSummary([ok])).toBe('1명 접속');
  expect(classroomSummary([ok, { ...ok, online: false }, seat({ practice: { state: 'failed' } })])).toBe('2명 접속 · 1명 끊김 · 패키지 문제 1명');
});

test('끊긴 책상은 보기·새 탭 버튼이 꺼지고 자리 폐기는 남는다', () => {
  const html = render({ ...seat(null), online: false });
  expect(html).toContain('연결 끊김');
  expect(html.match(/disabled=""/g)).toHaveLength(2);
  expect(html).toContain('자리 폐기');
});
