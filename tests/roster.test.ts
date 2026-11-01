import { afterAll, expect, test, vi } from 'vitest';
import { countQueries, withTempDb } from './helpers/db';

// API 라우트는 getViewerOrNull() 로 로그인한 사람을 읽는다 — 테스트는 아래 값을 그 사람으로 쓴다.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));
// 거부 경로에서 Better Auth 가 남기는 경고(로그인 실패 등)는 기대된 것 — 출력만 막는다
vi.spyOn(console, 'warn').mockImplementation(() => {});

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const { getAuth, createLearnerAccount } = await import('@/server/auth');
const C = await import('@/server/courses');
const R = await import('@/server/roster');
const membersRoute = await import('@/app/api/courses/[id]/members/route');
const memberRoute = await import('@/app/api/courses/[id]/members/[userId]/route');
const importRoute = await import('@/app/api/courses/[id]/members/import/route');
const { and, eq } = await import('drizzle-orm');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner', email = `${id}@axlab.invalid`) {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email, createdAt: now, updatedAt: now, accountKind }).run();
}
addUser('t1', '김강사', 'instructor', 'kim@example.com');
addUser('t2', '박강사', 'instructor', 'park@example.com');

const as = (userId: string | null) => {
  current = userId ? { userId, name: userId, kind: 'account' } : null;
};
const req = (path: string, method = 'GET', body?: unknown) =>
  new Request(`http://10.0.0.5:3000${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ctx2 = (id: string, userId: string) => ({ params: Promise.resolve({ id, userId }) });
const newCourse = (owner = 't1') => C.createCourse(owner, { name: '딥러닝 입문', startDate: '2026-11-02', endDate: '2026-11-20' }).id;

async function canLogin(id: string, password: string): Promise<boolean> {
  const api = getAuth().api;
  try {
    if (id.includes('@')) await api.signInEmail({ body: { email: id, password } });
    else await api.signInUsername({ body: { username: id, password } });
    return true;
  } catch {
    return false;
  }
}

function membership(courseId: string, userId: string) {
  return getDb()
    .select()
    .from(schema.courseMembers)
    .where(and(eq(schema.courseMembers.courseId, courseId), eq(schema.courseMembers.userId, userId)))
    .get();
}

test('수강생 추가(이메일 없음 → 이름이 아이디) 후 그 아이디·비밀번호로 로그인된다', async () => {
  const cid = newCourse();
  as('t1');
  const res = await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { name: '홍길동', email: '', password: 'abc123' }), ctx(cid));
  expect(res.status).toBe(201);
  const body = await res.json();
  expect(body.student).toMatchObject({ name: '홍길동', email: '', method: 'account', pw: 'abc123', status: '로그인 전' });
  expect(body.existing).toBe(false);
  expect(await canLogin('홍길동', 'abc123')).toBe(true);
  expect(membership(cid, body.student.id)?.role).toBe('learner');
  // 소유 과정이 기록된다
  expect(getDb().select().from(schema.users).where(eq(schema.users.id, body.student.id)).get()?.createdByCourseId).toBe(cid);
});

test('수강생 추가(이메일 있음 → 이메일이 아이디) 후 이메일로 로그인된다', async () => {
  const cid = newCourse();
  const s = await R.addLearner(cid, { name: '이도윤', email: 'Doyoon@Example.com', password: 'secret9' }, 't1');
  expect(s.student.email).toBe('doyoon@example.com');
  expect(await canLogin('doyoon@example.com', 'secret9')).toBe(true);
});

test('5자 비밀번호는 400 (함수·API), 계정도 만들지 않는다', async () => {
  const cid = newCourse();
  await expect(R.addLearner(cid, { name: '짧은비번', password: 'abc12' }, 't1')).rejects.toMatchObject({ status: 400 });
  as('t1');
  const res = await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { name: '짧은비번', password: 'abc12' }), ctx(cid));
  expect(res.status).toBe(400);
  expect(getDb().select().from(schema.users).where(eq(schema.users.username, '짧은비번')).get()).toBeUndefined();
});

test('이미 있는 계정을 다른 과정에 추가하면 소속만 붙고 비밀번호는 그대로', async () => {
  const c1 = newCourse();
  const c2 = newCourse();
  const a = await R.addLearner(c1, { name: '정우진', password: 'first1' }, 't1');
  const b = await R.addLearner(c2, { name: '정우진', password: 'second2' }, 't1');
  expect(b.existing).toBe(true);
  expect(b.student.id).toBe(a.student.id);
  expect(b.student.pw).toBeUndefined();
  expect(membership(c2, a.student.id!)?.role).toBe('learner');
  expect(await canLogin('정우진', 'first1')).toBe(true);
  expect(await canLogin('정우진', 'second2')).toBe(false);
  // 같은 과정에 다시 추가하면 409
  await expect(R.addLearner(c1, { name: '정우진', password: 'first1' }, 't1')).rejects.toMatchObject({ status: 409 });
});

test('비밀번호 초기화: 옛 비밀번호 실패, 새 비밀번호 성공, 5자는 400', async () => {
  const cid = newCourse();
  as('t1');
  const { student } = await R.addLearner(cid, { name: '한지민', email: 'jimin@example.com', password: 'oldpw1' }, 't1');
  expect(await canLogin('jimin@example.com', 'oldpw1')).toBe(true);
  const short = await memberRoute.PATCH(req(`/api/courses/${cid}/members/${student.id}`, 'PATCH', { password: 'new12' }), ctx2(cid, student.id!));
  expect(short.status).toBe(400);
  const res = await memberRoute.PATCH(req(`/api/courses/${cid}/members/${student.id}`, 'PATCH', { password: 'newpw2' }), ctx2(cid, student.id!));
  expect(res.status).toBe(200);
  expect((await res.json()).student).toMatchObject({ pw: 'newpw2', status: '로그인 전' });
  expect(await canLogin('jimin@example.com', 'oldpw1')).toBe(false);
  expect(await canLogin('jimin@example.com', 'newpw2')).toBe(true);
});

test('강사·보조강사 계정은 수강생으로 붙일 수 없고(409) 명단에서 초기화할 수도 없다(403)', async () => {
  const cid = newCourse();
  // 다른 강사(t2) 계정을 수강생으로 넣을 수 없다
  await expect(R.addLearner(cid, { name: '박강사', email: 'park@example.com', password: 'whatever1' }, 't1')).rejects.toMatchObject({ status: 409, message: R.ID_TAKEN });
  // 내가 만든 보조강사 계정도 수강생으로 붙일 수 없다
  const c2 = newCourse();
  const a = await R.addAssistant(c2, { name: '보조', email: 'helper@example.com', perms: ['students'], password: 'helper1' }, 't1');
  await expect(R.addLearner(cid, { name: '보조', email: 'helper@example.com', password: 'x123456' }, 't1')).rejects.toMatchObject({ status: 409 });
  // (어떤 경로로든 수강생 소속이 생겨도) 강사·보조강사 계정은 초기화 403
  getDb().insert(schema.courseMembers).values([{ courseId: cid, userId: 't2', role: 'learner' }, { courseId: cid, userId: a.assist.id!, role: 'learner' }]).run();
  await expect(R.resetLearnerPassword(cid, 't2', 'hijack1', 't1')).rejects.toMatchObject({ status: 403 });
  await expect(R.resetLearnerPassword(cid, a.assist.id!, 'hijack1', 't1')).rejects.toMatchObject({ status: 403 });
});

test('다른 강사(B)가 만든 수강생: A 는 붙일 수 없고(409·CSV 거부) A 쪽 사람은 초기화할 수 없다(403)', async () => {
  const cB = newCourse('t2');
  const b = await R.addLearner(cB, { name: '비학생', email: 'bstudent@example.com', password: 'bpass1' }, 't2');
  const cA = newCourse('t1');
  as('t1');
  const res = await membersRoute.POST(req(`/api/courses/${cA}/members`, 'POST', { name: '비학생', email: 'bstudent@example.com', password: 'apass1' }), ctx(cA));
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe('이미 다른 과정에서 쓰는 아이디예요');
  expect(membership(cA, b.student.id!)).toBeUndefined();
  const imp = await (await importRoute.POST(req(`/api/courses/${cA}/members/import`, 'POST', { csv: '이름,이메일\n비학생,bstudent@example.com\n에이,a1@example.com', password: 'apass1' }), ctx(cA))).json();
  expect(imp.rows.map((r: { reason?: string }) => r.reason)).toEqual(['taken', undefined]);
  expect(imp.added).toHaveLength(1);

  // 그 수강생이 A 과정에 들어와 있어도(예: 예전 데이터) A 의 강사·교육생 관리 보조강사는 초기화할 수 없다
  getDb().insert(schema.courseMembers).values({ courseId: cA, userId: b.student.id!, role: 'learner' }).run();
  await expect(R.resetLearnerPassword(cA, b.student.id!, 'hijack1', 't1')).rejects.toMatchObject({ status: 403 });
  const ta = await R.addAssistant(cA, { name: '에이조교', email: 'ata@example.com', perms: ['students'], password: 'atapass1' }, 't1');
  as(ta.assist.id!);
  expect((await memberRoute.PATCH(req(`/api/courses/${cA}/members/${b.student.id}`, 'PATCH', { password: 'hijack1' }), ctx2(cA, b.student.id!))).status).toBe(403);
  expect(await canLogin('bstudent@example.com', 'bpass1')).toBe(true);
  // B 는 자기 과정에서 초기화할 수 있다
  await R.resetLearnerPassword(cB, b.student.id!, 'bpass2', 't2');
  expect(await canLogin('bstudent@example.com', 'bpass2')).toBe(true);
});

test('A 가 만든 수강생은 A 의 두 번째 과정에 붙일 수 있고, 거기서 초기화도 된다', async () => {
  const c1 = newCourse('t1');
  const c2 = newCourse('t1');
  const a = await R.addLearner(c1, { name: '에이소유', password: 'own111' }, 't1');
  const b = await R.addLearner(c2, { name: '에이소유', password: 'ignored1' }, 't1');
  expect(b).toMatchObject({ existing: true });
  const s = await R.resetLearnerPassword(c2, a.student.id!, 'own222', 't1');
  expect(s.pw).toBe('own222');
  expect(await canLogin('에이소유', 'own222')).toBe(true);
  // 두 번째 과정의 교육생 관리 보조강사라도 소유 과정(c1) 사람이 아니면 초기화할 수 없다
  const ta = await R.addAssistant(c2, { name: '둘째조교', email: 'ta-c2@example.com', perms: ['students'], password: 'tac2pw' }, 't1');
  await expect(R.resetLearnerPassword(c2, a.student.id!, 'own333', ta.assist.id!)).rejects.toMatchObject({ status: 403 });
});

test('보조강사로 붙이기: 다른 강사의 수강생은 409(그 강사는 계속 초기화 가능), 강사 계정·내 수강생은 붙고 비밀번호는 그대로', async () => {
  // B 의 수강생 X 를 A 가 보조강사로 넣으려 하면 409 — X 가 staff 가 되어 B 의 초기화를 막는 일이 없다
  const cB = newCourse('t2');
  const x = await R.addLearner(cB, { name: '기존사람', email: 'existing@example.com', password: 'orig11' }, 't2');
  const cA = newCourse('t1');
  as('t1');
  const res = await membersRoute.POST(
    req(`/api/courses/${cA}/members`, 'POST', { role: 'assistant', name: '기존사람', email: 'existing@example.com', perms: ['quiz'], password: 'hijack1' }),
    ctx(cA),
  );
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe('이미 다른 과정에서 쓰는 아이디예요');
  expect(membership(cA, x.student.id!)).toBeUndefined();
  expect(await canLogin('existing@example.com', 'orig11')).toBe(true);
  expect(await canLogin('existing@example.com', 'hijack1')).toBe(false);
  await R.resetLearnerPassword(cB, x.student.id!, 'orig22', 't2');
  expect(await canLogin('existing@example.com', 'orig22')).toBe(true);

  // 강사 계정(자기 계정)은 보조강사로 붙는다 — 비밀번호 칸 값은 쓰지 않는다
  const inst = await createLearnerAccount({ email: 'inst3@example.com', name: '삼강사', password: 'instpw1' });
  getDb().update(schema.users).set({ accountKind: 'instructor' }).where(eq(schema.users.id, inst.id)).run();
  const r2 = await R.addAssistant(cA, { name: '삼강사', email: 'inst3@example.com', perms: ['quiz'], password: 'hijack2' }, 't1');
  expect(r2.existing).toBe(true);
  expect(await canLogin('inst3@example.com', 'instpw1')).toBe(true);
  expect(await canLogin('inst3@example.com', 'hijack2')).toBe(false);

  // A 가 만든 수강생은 A 의 다른 과정 보조강사로 붙일 수 있다(비밀번호 그대로)
  const mine = await R.addLearner(cA, { name: '내학생', email: 'mine@example.com', password: 'minepw1' }, 't1');
  const cA2 = newCourse('t1');
  const r3 = await R.addAssistant(cA2, { name: '내학생', email: 'mine@example.com', perms: ['quiz'], password: 'hijack3' }, 't1');
  expect(r3).toMatchObject({ existing: true, assist: { id: mine.student.id } });
  expect(await canLogin('mine@example.com', 'minepw1')).toBe(true);
});

test("이메일 없이 '@' 가 든 이름은 아이디로 쓸 수 없다(400, CSV 'name')", async () => {
  const cid = newCourse();
  as('t1');
  const res = await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { name: 'a@b.co', email: '', password: 'abc123' }), ctx(cid));
  expect(res.status).toBe(400);
  expect((await res.json()).error).toBe(R.NAME_HAS_AT);
  // 열이 바뀐 CSV
  const rows = R.checkImportRows(cid, R.parseRosterCsv('이름,이메일\nswap@example.com,\n정상,ok@example.com'), 't1');
  expect(rows.map((r) => r.reason)).toEqual(['name', undefined]);
  expect(getDb().select().from(schema.users).where(eq(schema.users.username, 'a@b.co')).get()).toBeUndefined();
});

test('CSV 3행(한 행 이메일 형식 오류) → 2명 등록, 1행 거부 사유', async () => {
  const cid = newCourse();
  as('t1');
  const csv = '﻿이름,이메일\r\n최하은,haeun@example.com\r\n"김, 철수",not-an-email\r\n오민수,\r\n';
  const dry = await importRoute.POST(req(`/api/courses/${cid}/members/import`, 'POST', { csv, dryRun: true }), ctx(cid));
  expect(dry.status).toBe(200);
  const preview = await dry.json();
  expect(preview.rows.map((r: { ok: boolean }) => r.ok)).toEqual([true, false, true]);
  expect(preview.added).toEqual([]);
  expect(R.listMembers(cid).students).toHaveLength(0);

  const res = await importRoute.POST(req(`/api/courses/${cid}/members/import`, 'POST', { csv, password: 'same12' }), ctx(cid));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.added).toHaveLength(2);
  expect(body.rows[1]).toMatchObject({ row: 3, name: '김, 철수', email: 'not-an-email', ok: false, reason: 'email' });
  expect(R.listMembers(cid).students.map((s) => s.name).sort()).toEqual(['오민수', '최하은']);
  expect(await canLogin('haeun@example.com', 'same12')).toBe(true);
  expect(await canLogin('오민수', 'same12')).toBe(true);
  // 같은 파일을 다시 올리면 이미 등록됨
  const again = R.parseRosterCsv(csv);
  expect(R.checkImportRows(cid, again, 't1').map((r) => r.reason)).toEqual(['member', 'email', 'member']);
});

test('CSV: 헤더가 이름,이메일 이 아니면 400, 비밀번호 5자면 400, 파일 안 중복은 거부', async () => {
  const cid = newCourse();
  as('t1');
  expect((await importRoute.POST(req(`/api/courses/${cid}/members/import`, 'POST', { csv: 'name,email\na,b@c.d', password: 'same12' }), ctx(cid))).status).toBe(400);
  expect((await importRoute.POST(req(`/api/courses/${cid}/members/import`, 'POST', { csv: '이름,이메일\n가나,ga@example.com', password: 'abc12' }), ctx(cid))).status).toBe(400);
  const rows = R.checkImportRows(cid, R.parseRosterCsv('이름,이메일\n가,dup@example.com\n나,DUP@example.com\n,\n'), 't1');
  expect(rows.map((r) => r.reason)).toEqual([undefined, 'dup', 'empty']);
});

test('students 권한 없는 보조강사는 403, 있는 보조강사는 수강생을 다룰 수 있지만 보조강사는 못 넣는다', async () => {
  const cid = newCourse();
  const noPerm = await R.addAssistant(cid, { name: '권한없음', email: 'noperm@example.com', perms: ['quiz'], password: 'noperm1' }, 't1');
  const withPerm = await R.addAssistant(cid, { name: '권한있음', email: 'withperm@example.com', perms: ['students', 'quiz'], password: 'withperm1' }, 't1');
  as(noPerm.assist.id!);
  expect((await membersRoute.GET(req(`/api/courses/${cid}/members`), ctx(cid))).status).toBe(403);
  expect((await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { name: '누구', password: 'abc123' }), ctx(cid))).status).toBe(403);
  expect((await importRoute.POST(req(`/api/courses/${cid}/members/import`, 'POST', { csv: '이름,이메일\n가나,', password: 'abc123' }), ctx(cid))).status).toBe(403);

  as(withPerm.assist.id!);
  const ok = await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { name: '누구', password: 'abc123' }), ctx(cid));
  expect(ok.status).toBe(201);
  const sid = (await ok.json()).student.id;
  expect((await memberRoute.PATCH(req(`/api/courses/${cid}/members/${sid}`, 'PATCH', { password: 'abc456' }), ctx2(cid, sid))).status).toBe(200);
  // 보조강사 추가·내보내기는 강사만
  expect((await membersRoute.POST(req(`/api/courses/${cid}/members`, 'POST', { role: 'assistant', name: 'x', email: 'x@example.com', perms: ['students'], password: 'abc123' }), ctx(cid))).status).toBe(403);
  expect((await memberRoute.DELETE(req(`/api/courses/${cid}/members/${noPerm.assist.id}`, 'DELETE'), ctx2(cid, noPerm.assist.id!))).status).toBe(403);
  // 강사는 내보낼 수 없다
  expect((await memberRoute.DELETE(req(`/api/courses/${cid}/members/t1`, 'DELETE'), ctx2(cid, 't1'))).status).toBe(403);
  // 수강생 내보내기는 된다
  expect((await memberRoute.DELETE(req(`/api/courses/${cid}/members/${sid}`, 'DELETE'), ctx2(cid, sid))).status).toBe(200);
  expect(membership(cid, sid)).toBeUndefined();

  // 수강생·소속 아닌 강사·로그인 안 함
  as(sid);
  expect((await membersRoute.GET(req(`/api/courses/${cid}/members`), ctx(cid))).status).toBe(403);
  as('t2');
  expect((await membersRoute.GET(req(`/api/courses/${cid}/members`), ctx(cid))).status).toBe(403);
  as(null);
  expect((await membersRoute.GET(req(`/api/courses/${cid}/members`), ctx(cid))).status).toBe(401);
});

test('보조강사 추가: 새 계정은 이메일·강사가 정한 비밀번호로 로그인, 있는 계정은 비밀번호 그대로 소속만', async () => {
  const cid = newCourse();
  as('t1');
  const res = await membersRoute.POST(
    req(`/api/courses/${cid}/members`, 'POST', { role: 'assistant', name: '조교', email: 'ta@example.com', perms: ['quiz', 'students'], password: 'tapass1' }),
    ctx(cid),
  );
  expect(res.status).toBe(201);
  const body = await res.json();
  expect(body.assist).toMatchObject({ name: '조교', email: 'ta@example.com', perms: ['quiz', 'students'] });
  expect(await canLogin('ta@example.com', 'tapass1')).toBe(true);
  const m = membership(cid, body.assist.id);
  expect(m).toMatchObject({ role: 'assistant', perms: ['quiz', 'students'] });

  // 다른 강사(t2)를 보조강사로: 비밀번호 칸을 비워도 되고, 비밀번호는 바뀌지 않는다
  const t2 = await R.addAssistant(cid, { name: '박강사', email: 'park@example.com', perms: ['notice'] }, 't1');
  expect(t2.existing).toBe(true);
  expect(t2.assist.id).toBe('t2');
  // 새 계정인데 비밀번호가 없거나 짧으면 400, 모르는 권한은 400, 이미 소속이면 409
  await expect(R.addAssistant(cid, { name: '새사람', email: 'new@example.com', perms: [] }, 't1')).rejects.toMatchObject({ status: 400 });
  await expect(R.addAssistant(cid, { name: '새사람', email: 'new@example.com', perms: [], password: 'abc12' }, 't1')).rejects.toMatchObject({ status: 400 });
  await expect(R.addAssistant(cid, { name: '새사람', email: 'new@example.com', perms: ['admin' as never], password: 'abc123' }, 't1')).rejects.toMatchObject({ status: 400 });
  await expect(R.addAssistant(cid, { name: '조교', email: 'ta@example.com', perms: [], password: 'abc123' }, 't1')).rejects.toMatchObject({ status: 409 });

  // 내보내기(강사)
  expect((await memberRoute.DELETE(req(`/api/courses/${cid}/members/t2`, 'DELETE'), ctx2(cid, 't2'))).status).toBe(200);
  expect(R.listMembers(cid).assists.map((a) => a.email)).toEqual(['ta@example.com']);
});

test('목록 응답 JSON 에는 password·pw 키가 없고, PIN 입장 수강생은 method pin', async () => {
  const cid = newCourse();
  await R.addLearner(cid, { name: '목록확인', email: 'list@example.com', password: 'listpw1' }, 't1');
  await R.addAssistant(cid, { name: '조교2', email: 'ta2@example.com', perms: ['students'], password: 'tapass2' }, 't1');
  const now = new Date();
  getDb().insert(schema.users).values({ id: 'anonX', name: '용감한 수달', email: 'anonX@axlab.invalid', createdAt: now, updatedAt: now, isAnonymous: true }).run();
  getDb().insert(schema.courseMembers).values({ courseId: cid, userId: 'anonX', role: 'learner' }).run();
  as('t1');
  const res = await membersRoute.GET(req(`/api/courses/${cid}/members`), ctx(cid));
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toMatch(/"password"/);
  expect(text).not.toMatch(/"pw"/);
  const body = JSON.parse(text);
  expect(body.students).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: '목록확인', email: 'list@example.com', method: 'account', status: '로그인 전', last: '–' }),
      expect.objectContaining({ name: '용감한 수달', email: '', method: 'pin' }),
    ]),
  );
  // 강사가 만든 이름 계정·PIN 익명 사용자의 자리표시 이메일은 내보내지 않는다
  expect(text).not.toMatch(/axlab\.invalid/);
  expect(body.assists).toEqual([expect.objectContaining({ name: '조교2', email: 'ta2@example.com', perms: ['students'] })]);
  // 로그인하면 활성
  await getAuth().api.signInEmail({ body: { email: 'list@example.com', password: 'listpw1' } });
  expect(R.listMembers(cid).students.find((s) => s.name === '목록확인')?.status).toBe('활성');
});

test('rosterForViewer: 강사·students 권한 보조강사만 명단을 받는다', async () => {
  const cid = newCourse();
  const a = await R.addAssistant(cid, { name: '조교3', email: 'ta3@example.com', perms: ['quiz'], password: 'tapass3' }, 't1');
  expect(R.rosterForViewer(cid, 't1')).not.toBeNull();
  expect(R.rosterForViewer(cid, a.assist.id!)).toBeNull();
  expect(R.rosterForViewer(cid, 't2')).toBeNull();
});

// ── 특성 고정: CSV 행마다의 판정(사전 일괄 조회로 바꿔도 같아야 한다) ─────────────────────

test('CSV 행 판정: 형식·빈 행·파일 안 중복·이미 소속·남의 계정·붙일 수 있는 계정·외부 로그인 계정', async () => {
  const c1 = newCourse('t1');
  const c2 = newCourse('t1');
  const cB = newCourse('t2');
  const mine = await R.addLearner(c2, { name: '내학생', email: 'cmine@example.com', password: 'pass12' }, 't1');
  const mineByName = await R.addLearner(c2, { name: '이름학생c', password: 'pass12' }, 't1');
  const theirs = await R.addLearner(cB, { name: '남학생', email: 'ctheirs@example.com', password: 'pass12' }, 't2');
  const already = await R.addLearner(c1, { name: '이미', email: 'calready@example.com', password: 'pass12' }, 't1');
  const staffy = await R.addLearner(c2, { name: '조교된학생', email: 'cstaffy@example.com', password: 'pass12' }, 't1');
  getDb().insert(schema.courseMembers).values({ courseId: cB, userId: staffy.student.id!, role: 'assistant', perms: [] }).run();
  const now = new Date();
  // 외부 로그인 전용 계정: 확인된 이메일이면 붙일 수 있고, 확인 안 됐으면 남의 계정
  getDb().insert(schema.users).values({ id: 'cext-ok', name: '외부', email: 'cext@example.com', emailVerified: true, createdAt: now, updatedAt: now, accountKind: 'learner' }).run();
  getDb().insert(schema.users).values({ id: 'cext-no', name: '외부2', email: 'cext2@example.com', emailVerified: false, createdAt: now, updatedAt: now, accountKind: 'learner' }).run();
  // PIN 익명 계정은 같은 아이디여도 "없는 계정"으로 본다
  getDb().insert(schema.users).values({ id: 'canon-x', name: '익명', email: 'canonx@example.com', isAnonymous: true, createdAt: now, updatedAt: now, accountKind: 'learner' }).run();

  const csv = [
    '이름,이메일',
    '새사람,cnew@example.com',
    ',bad-email',
    ',',
    '내학생,CMINE@example.com',
    '이름학생c,',
    '남학생,ctheirs@example.com',
    '이미,calready@example.com',
    '조교된학생,cstaffy@example.com',
    '박강사,park@example.com',
    '외부,cext@example.com',
    '외부2,cext2@example.com',
    '익명,canonx@example.com',
    '중복,cnew@example.com',
    '이름학생c,',
    'a@b,',
    '새이름,',
  ].join('\n');
  const measured = await countQueries(() => R.checkImportRows(c1, R.parseRosterCsv(csv), 't1'));
  const rows = measured.result;
  expect(rows.map((r) => [r.row, r.ok, r.reason])).toEqual([
    [2, true, undefined],
    [3, false, 'email'],
    [4, false, 'empty'],
    [5, true, undefined],
    [6, true, undefined],
    [7, false, 'taken'],
    [8, false, 'member'],
    [9, false, 'taken'],
    [10, false, 'taken'],
    [11, true, undefined],
    [12, false, 'taken'],
    [13, true, undefined],
    [14, false, 'dup'],
    [15, false, 'dup'],
    [16, false, 'name'],
    [17, true, undefined],
  ]);
  // 다른 사람(t2)이 보면: 내학생은 t2 의 계정이 아니라 남의 것
  expect(R.checkImportRows(cB, [{ name: '내학생', email: 'cmine@example.com' }], 't2')[0]).toMatchObject({ row: 2, ok: false, reason: 'taken' });
  expect(R.checkImportRows(cB, [{ name: '남학생', email: 'ctheirs@example.com' }], 't2')[0]).toMatchObject({ ok: false, reason: 'member' });
  expect(mine.student.id && mineByName.student.id && theirs.student.id && already.student.id).toBeTruthy();

  // 실제 등록: 확인에서 통과한 행만 넣고, 넣을 때 다시 확인한다(익명과 같은 이메일은 계정이 이미 있어 409 → member)
  const out = await R.importLearners(c1, R.parseRosterCsv(csv), 'pass12', 't1');
  expect(out.rows.map((r) => [r.row, r.ok, r.reason ?? null])).toEqual([
    [2, true, null],
    [3, false, 'email'],
    [4, false, 'empty'],
    [5, true, null],
    [6, true, null],
    [7, false, 'taken'],
    [8, false, 'member'],
    [9, false, 'taken'],
    [10, false, 'taken'],
    [11, true, null],
    [12, false, 'taken'],
    [13, false, 'member'],
    [14, false, 'dup'],
    [15, false, 'dup'],
    [16, false, 'name'],
    [17, true, null],
  ]);
  expect(out.added.map((s) => s.name)).toEqual(['새사람', '내학생', '이름학생c', '외부', '새이름']);
});

test('CSV: 같은 파일을 동시에 두 번 올리면 사람마다 한 번만 소속된다(지금 동작: 늦은 쪽은 계정 만들기 경합으로 DB 오류 → 500 이 될 수 있다)', async () => {
  const cid = newCourse('t1');
  const csv = '이름,이메일\n동시1,con1@example.com\n동시2,con2@example.com\n동시3,';
  const res = await Promise.allSettled([
    R.importLearners(cid, R.parseRosterCsv(csv), 'pass12', 't1'),
    R.importLearners(cid, R.parseRosterCsv(csv), 'pass12', 't1'),
  ]);
  const ok = res.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof R.importLearners>>>).value);
  const bad = res.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason);
  expect(ok.length).toBeGreaterThan(0);
  for (const e of bad) expect(e).not.toBeInstanceOf(C.CourseError);
  for (const v of ok) for (const r of v.rows) expect(r.ok || r.reason === 'member' || r.reason === 'error').toBe(true);
  // 같은 사람이 두 번 소속되지는 않는다(소속 PK)
  const names = R.listMembers(cid).students.map((s) => s.name);
  expect(new Set(names).size).toBe(names.length);
  expect(names.length).toBeGreaterThan(0);
});
