import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import IdePane from '@/components/course/learn/IdePane';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi } from '@/lib/course/store';

// 실습 칸을 실제로 그린다(새로 마운트한 첫 렌더 = 탭 전환·교안 모드 뒤 다시 뜬 실습 칸).
// 한 번 쓴 티켓 주소(?t=)는 어떤 첫 렌더에서도 iframe src 로 나오면 안 된다(실습 출처가 403 화면을 띄운다).

beforeEach(() => {
  vi.stubGlobal('fetch', async () => Response.json({ url: 'http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=tk1' }));
});
afterEach(() => vi.unstubAllGlobals());

function make(): CourseStoreApi {
  return createCourseStore({
    viewerRole: 'student', initialTab: 'learn', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    labBackend: 'client', myLab: { labId: 'lab-aaaaaaaa', online: true, origin: 'http://10.0.0.5:3150' },
  });
}
// 서버 렌더에서 zustand useStore 는 getInitialState 를 읽는다 — 지금 상태로 그리게 바꾼다(브라우저 첫 렌더 = 지금 상태)
const render = (store: CourseStoreApi) => (store.getInitialState = store.getState, renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi }) => ReactNode, { store }, createElement(IdePane, { style: {} }))));
const frameSrc = (html: string) => /<iframe[^>]*\ssrc="([^"]*)"/.exec(html)?.[1]?.replaceAll('&amp;', '&') ?? null;

test('티켓을 받은 직후 첫 렌더는 티켓 주소, 실습 화면이 열린(티켓을 쓴) 뒤 다시 마운트한 첫 렌더는 티켓 없는 주소', async () => {
  const store = make();
  await store.getState().loadMyLab();
  expect(frameSrc(render(store))).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/?t=tk1');
  // iframe onLoad — 티켓을 썼다
  store.getState().labFrameLoaded();
  // 탭 전환 → 실습 칸이 사라졌다가 다시 뜸: 새 컴포넌트의 첫 렌더(효과가 돌기 전)
  const src = frameSrc(render(store));
  expect(src).not.toContain('t=');
  expect(src).toBe('http://10.0.0.5:3150/lab/lab-aaaaaaaa/');
});

test('실습 칸 이름은 과정 설정이 아니라 그 자리 client 가 쓰는 IDE(myLab.ide)', () => {
  const store = createCourseStore({
    viewerRole: 'student', initialTab: 'learn', courseId: 'c1',
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    labBackend: 'client', myLab: { labId: 'lab-aaaaaaaa', online: false, origin: null, ide: 'vscode' },
  });
  expect(render(store)).toContain('실습 환경 VS Code');
  store.getState().applyLabMine({ courseId: 'c1', labId: 'lab-aaaaaaaa', seated: true, online: false, origin: null, ide: 'jupyter' });
  expect(render(store)).toContain('실습 환경 Jupyter');
});
