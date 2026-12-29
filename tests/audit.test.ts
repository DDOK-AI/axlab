import { afterAll, describe, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const A = await import('@/server/audit');
const { parseConfig } = await import('@/server/config');
const { CourseError } = await import('@/server/courses');
const { eq } = await import('drizzle-orm');
const fs = await import('node:fs');
const path = await import('node:path');

function addUser(id: string, name: string, accountKind: 'instructor' | 'learner', isOwner = false) {
  const now = new Date();
  getDb().insert(schema.users).values({ id, name, email: `${id}@axlab.invalid`, createdAt: now, updatedAt: now, accountKind, isOwner }).run();
}
addUser('owner', '관리자', 'instructor', true);
addUser('t1', '김강사', 'instructor');
addUser('t2', '박강사', 'instructor');
addUser('a1', '보조', 'learner');
addUser('s1', '학생', 'learner');
const member = (courseId: string, userId: string, role: 'instructor' | 'assistant' | 'learner') =>
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms: [] }).run();
const mkCourse = (id: string) => getDb().insert(schema.courses).values({ id, name: id, startDate: '2026-11-01', endDate: '2026-11-30' }).run();
mkCourse('c1');
mkCourse('c2');
member('c1', 't1', 'instructor');
member('c1', 'a1', 'assistant');
member('c1', 's1', 'learner');
member('c2', 't2', 'instructor');

const V = (userId: string, name = userId) => ({ userId, name, kind: 'account' as const });
const rec = (o: Partial<Parameters<typeof A.recordAudit>[0]> = {}) =>
  A.recordAudit({ actor: V('t1', '김강사'), courseId: 'c1', action: 'course.settings', targetType: 'course', targetId: 'c1', summary: '설정을 바꿨어요', ...o });
const clear = () => getDb().delete(schema.auditEvents).run();
const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof CourseError ? e.status : -1;
  }
  return 0;
};

describe('recordAudit', () => {
  test('행위자 종류를 과정 역할·계정 종류로 정하고 시스템·익명도 기록한다', () => {
    clear();
    rec();
    rec({ actor: V('a1', '보조') });
    rec({ actor: V('s1', '학생') });
    rec({ actor: 'system', courseId: undefined, action: 'setup.first' });
    rec({ actor: { userId: '', name: 'x@y.z', kind: 'anonymous' }, courseId: undefined, action: 'auth.login_failed', ip: '10.0.0.9' });
    rec({ actor: V('t1', '김강사'), courseId: undefined, action: 'auth.login' });
    const rows = getDb().select().from(schema.auditEvents).all();
    expect(rows.map((r) => r.actorKind)).toEqual(['instructor', 'assistant', 'learner', 'system', 'anonymous', 'instructor']);
    expect(rows[0]).toMatchObject({ actorUserId: 't1', actorLabel: '김강사', courseId: 'c1', action: 'course.settings', ip: null });
    expect(rows[3]).toMatchObject({ actorUserId: null, actorLabel: '시스템' });
    expect(rows[4]).toMatchObject({ actorUserId: null, ip: '10.0.0.9' });
  });

  test('meta·summary 의 비밀값은 가려지고 meta 는 4KB 를 넘으면 잘린다', () => {
    clear();
    rec({ summary: '키 저장 sk-or-abcdef123456', meta: { names: ['A'], apiKey: 'sk-secret-123456789', nested: { password: 'p', ENV: { X: 'v' } } } });
    rec({ meta: { big: 'x'.repeat(5000) } });
    const [a, b] = getDb().select().from(schema.auditEvents).all();
    const raw = JSON.stringify(a);
    expect(raw).not.toMatch(/sk-or-abcdef|sk-secret|"p"|"v"/);
    expect(JSON.parse(a.meta!)).toEqual({ names: ['A'], apiKey: '[가림]', nested: { password: '[가림]', ENV: { X: '[가림]' } } });
    expect(Buffer.byteLength(b.meta!)).toBeLessThan(A.AUDIT_META_MAX_BYTES);
    expect(JSON.parse(b.meta!)).toMatchObject({ truncated: true });
  });

  test('저장 실패는 던지지 않는다', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(() => rec({ action: null as never, targetType: null as never })).not.toThrow();
    } finally {
      spy.mockRestore();
      out.mockRestore();
    }
  });

  test('action·targetType·targetId·ip 길이를 자르고 targetId 도 가린다', () => {
    clear();
    rec({ action: ('a'.repeat(100)) as never, targetType: 't'.repeat(100), targetId: 'x'.repeat(200), ip: '1'.repeat(100) });
    rec({ targetId: 'sk-or-abcdef123456' });
    const [a, b] = getDb().select().from(schema.auditEvents).all();
    expect([a.action.length, a.targetType.length, a.targetId!.length, a.ip!.length]).toEqual([64, 64, 128, 64]);
    expect(b.targetId).not.toMatch(/sk-or-/);
  });

  test('식별자(targetId·meta 의 courseId·userId·actorId·targetId)는 UUID 조각이 가려지지 않는다 — 다른 meta 값은 그대로 가림', () => {
    clear();
    // 가운데 두 조각이 숫자 4-4(설정 코드 글자표에 맞는 모양)
    const uuid = '123e4567-6765-4724-a456-426614174000';
    rec({ targetId: uuid, meta: { userId: uuid, actorId: uuid, courseId: 'ABCD-2345', targetId: uuid, note: 'ABCD-2345', password: 'x' } });
    const r = getDb().select().from(schema.auditEvents).get()!;
    expect(r.targetId).toBe(uuid);
    expect(JSON.parse(r.meta!)).toEqual({ userId: uuid, actorId: uuid, courseId: 'ABCD-2345', targetId: uuid, note: '[가림]', password: '[가림]' });
  });
});

