import { expect, test } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import SettingsView from '@/components/course/settings/SettingsView';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';

// 과정 설정 "감사 기록" 탭은 그 과정 강사에게만(보조강사는 서버가 403 — 탭을 숨긴다)
const make = (canViewAudit: boolean): CourseStoreApi =>
  createCourseStore({
    viewerRole: 'staff', initialTab: 'settings', courseId: 'c1', canViewAudit,
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
  });
const render = (store: CourseStoreApi) => (store.getInitialState = store.getState, renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi }) => ReactNode, { store }, createElement(SettingsView))));

test('강사는 감사 기록 탭이 보이고, 보조강사(canViewAudit false)는 안 보인다 — 탭을 audit 으로 맞춰도 감사 화면을 그리지 않는다', () => {
  expect(render(make(true))).toContain('감사 기록');
  const asst = make(false);
  expect(render(asst)).not.toContain('감사 기록');
  asst.getState().patch({ csTab: 'audit' });
  expect(render(asst)).not.toContain('감사 기록');
});
