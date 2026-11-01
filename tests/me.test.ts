import { afterAll, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

// PATCH /api/me {name}: 강사·보조강사 본인 계정만 표시 이름을 바꾼다. 학습자 이름은 강사가 정한다(403), PIN 익명은 /update-user.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const chat = await import('@/server/chat');
const me = await import('@/server/me');
const route = await import('@/app/api/me/route');
const { eq } = await import('drizzle-orm');

function addUser(id: string, accountKind: 'instructor' | 'learner', isAnonymous = false) {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name: id, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind, isAnonymous }).run();
}
addUser('t1', 'instructor');
addUser('a1', 'learner');
addUser('s1', 'learner');
addUser('both', 'learner');
addUser('anon', 'learner', true);
const cid = C.createCourse('t1', { name: '과정', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
const cid2 = C.createCourse('t1', { name: '과정2', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
const member = (courseId: string, userId: string, role: 'assistant' | 'learner') => getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
member(cid, 'a1', 'assistant');
member(cid, 's1', 'learner');
member(cid, 'anon', 'learner');
member(cid, 'both', 'assistant');
member(cid2, 'both', 'learner');

const patch = (userId: string | null, body: unknown) => {
  current = userId ? { userId, name: userId, kind: 'account' } : null;
  return route.PATCH(new Request('http://10.0.0.5:3000/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
};
const nameOf = (id: string) => getDb().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, id)).get()?.name;

test('세션 없으면 401', async () => {
  expect((await patch(null, { name: 'x' })).status).toBe(401);
});

test('강사: 이름을 바꾸면(앞뒤 공백 제거) 소통 사람 목록에도 새 이름', async () => {
  const res = await patch('t1', { name: '  김민준 강사  ' });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ name: '김민준 강사' });
  expect(nameOf('t1')).toBe('김민준 강사');
  expect(chat.chatInit(cid, 's1').people.find((p) => p.id === 't1')?.name).toBe('김민준 강사');
  expect(me.canEditOwnName('t1')).toBe(true);
});

test('보조강사 본인 계정도 바꾼다', async () => {
  expect((await patch('a1', { name: '이조교' })).status).toBe(200);
  expect(nameOf('a1')).toBe('이조교');
  expect(me.canEditOwnName('a1')).toBe(true);
});

test('학습자·PIN 익명·어느 과정에서든 학습자인 보조강사는 403(이름은 강사가 정한다)', async () => {
  for (const u of ['s1', 'anon', 'both']) {
    expect((await patch(u, { name: '새이름' })).status).toBe(403);
    expect(nameOf(u)).toBe(u);
    expect(me.canEditOwnName(u)).toBe(false);
  }
});

test('이름 검사: 빈 값·41자·제어문자·문자열 아님 → 400', async () => {
  for (const name of ['', '   ', 'ㄱ'.repeat(41), 'a\u0007b', 42, null]) expect((await patch('t1', { name })).status).toBe(400);
  expect((await patch('t1', {})).status).toBe(400);
  expect((await patch('t1', { name: 'ㄱ'.repeat(40) })).status).toBe(200);
});
