import { afterAll, expect, test } from 'vitest';
import { countQueries, withTempDb } from './helpers/db';

// 특성 고정: DM 찾기·소속/기능 확인·자료 목록 공개 범위와 순서·첨부 공개 범위. 리팩터링 전후 결과가 같아야 한다.

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const F = await import('@/server/files');
const chat = await import('@/server/chat');
const { eq } = await import('drizzle-orm');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner') {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind }).run();
}
const member = (courseId: string, userId: string, role: 'assistant' | 'learner', perms: Array<'quiz' | 'files' | 'students' | 'notice'> = []) =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms }).run();

addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('s1', '학생1', 'learner');
addUser('s2', '학생2', 'learner');
addUser('s3', '학생3', 'learner');
addUser('a1', '조교', 'learner');

const cid = C.createCourse('t1', { name: 'A', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
const other = C.createCourse('t1', { name: 'B', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
for (const s of ['s1', 's2', 's3']) member(cid, s, 'learner');
member(cid, 'a1', 'assistant', ['files']);
member(other, 's1', 'learner');

test('openDm: 같은 두 사람의 DM 은 다시 쓰고(created false), 다른 상대·다른 과정은 새로 만든다', () => {
  const a = chat.openDm('t1', { courseId: cid, userId: 's1' });
  expect(a).toMatchObject({ peerId: 's1', created: true, channel: { kind: 'dm', peerId: 's1', courseId: cid } });
  const b = chat.openDm('t1', { courseId: cid, userId: 's2' });
  expect(b.created).toBe(true);
  expect(b.channel.id).not.toBe(a.channel.id);
  // 상대 쪽에서 열어도 같은 DM
  expect(chat.openDm('s1', { courseId: cid, userId: 't1' })).toMatchObject({ created: false, peerId: 't1', channel: { id: a.channel.id, peerId: 't1' } });
  expect(chat.openDm('t1', { courseId: cid, userId: 's2' })).toMatchObject({ created: false, channel: { id: b.channel.id } });
  // 다른 과정의 같은 두 사람은 따로
  const c = chat.openDm('t1', { courseId: other, userId: 's1' });
  expect(c.created).toBe(true);
  expect(c.channel.id).not.toBe(a.channel.id);
  // 보조강사 ↔ 학습자도 따로
  expect(chat.openDm('a1', { courseId: cid, userId: 's1' }).created).toBe(true);
  // 오류 순서·문구
  expect(() => chat.openDm('t1', { courseId: cid, userId: 't1' })).toThrowError(expect.objectContaining({ status: 400, message: 'Cannot message yourself' }));
  expect(() => chat.openDm('t1', { courseId: cid, userId: 'nobody' })).toThrowError(expect.objectContaining({ status: 404, message: 'User not found' }));
  expect(() => chat.openDm('s1', { courseId: cid, userId: 's2' })).toThrowError(expect.objectContaining({ status: 403, message: 'Learners can only message staff' }));
  expect(() => chat.openDm('t2', { courseId: cid, userId: 's2' })).toThrowError(expect.objectContaining({ status: 403, message: 'Forbidden' }));
});

test('openDm 이 다시 쓸 DM 을 찾는 문장 수는 내 DM 수와 무관하다', async () => {
  // t1 은 cid 에서 DM 이 여럿(s1·s2) — 가장 나중에 만든 상대를 다시 찾는다(모두 훑어야 찾는 경우)
  const { result, queries } = await countQueries(() => chat.openDm('t1', { courseId: cid, userId: 's2' }));
  expect(result.created).toBe(false);
  for (const s of ['s4', 's5', 's6', 's7']) {
    addUser(s, s, 'learner');
    member(cid, s, 'learner');
    chat.openDm('t1', { courseId: cid, userId: s });
  }
  const again = await countQueries(() => chat.openDm('t1', { courseId: cid, userId: 's7' }));
  expect(again.result.created).toBe(false);
  expect(again.queries).toBe(queries);
});

test('accessChannel·requireChatMember: 소속 아님 403, 없는 채널 404, 남의 DM 403, 소통 꺼짐은 학습자만 403', async () => {
  const pub = chat.listChannels(cid, 's1').find((c) => c.kind === 'channel')!;
  const dm = chat.openDm('t1', { courseId: cid, userId: 's1' }).channel;
  expect(chat.accessChannel(pub.id, 's1').m.role).toBe('learner');
  expect(() => chat.accessChannel('nope', 's1')).toThrowError(expect.objectContaining({ status: 404 }));
  expect(() => chat.accessChannel(pub.id, 't2')).toThrowError(expect.objectContaining({ status: 403, message: 'Forbidden' }));
  expect(() => chat.accessChannel(dm.id, 's2')).toThrowError(expect.objectContaining({ status: 403, message: 'Forbidden' }));
  expect(chat.accessChannel(dm.id, 's1').ch.id).toBe(dm.id);
  expect(chat.requireChatMember(cid, 's1')).toBe(cid);
  expect(() => chat.requireChatMember(cid, 't2')).toThrowError(expect.objectContaining({ status: 403, message: 'Forbidden' }));
  expect(() => chat.requireChatMember(5, 's1')).toThrowError(expect.objectContaining({ status: 400 }));
  await C.updateCourse(cid, { features: { chat: false } });
  try {
    expect(() => chat.accessChannel(pub.id, 's1')).toThrowError(expect.objectContaining({ status: 403, message: 'Feature is turned off' }));
    expect(() => chat.accessChannel(dm.id, 's2')).toThrowError(expect.objectContaining({ status: 403, message: 'Forbidden' }));
    expect(() => chat.requireChatMember(cid, 's1')).toThrowError(expect.objectContaining({ status: 403, message: 'Feature is turned off' }));
    expect(chat.accessChannel(pub.id, 'a1').m.role).toBe('assistant');
    expect(chat.chatInit(cid, 's1').channels).toEqual([]);
    expect(chat.chatInit(cid, 't1').channels.length).toBeGreaterThan(0);
    const q = await countQueries(() => chat.accessChannel(pub.id, 'a1'));
    // 소통 꺼짐에도 스태프 확인은 채널·소속 두 번 읽기로 끝난다
    expect(q.result.m.role).toBe('assistant');
    expect(q.queries).toBe(2);
  } finally {
    await C.updateCourse(cid, { features: { chat: true } });
  }
});

// ── 자료 목록 ─────────────────────────────────────────────────────────────

function addFile(courseId: string, ownerId: string, folder: string | null, name: string, createdAt: number) {
  return getDb()
    .insert(schema.files)
    .values({ courseId, ownerId, folder, name, kind: 'TXT', size: 1, storagePath: `files/${courseId}/${name}`, createdAt })
    .returning()
    .get().id;
}

test('listFiles: 최신 순(같은 시각은 넣은 순서), 학습자는 남의 submit 만 못 본다(폴더 없음·자기 submit 은 본다)', async () => {
  const fc = C.createCourse('t1', { name: '자료', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  member(fc, 's1', 'learner');
  member(fc, 's2', 'learner');
  member(fc, 'a1', 'assistant', ['files']);
  const ids = {
    old: addFile(fc, 't1', 'data', 'old.txt', 1000),
    tieA: addFile(fc, 't1', 'ref', 'tieA.txt', 5000),
    nul: addFile(fc, 't1', null, 'nofolder.txt', 5000),
    mySub: addFile(fc, 's1', 'submit', 's1.txt', 5000),
    theirSub: addFile(fc, 's2', 'submit', 's2.txt', 5000),
    tieB: addFile(fc, 'gone', 'data', 'ghost-owner.txt', 5000),
    newest: addFile(fc, 'a1', 'data', 'new.txt', 9000),
  };
  addFile(other, 't1', 'data', 'other-course.txt', 7000);
  const names = (v: { files: Array<{ name: string }> }) => v.files.map((f) => f.name);
  expect(names(F.listFiles(fc, 't1'))).toEqual(['new.txt', 'tieA.txt', 'nofolder.txt', 's1.txt', 's2.txt', 'ghost-owner.txt', 'old.txt']);
  expect(names(F.listFiles(fc, 's1'))).toEqual(['new.txt', 'tieA.txt', 'nofolder.txt', 's1.txt', 'ghost-owner.txt', 'old.txt']);
  expect(names(F.listFiles(fc, 's2'))).toEqual(['new.txt', 'tieA.txt', 'nofolder.txt', 's2.txt', 'ghost-owner.txt', 'old.txt']);
  const v = F.listFiles(fc, 's1');
  expect(v.canManage).toBe(false);
  expect(F.listFiles(fc, 'a1').canManage).toBe(true);
  // 올린 사람 표시: 나 · 이름 + 역할 · 소속이 아닌(지워진) 사람은 이름 없이
  const owners = Object.fromEntries(v.files.map((f) => [f.name, f.owner]));
  expect(owners).toMatchObject({ 'new.txt': '조교 보조강사', 's1.txt': '나', 'tieA.txt': '김강사 강사', 'ghost-owner.txt': '' });
  expect(v.files.find((f) => f.name === 'nofolder.txt')!.folder).toBeUndefined();
  expect(() => F.listFiles(fc, 't2')).toThrowError(expect.objectContaining({ status: 403 }));
  expect(ids.old).toBeTruthy();
  const q = await countQueries(() => F.listFiles(fc, 's1'));
  // 목록은 파일 수와 상관없이 같은 횟수로 읽는다(올린 사람 이름을 파일마다 따로 읽지 않는다)
  expect(q.result.files).toHaveLength(6);
  for (let i = 0; i < 5; i++) addFile(fc, 's1', 'submit', `more${i}.txt`, 9000 + i);
  const q2 = await countQueries(() => F.listFiles(fc, 's1'));
  expect(q2.result.files).toHaveLength(11);
  expect(q2.queries).toBe(q.queries);
});

test('첨부 공개 범위: 공개 채널 첨부는 소속 전원, DM 첨부는 두 참여자만, 첨부가 아니면 남의 submit 은 404', async () => {
  const fc = C.createCourse('t1', { name: '첨부', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  for (const s of ['s1', 's2', 's3']) member(fc, s, 'learner');
  const pub = chat.listChannels(fc, 's1').find((c) => c.name === '질문-답변')!;
  const dm = chat.openDm('t1', { courseId: fc, userId: 's1' }).channel;
  const inPub = addFile(fc, 's1', 'submit', 'pub.txt', 1);
  const inDm = addFile(fc, 's1', 'submit', 'dm.txt', 2);
  const inBoth = addFile(fc, 's1', 'submit', 'both.txt', 3);
  const loose = addFile(fc, 's1', 'submit', 'loose.txt', 4);
  const msg = (channelId: string, fileId: string) => getDb().insert(schema.messages).values({ channelId, authorId: 's1', text: '', fileId }).run();
  msg(pub.id, inPub);
  msg(dm.id, inDm);
  msg(dm.id, inBoth);
  msg(pub.id, inBoth);
  const sees = (fileId: string, who: string) => {
    try {
      return F.requireVisibleFile(fc, fileId, who).id === fileId;
    } catch (e) {
      return (e as { status: number }).status;
    }
  };
  expect([sees(inPub, 's2'), sees(inPub, 't1'), sees(inPub, 's1')]).toEqual([true, true, true]);
  expect([sees(inDm, 's2'), sees(inDm, 't1'), sees(inDm, 's1'), sees(inDm, 's3')]).toEqual([404, true, true, 404]);
  expect([sees(inBoth, 's2'), sees(inBoth, 's3')]).toEqual([true, true]);
  expect([sees(loose, 's2'), sees(loose, 's1'), sees(loose, 't1')]).toEqual([404, true, true]);
  expect(sees(inPub, 't2')).toBe(403);
  // 다른 과정 URL 로는 404
  expect(sees.call(null, inPub, 's1')).toBe(true);
  expect((() => { try { F.requireVisibleFile(other, inPub, 's1'); return true; } catch (e) { return (e as { status: number }).status; } })()).toBe(404);
  // 메시지가 많아도 문장 수는 같다
  // 볼 수 없는 사람(s3)은 첨부 메시지를 모두 확인한다
  const probe = () => { try { F.requireVisibleFile(fc, inDm, 's3'); } catch { /* 404 */ } };
  const before = await countQueries(probe);
  for (let i = 0; i < 5; i++) msg(dm.id, inDm);
  const after = await countQueries(probe);
  expect(after.queries).toBe(before.queries);
  // 자료 기능 꺼짐: 학습자 첨부도 403
  await C.updateCourse(fc, { features: { files: false } });
  expect(sees(inPub, 's2')).toBe(403);
  expect(eq).toBeTruthy();
});
