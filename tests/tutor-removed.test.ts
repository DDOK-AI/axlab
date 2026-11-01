import { afterAll, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { withTempDb } from './helpers/db';

// AI 튜터는 v1 범위 밖(2026-11-01 결정) — 기능 id·탭·화면·API 응답 어디에도 없다. 옛 과정에 저장된 기능 JSON 의 tutor 키는 읽을 때 버린다.
let current: { userId: string; name: string; kind: 'account' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
vi.mock('@/server/course-frame', () => ({ notifyCourseChanged: () => undefined }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const { courseFeatures } = await import('@/server/features');
const oneRoute = await import('@/app/api/courses/[id]/route');
const listRoute = await import('@/app/api/courses/route');
const { eq } = await import('drizzle-orm');
const { TABS, isTab } = await import('@/lib/tabs');
const { FEATURES } = await import('@/lib/course/data');
const { createCourseStore } = await import('@/lib/course/store');
const { CourseStoreProvider } = await import('@/lib/course/CourseStoreContext');
const Sidebar = (await import('@/components/course/shell/Sidebar')).default;
const Header = (await import('@/components/course/shell/Header')).default;
const SettingsView = (await import('@/components/course/settings/SettingsView')).default;
const FeaturesSection = (await import('@/components/course/settings/FeaturesSection')).default;

const now = new Date();
getDb().insert(schema.users).values({ id: 't1', name: '김강사', email: 't1@axlab.invalid', createdAt: now, updatedAt: now, accountKind: 'instructor', isAnonymous: false }).run();
current = { userId: 't1', name: 't1', kind: 'account' };

const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(`http://10.0.0.5:3000${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const rawFeatures = (id: string) => getDb().select({ f: schema.courses.features }).from(schema.courses).where(eq(schema.courses.id, id)).get()!.f;

function oldCourse() {
  const c = C.createCourse('t1', { name: '옛 과정', startDate: '2026-11-02', endDate: '2026-11-20' });
  // 튜터가 있던 때 저장된 기능 JSON
  const old = { slides: true, practice: true, quiz: false, files: true, chat: true, tutor: true };
  getDb().update(schema.courses).set({ features: old as never }).where(eq(schema.courses.id, c.id)).run();
  return c;
}

test('옛 기능 JSON 의 tutor:true 는 읽을 때 버린다 — 과정 응답·목록·서버 기능 판단 어디에도 없다', async () => {
  const c = oldCourse();
  const one = await oneRoute.GET(req(`/api/courses/${c.id}`), ctx(c.id));
  expect(one.status).toBe(200);
  const body = await one.text();
  expect(body).not.toMatch(/tutor/i);
  expect(JSON.parse(body).course.features).toEqual({ slides: true, practice: true, quiz: false, files: true, chat: true });
  const list = await (await listRoute.GET()).text();
  expect(list).not.toMatch(/tutor/i);
  expect(Object.keys(courseFeatures(c.id)!).sort()).toEqual(['chat', 'files', 'practice', 'quiz', 'slides']);
  expect(JSON.stringify(C.getCourseForViewer(c.id, 't1'))).not.toMatch(/tutor/i);
});

test('기능을 바꿔 저장하면 tutor 키가 DB 에서도 사라지고, tutor 를 켜려는 요청은 400', async () => {
  const c = oldCourse();
  const r = await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { features: { quiz: true } }), ctx(c.id));
  expect(r.status).toBe(200);
  expect(await r.text()).not.toMatch(/tutor/i);
  expect(rawFeatures(c.id)).toEqual({ slides: true, practice: true, quiz: true, files: true, chat: true });
  expect((await oneRoute.PATCH(req(`/api/courses/${c.id}`, 'PATCH', { features: { tutor: true } }), ctx(c.id))).status).toBe(400);
  const fresh = C.createCourse('t1', { name: '새 과정', startDate: '2026-11-02', endDate: '2026-11-20' });
  expect(rawFeatures(fresh.id)).not.toHaveProperty('tutor');
});

test('탭·기능 목록에 튜터가 없다 — /courses/<id>/tutor 는 없는 탭', () => {
  expect(TABS).not.toContain('tutor' as never);
  expect(isTab('tutor')).toBe(false);
  expect(FEATURES.map((f) => f.id)).toEqual(['slides', 'practice', 'quiz', 'files', 'chat']);
});

test('사이드바·머리·과정 설정(모든 그룹)·기능 설정 화면에 튜터 문구·진입점이 없다', () => {
  for (const viewerRole of ['staff', 'student'] as const) {
    const store = createCourseStore({
      viewerRole, initialTab: viewerRole === 'staff' ? 'settings' : 'learn', courseId: 'c1', canViewAudit: true,
      course: { name: '과정', start: '2026-11-02', end: '2026-11-20', features: { slides: true, practice: true, quiz: true, files: true, chat: true }, entry: { pin: '', enabled: true, account: true, pwSet: false } },
    });
    store.getInitialState = store.getState;
    const render = (el: ReactNode) => renderToString(createElement(CourseStoreProvider as (p: { store: typeof store; children?: ReactNode }) => ReactNode, { store }, el));
    const views = [createElement(Sidebar), createElement(Header)];
    if (viewerRole === 'staff') {
      views.push(createElement(FeaturesSection));
      for (const csTab of ['basic', 'content', 'keys', 'assist', 'audit'] as const) {
        store.getState().patch({ csTab });
        views.push(createElement(SettingsView));
      }
    }
    for (const v of views) {
      const html = render(v);
      expect(html).not.toMatch(/튜터|tutor/i);
    }
    const st = store.getState() as unknown as Record<string, unknown>;
    expect(Object.keys(st).filter((k) => /tutor|fab|^ai[A-Z]|^setAi$|^ai$|^log(Who|Q|Open)$/.test(k))).toEqual([]);
  }
});
