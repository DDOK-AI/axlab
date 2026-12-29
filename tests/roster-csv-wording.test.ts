import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import StudentsSection from '@/components/course/settings/StudentsSection';
import ExcelModal from '@/components/course/settings/ExcelModal';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';

// 명단 가져오기는 CSV 만 받는다 — 화면 이름도 'CSV'(예전 '엑셀'은 .xlsx 를 올리게 했다 — QA 2026-11-02)
beforeEach(() => vi.stubGlobal('fetch', async () => Response.json({})));
afterEach(() => vi.unstubAllGlobals());

const Provider = CourseStoreProvider as (p: { store: CourseStoreApi; children?: ReactNode }) => ReactNode;
function render(el: ReactNode): string {
  const store = createCourseStore({
    viewerRole: 'staff', initialTab: 'settings', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    members: { students: [], assists: [] },
  });
  store.getInitialState = store.getState;
  return renderToString(createElement(Provider, { store }, el));
}

test('명단 등록 단추·창은 CSV 라고 쓰고 .csv 만 받는다', () => {
  const sec = render(createElement(StudentsSection));
  expect(sec).toContain('CSV 등록');
  const modal = render(createElement(ExcelModal));
  expect(modal).toContain('CSV로 교육생 등록');
  expect(modal).toContain('accept=".csv,text/csv"');
  expect(sec + modal).not.toContain('엑셀');
});
