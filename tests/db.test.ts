import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/server/db';
import { courses } from '@/server/db/schema';
import { withTempDb } from './helpers/db';

const tmp = withTempDb();
afterAll(() => tmp.cleanup());

test('courses 행을 저장하고 다시 읽는다', () => {
  const db = getDb();
  const id = crypto.randomUUID();
  db.insert(courses)
    .values({ id, name: '테스트 과정', startDate: '2026-01-01', endDate: '2026-01-05' })
    .run();
  const row = db.select().from(courses).where(eq(courses.id, id)).get();
  expect(row?.name).toBe('테스트 과정');
  expect(row?.pinEnabled).toBe(false);
  expect(existsSync(join(tmp.dir, 'axlab.db'))).toBe(true);
});

test('resetDbForTests 후에는 새 디렉터리를 연다', () => {
  const other = withTempDb();
  try {
    expect(getDb().select().from(courses).all()).toHaveLength(0);
    expect(existsSync(join(other.dir, 'axlab.db'))).toBe(true);
  } finally {
    other.cleanup();
  }
});