describe('listAudit', () => {
  test('필터·최신순·페이지', () => {
    clear();
    const base = Date.now();
    const db = getDb();
    for (let i = 0; i < 120; i++)
      db.insert(schema.auditEvents)
        .values({ at: base + i, actorUserId: i % 2 ? 't1' : 'a1', actorLabel: 'n', actorKind: 'instructor', courseId: 'c1', action: i % 3 ? 'quiz.publish' : 'quiz.close', targetType: 'quiz', summary: `s${i}` })
        .run();
    db.insert(schema.auditEvents).values({ at: base, actorLabel: 'n', actorKind: 'instructor', courseId: 'c2', action: 'quiz.close', targetType: 'quiz', summary: '남의 과정' }).run();

    const p1 = A.listAudit(V('t1'), { scope: 'course', courseId: 'c1' });
    expect(p1.items).toHaveLength(50);
    expect(p1.items[0].summary).toBe('s119');
    expect(p1.next).not.toBeNull();
    const p2 = A.listAudit(V('t1'), { scope: 'course', courseId: 'c1', cursor: p1.next! });
    const p3 = A.listAudit(V('t1'), { scope: 'course', courseId: 'c1', cursor: p2.next! });
    expect(p2.items[0].summary).toBe('s69');
    expect(p3.items).toHaveLength(20);
    expect(p3.next).toBeNull();
    const all = [...p1.items, ...p2.items, ...p3.items];
    expect(new Set(all.map((x) => x.id)).size).toBe(120);
    expect(all.every((x) => x.courseId === 'c1')).toBe(true);

    expect(A.listAudit(V('t1'), { scope: 'course', courseId: 'c1', action: 'quiz.close' }).items.every((x) => x.action === 'quiz.close')).toBe(true);
    expect(A.listAudit(V('t1'), { scope: 'course', courseId: 'c1', actorId: 'a1', cursor: undefined }).items.every((x) => x.actorUserId === 'a1')).toBe(true);
    const ranged = A.listAudit(V('t1'), { scope: 'course', courseId: 'c1', from: base + 10, to: base + 19 });
    expect(ranged.items.map((x) => x.summary)).toEqual(Array.from({ length: 10 }, (_, k) => `s${19 - k}`));
  });

  test('같은 시각 기록도 커서로 빠짐·중복 없이 넘어간다', () => {
    clear();
    for (let i = 0; i < 60; i++) getDb().insert(schema.auditEvents).values({ at: 1000, actorLabel: 'n', actorKind: 'system', courseId: 'c1', action: 'chat.delete', targetType: 'm', summary: `${i}` }).run();
    const p1 = A.listAudit(V('t1'), { scope: 'course', courseId: 'c1' });
    const p2 = A.listAudit(V('t1'), { scope: 'course', courseId: 'c1', cursor: p1.next! });
    expect(p1.items.length + p2.items.length).toBe(60);
    expect(new Set([...p1.items, ...p2.items].map((x) => x.id)).size).toBe(60);
  });

  test('meta 는 객체로 돌려준다', () => {
    clear();
    rec({ meta: { keys: ['a', 'b'] } });
    expect(A.listAudit(V('t1'), { scope: 'course', courseId: 'c1' }).items[0].meta).toEqual({ keys: ['a', 'b'] });
  });

  test('권한: 과정 범위는 그 과정 강사만, 서버 범위는 관리자만', () => {
    clear();
    rec();
    rec({ courseId: undefined, action: 'auth.login' });
    expect(status(() => A.listAudit(V('t1'), { scope: 'course', courseId: 'c1' }))).toBe(0);
    expect(status(() => A.listAudit(V('a1'), { scope: 'course', courseId: 'c1' }))).toBe(403); // 보조강사
    expect(status(() => A.listAudit(V('s1'), { scope: 'course', courseId: 'c1' }))).toBe(403); // 학습자
    expect(status(() => A.listAudit(V('t2'), { scope: 'course', courseId: 'c1' }))).toBe(403); // 남의 과정
    expect(status(() => A.listAudit(V('owner'), { scope: 'course', courseId: 'c1' }))).toBe(403); // 관리자도 과정 소속이 아니면 과정 범위는 못 본다
    expect(status(() => A.listAudit(V('t1'), { scope: 'course' }))).toBe(400);
    expect(status(() => A.listAudit(V('t1'), { scope: 'server' }))).toBe(403);
    expect(status(() => A.listAudit(V('a1'), { scope: 'server' }))).toBe(403);
    expect(status(() => A.listAudit({ userId: 'owner', name: 'o', kind: 'anonymous' }, { scope: 'server' }))).toBe(403);
    const server = A.listAudit(V('owner'), { scope: 'server' });
    expect(server.items.map((x) => x.action)).toEqual(['auth.login']);
  });
});

