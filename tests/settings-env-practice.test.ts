import { afterEach, describe, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import ContentSection from '@/components/course/settings/ContentSection';
import SettingsView from '@/components/course/settings/SettingsView';
import { CourseStoreProvider } from '@/lib/course/CourseStoreContext';
import { createCourseStore, type CourseStoreApi, type CreateCourseStoreOpts } from '@/lib/course/store';

// 과정 설정 화면: 환경 변수 저장이 서버로(가려진 값은 keep 으로), 값 보기는 reveal 로 받아 채움(바뀐 것 없음 유지),
// 실습 패키지 묶음 표기는 실제 고정 버전, 직접 추가 저장.
const make = (o: Partial<CreateCourseStoreOpts> = {}): CourseStoreApi =>
  createCourseStore({
    viewerRole: 'staff', initialTab: 'settings', courseId: 'c1', canViewAudit: true, canEditCourse: true,
    course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    ...o,
  });
type Call = { method: string; url: string; body: unknown };
function mockFetch(reply: (c: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = reply(c);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('환경 변수', () => {
  test('저장된 이름은 값 없이 keep — 그대로 저장하면 { name, keep }, 새로 적은 값은 value', async () => {
    const s = make({ env: [{ name: 'A', hasValue: true }, { name: 'B', hasValue: true }] });
    const st = () => s.getState();
    expect(st().envRows.map((r) => [r.k, r.v, r.keep])).toEqual([['A', '', true], ['B', '', true]]);
    const calls = mockFetch(() => ({ body: { env: [{ name: 'A', hasValue: true }, { name: 'B', hasValue: true }, { name: 'C', hasValue: true }] } }));
    st().envSetRow(st().envRows[1].id, { v: 'new-b' });
    st().envAdd();
    const added = st().envRows[2].id;
    st().envSetRow(added, { k: 'C', v: 'c' });
    await st().envSave();
    expect(calls).toEqual([{ method: 'PUT', url: '/api/courses/c1/env', body: { env: [{ name: 'A', keep: true }, { name: 'B', value: 'new-b' }, { name: 'C', value: 'c' }] } }]);
    expect(st().toast).toBe('환경 변수를 저장했어요');
  });

  test('값 보기: keep 행이면 reveal 로 값을 받아 채우고, 바뀐 것 없음은 그대로', async () => {
    const s = make({ env: [{ name: 'A', hasValue: true }] });
    const st = () => s.getState();
    const saved0 = st().envSaved;
    const calls = mockFetch(() => ({ body: { env: [{ name: 'A', hasValue: true, value: 'alpha' }] } }));
    await st().envToggleShow(st().envRows[0].id);
    expect(calls.map((c) => c.method + ' ' + c.url)).toEqual(['GET /api/courses/c1/env?reveal=1']);
    expect(st().envRows[0]).toMatchObject({ k: 'A', v: 'alpha', keep: false });
    expect(st().envShow[st().envRows[0].id]).toBe(true);
    // 받은 값으로 저장 스냅샷도 바뀌어 "고친 것 없음"
    expect(st().envSaved).not.toBe(saved0);
    const { envSnapshot } = await import('@/lib/course/env');
    expect(envSnapshot(st().envRows)).toBe(st().envSaved);
    // 다시 누르면 숨기기만(요청 없음)
    await st().envToggleShow(st().envRows[0].id);
    expect(calls).toHaveLength(1);
  });

  test('keep 행의 이름을 바꾸면 값을 다시 넣어야 한다(lost)', () => {
    const s = make({ env: [{ name: 'A', hasValue: true }] });
    s.getState().envSetRow(s.getState().envRows[0].id, { k: 'A2' });
    expect(s.getState().envRows[0]).toMatchObject({ k: 'A2', keep: false, lost: true });
  });

  test('저장된 값이 있는 행에 값을 적었다 모두 지우면 keep 으로 돌아간다(빈 값으로 덮지 않음)', async () => {
    const s = make({ env: [{ name: 'A', hasValue: true }] });
    const id = s.getState().envRows[0].id;
    s.getState().envSetRow(id, { v: 'x' });
    expect(s.getState().envRows[0]).toMatchObject({ v: 'x', keep: false });
    s.getState().envSetRow(id, { v: '' });
    expect(s.getState().envRows[0]).toMatchObject({ v: '', keep: true });
    const { envSnapshot } = await import('@/lib/course/env');
    expect(envSnapshot(s.getState().envRows)).toBe(s.getState().envSaved);
    const calls = mockFetch(() => ({ body: { env: [{ name: 'A', hasValue: true }] } }));
    await s.getState().envSave();
    expect(calls[0].body).toEqual({ env: [{ name: 'A', keep: true }] });
    // 새 행(저장된 값 없음)은 빈 값 그대로
    s.getState().envAdd();
    const nid = s.getState().envRows[1].id;
    s.getState().envSetRow(nid, { k: 'B', v: 'y' });
    s.getState().envSetRow(nid, { v: '' });
    expect(s.getState().envRows[1]).toMatchObject({ k: 'B', v: '' });
    expect(s.getState().envRows[1].keep).toBeFalsy();
  });

  test('되돌리기는 keep 행을 keep 으로', () => {
    const s = make({ env: [{ name: 'A', hasValue: true }] });
    s.getState().envSetRow(s.getState().envRows[0].id, { v: 'x' });
    s.getState().envRevert();
    expect(s.getState().envRows[0]).toMatchObject({ k: 'A', v: '', keep: true });
  });

  test('서버 오류 문구', async () => {
    const s = make();
    mockFetch(() => ({ status: 400, body: { error: 'Reserved env name' } }));
    s.getState().envAdd();
    s.getState().envSetRow(s.getState().envRows[0].id, { k: 'X', v: '1' });
    await s.getState().envSave();
    expect(s.getState().toast).toBe('시스템이 쓰는 이름은 저장할 수 없어요');
  });
});

describe('보조강사', () => {
  const renderView = (store: CourseStoreApi) => (store.getInitialState = store.getState, renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi }) => ReactNode, { store }, createElement(SettingsView))));
  test('환경 변수 탭은 숨기고(강사만), 실습 설정은 읽기만 — 저장 버튼 없음', () => {
    const asst = make({ canEditCourse: false, canViewAudit: false, practice: { ide: 'vscode', preset: 'ml', extra: ['httpx'] } });
    asst.getState().patch({ csTab: 'env' });
    const envHtml = renderView(asst);
    expect(envHtml).not.toContain('환경 변수');
    asst.getState().patch({ csTab: 'content' });
    const html = renderView(asst);
    expect(html).toContain('scikit-learn 1.9.1');
    expect(html).toContain('httpx');
    expect(html).toContain('실습 환경은 과정 강사가 바꿀 수 있어요');
    expect(html).not.toMatch(/btn-primary[^>]*>저장</);
    expect(html).toMatch(/<select id="cs-ide"[^>]*disabled/);
    expect(html).toMatch(/<select id="cs-runtime"[^>]*disabled/);
    expect(html).toMatch(/<textarea[^>]*readonly/i);
    // 강사는 환경 변수 탭이 보인다
    const inst = make();
    inst.getState().patch({ csTab: 'env' });
    expect(renderView(inst)).toContain('환경 변수');
  });
});

