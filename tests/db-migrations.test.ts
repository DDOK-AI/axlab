import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { getDb, migrationsDir, resetDbForTests } from '@/server/db';
import { courses } from '@/server/db/schema';

// 마이그레이션 폴더는 작업 폴더(cwd)가 아니라 앱 위치로 찾는다 — `npx` 처럼 다른 폴더에서 띄워도 된다.
const REPO = resolve(__dirname, '..');
const origCwd = process.cwd();
const dirs: string[] = [];
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};

afterEach(() => {
  process.chdir(origCwd);
  delete process.env.AXLAB_APP_ROOT;
  delete process.env.AXLAB_MIGRATIONS_DIR;
  resetDbForTests(join(tmpdir(), 'axlab-none'));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test('cwd 가 다른 폴더여도 AXLAB_APP_ROOT 의 drizzle/ 로 마이그레이션한다', () => {
  process.chdir(temp('axlab-cwd-'));
  process.env.AXLAB_APP_ROOT = REPO;
  resetDbForTests(temp('axlab-data-'));
  expect(migrationsDir()).toBe(join(REPO, 'drizzle'));
  expect(getDb().select().from(courses).all()).toEqual([]);
});

test('AXLAB_MIGRATIONS_DIR 이 가장 먼저', () => {
  process.chdir(temp('axlab-cwd-'));
  process.env.AXLAB_APP_ROOT = '/nonexistent';
  process.env.AXLAB_MIGRATIONS_DIR = join(REPO, 'drizzle');
  resetDbForTests(temp('axlab-data-'));
  expect(getDb().select().from(courses).all()).toEqual([]);
});

test('둘 다 없으면 cwd/drizzle (없으면 열 때 실패)', () => {
  const cwd = temp('axlab-cwd-');
  process.chdir(cwd);
  resetDbForTests(temp('axlab-data-'));
  expect(migrationsDir()).toBe(join(process.cwd(), 'drizzle'));
  expect(() => getDb()).toThrow();
});

test('0016_runpod: 기존 OpenRouter 관리 키가 provider openrouter 로 남고, 과정은 실습 방식 client', async () => {
  const { cpSync, readFileSync: rf, writeFileSync } = await import('node:fs');
  const Database = (await import('better-sqlite3')).default;
  // 0015 까지만 있는 마이그레이션 폴더로 옛 DB 를 만든다
  const old = temp('axlab-mig-old-');
  cpSync(join(REPO, 'drizzle'), old, { recursive: true });
  const journal = JSON.parse(rf(join(old, 'meta', '_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((e: { tag: string }) => e.tag <= '0015');
  writeFileSync(join(old, 'meta', '_journal.json'), JSON.stringify(journal));
  const data = temp('axlab-data-');
  process.env.AXLAB_MIGRATIONS_DIR = old;
  resetDbForTests(data);
  expect(getDb().select({ id: courses.id }).from(courses).all()).toEqual([]); // 0015 까지 적용
  resetDbForTests(join(tmpdir(), 'axlab-none'));
  const raw = new Database(join(data, 'axlab.db'));
  raw.prepare("INSERT INTO courses (id, name, start_date, end_date, created_at) VALUES ('c1', 'n', '2026-11-01', '2026-11-30', 1)").run();
  raw.prepare("INSERT INTO course_keys (course_id, key_enc, last4, saved_at) VALUES ('c1', 'v1:a:b', 'AB12', 5)").run();
  raw.close();
  // 전체 마이그레이션
  process.env.AXLAB_MIGRATIONS_DIR = join(REPO, 'drizzle');
  resetDbForTests(data);
  const { courseKeys } = await import('@/server/db/schema');
  expect(getDb().select().from(courseKeys).all()).toEqual([{ courseId: 'c1', provider: 'openrouter', keyEnc: 'v1:a:b', last4: 'AB12', savedAt: 5, accountId: null }]);
  expect(getDb().select({ b: courses.labBackend }).from(courses).get()).toEqual({ b: 'client' });
});