describe('보관·수정 불가', () => {
  test('보관 기간이 지난 것만 지운다', () => {
    clear();
    const now = Date.UTC(2026, 10, 1);
    const day = 86_400_000;
    for (const [d, s] of [[400, 'old'], [366, 'old2'], [364, 'keep'], [0, 'new']] as const)
      getDb().insert(schema.auditEvents).values({ at: now - d * day, actorLabel: 'n', actorKind: 'system', action: 'auth.login', targetType: 'x', summary: s }).run();
    expect(A.pruneAudit(now)).toBe(2); // 기본 365일
    expect(getDb().select().from(schema.auditEvents).all().map((r) => r.summary).sort()).toEqual(['keep', 'new']);
    expect(A.pruneAudit(now, 30)).toBe(1);
    expect(A.pruneAudit(new Date(now))).toBe(0);
    for (const bad of [0, -5, NaN, Infinity, 0.5]) expect(() => A.pruneAudit(now, bad)).toThrow(RangeError);
    expect(getDb().select().from(schema.auditEvents).all()).toHaveLength(1);
  });

  test('audit.retention_days 설정을 읽는다', () => {
    expect(parseConfig('audit:\n  retention_days: 90\n').audit).toEqual({ retentionDays: 90 });
    expect(parseConfig('').audit).toBeUndefined();
    expect(() => parseConfig('audit:\n  retention_days: 0\n')).toThrow(/retention_days/);
    expect(() => parseConfig('audit:\n  retention_dayz: 5\n')).toThrow(/retention_dayz/);
  });

  test('수정·삭제 API 는 내보내지 않는다(지우기는 pruneAudit 뿐)', () => {
    const names = Object.keys(A).filter((k) => /update|edit|delete|remove|clear/i.test(k));
    expect(names).toEqual([]);
    const src = fs.readFileSync(path.join(__dirname, '../src/server/audit.ts'), 'utf8');
    expect(src.match(/\.(delete|update)\(/g)).toEqual(['.delete(']);
  });
});

describe('서버 관리자 표시', () => {
  test('마이그레이션: 기존 가장 이른 강사에게 표시하고 사용자 없는 새 DB 는 무사하다', async () => {
    const Database = (await import('better-sqlite3')).default;
    const { drizzle } = await import('drizzle-orm/better-sqlite3');
    const { migrate } = await import('drizzle-orm/better-sqlite3/migrator');
    const dir = path.join(tmp.dir, 'mig-copy');
    fs.cpSync(path.join(__dirname, '../drizzle'), dir, { recursive: true });
    // 0010 부터 뺀 폴더로 옛 DB 를 만든 뒤 전체 폴더로 올린다(뒤 마이그레이션이 0010 의 표를 쓸 수 있다)
    const journal = JSON.parse(fs.readFileSync(path.join(dir, 'meta/_journal.json'), 'utf8'));
    const oldDir = path.join(tmp.dir, 'mig-old');
    fs.cpSync(dir, oldDir, { recursive: true });
    journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < '0010');
    fs.writeFileSync(path.join(oldDir, 'meta/_journal.json'), JSON.stringify(journal));
    const sqlite = new Database(':memory:');
    migrate(drizzle(sqlite), { migrationsFolder: oldDir });
    const ins = sqlite.prepare("INSERT INTO users (id,name,email,email_verified,created_at,updated_at,account_kind,is_anonymous) VALUES (?,?,?,0,?,?,?,?)");
    ins.run('l0', '학생', 'l0@x', 1, 1, 'learner', 0);
    ins.run('i2', '두번째', 'i2@x', 20, 20, 'instructor', 0);
    ins.run('i1', '첫번째', 'i1@x', 10, 10, 'instructor', 0);
    ins.run('an', '익명', 'an@x', 5, 5, 'instructor', 1);
    migrate(drizzle(sqlite), { migrationsFolder: dir });
    const owners = sqlite.prepare('SELECT id FROM users WHERE is_owner = 1').all();
    expect(owners).toEqual([{ id: 'i1' }]);
    const empty = new Database(':memory:');
    migrate(drizzle(empty), { migrationsFolder: dir });
    expect(empty.prepare('SELECT count(*) AS n FROM users WHERE is_owner = 1').get()).toEqual({ n: 0 });
  });

  test('기본값은 false 이고 isServerOwner 가 읽는다', () => {
    expect(A.isServerOwner('owner')).toBe(true);
    expect(A.isServerOwner('t1')).toBe(false);
    expect(A.isServerOwner('nobody')).toBe(false);
    expect(getDb().select({ o: schema.users.isOwner }).from(schema.users).where(eq(schema.users.id, 't2')).get()).toEqual({ o: false });
  });
});