describe('실습 패키지', () => {
  const render = (store: CourseStoreApi) => (store.getInitialState = store.getState, renderToString(createElement(CourseStoreProvider as (p: { store: CourseStoreApi }) => ReactNode, { store }, createElement(ContentSection))));

  test('묶음 표기는 실제 고정 버전, 가짜 표기·selenium 없음', () => {
    const html = render(make({ practice: { ide: 'jupyter', preset: 'data', extra: ['httpx'] } }));
    expect(html).toContain('ipykernel 7.4.0 · pandas 3.0.6 · numpy 2.4.6 · matplotlib 3.11.2 · seaborn 0.13.2');
    expect(html).toContain('httpx');
    expect(html).not.toContain('pandas 2.2');
    expect(html).not.toContain('selenium');
  });

  test('saveRuntime → PUT practice { preset, extra(빈 줄 뺌) }', async () => {
    const s = make({ practice: { ide: 'jupyter', preset: 'base', extra: [] } });
    const calls = mockFetch((c) => ({ body: { practice: { ide: 'jupyter', ...(c.body as object) } } }));
    s.getState().setRuntimeDraft({ preset: 'ml', extra: 'httpx==0.28.1\n\n  openai>=1.50 \n' });
    await s.getState().saveRuntime();
    expect(calls).toEqual([{ method: 'PUT', url: '/api/courses/c1/practice', body: { preset: 'ml', extra: ['httpx==0.28.1', 'openai>=1.50'] } }]);
    expect(s.getState().practice).toEqual({ preset: 'ml', extra: ['httpx==0.28.1', 'openai>=1.50'] });
    expect(s.getState().rtDraft).toEqual({ preset: null, extra: null });
  });

  test('틀린 줄은 보내지 않는다', async () => {
    const s = make();
    const calls = mockFetch(() => ({ body: {} }));
    s.getState().setRuntimeDraft({ extra: 'pandas\n-e .' });
    await s.getState().saveRuntime();
    expect(calls).toHaveLength(0);
    expect(s.getState().toast).toContain('"-e ." 줄은 쓸 수 없어요');
    s.getState().setRuntimeDraft({ extra: 'ipykernel<6' });
    await s.getState().saveRuntime();
    expect(calls).toHaveLength(0);
    expect(s.getState().toast).toBe('ipykernel 은 묶음의 고정 버전(7.4.0)을 써요. 직접 추가에서 빼 주세요');
  });

  test('IDE 는 과정 PATCH ide 로', async () => {
    const s = make();
    const calls = mockFetch(() => ({ body: { course: { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20', pin: null, pinEnabled: true, accountEnabled: true, hasEntryPassword: false, features: {}, ide: 'vscode' } } }));
    await s.getState().setRuntimeIde('vscode');
    expect(calls).toEqual([{ method: 'PATCH', url: '/api/courses/c1', body: { ide: 'vscode' } }]);
    expect(s.getState().ide()).toBe('vscode');
  });
});
