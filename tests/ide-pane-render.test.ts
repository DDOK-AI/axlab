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

test('내 실습 칸을 연 기록: 앉아 있을 때만 버튼, 열면 GET /api/me/lab-opens?courseId 로 누가·언제를 보이고 다시 누르면 닫힌다', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(String(url));
    return Response.json({ items: [{ at: Date.UTC(2026, 10, 2, 1, 23, 45), by: '김강사', courseId: 'c1' }] });
  });
  const store = make();
  expect(render(store)).toContain('내 실습 칸을 연 기록');
  await store.getState().toggleLabOpens();
  expect(calls).toEqual(['/api/me/lab-opens?courseId=c1']);
  const html = render(store);
  expect(html).toContain('김강사');
  expect(html).toContain('2026.11.02 10:23:45');
  await store.getState().toggleLabOpens();
  expect(store.getState().labOpens.open).toBe(false);
  // 착석이 없으면 버튼도 없다
  store.getState().setMyLab(null);
  expect(render(store)).not.toContain('내 실습 칸을 연 기록');
});

test('감사 기록(과정 설정): 필터가 질의로 가고 더 보기는 커서를 붙인다, CSV 주소는 같은 필터', async () => {
  const calls: string[] = [];
  const item = (id: string, actor: string) => ({ id, at: 1, actorUserId: actor, actorLabel: actor + '님', actorKind: 'instructor', ip: null, courseId: 'c1', action: 'quiz.publish', targetType: 'quiz', targetId: null, summary: 's', meta: null });
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(String(url));
    return Response.json(String(url).includes('cursor=') ? { items: [item('b', 'u2')], next: null } : { items: [item('a', 'u1')], next: '1:a' });
  });
  const store = make();
  await store.getState().loadAudit();
  expect(store.getState().audit).toMatchObject({ next: '1:a', status: 'ready' });
  await store.getState().loadAudit(true);
  expect(store.getState().audit.items.map((i) => i.id)).toEqual(['a', 'b']);
  expect(store.getState().auditActors).toEqual({ u1: 'u1님', u2: 'u2님' });
  store.getState().setAuditFilter({ from: '2026-11-02', action: 'quiz.publish', actor: 'u1' });
  // KST 2026-11-02 0시 = 2026-11-01T15:00Z
  const from = String(Date.UTC(2026, 10, 1, 15));
  expect(calls).toEqual(['/api/courses/c1/audit', '/api/courses/c1/audit?cursor=1%3Aa', `/api/courses/c1/audit?from=${from}&action=quiz.publish&actorId=u1`]);
  expect(store.getState().auditCsvUrl()).toBe(`/api/courses/c1/audit.csv?from=${from}&action=quiz.publish&actorId=u1`);
});
