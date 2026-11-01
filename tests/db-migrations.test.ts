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
