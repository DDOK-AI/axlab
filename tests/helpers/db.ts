import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inject } from 'vitest';
import { resetDbForTests } from '@/server/db';
import './global-tmp';

// 테스트 파일마다 격리된 AXLAB_DATA_DIR 을 만들고 DB 연결 캐시를 비운다.
// 실행 하나의 임시 폴더(tests/helpers/global-tmp.ts) 안에 — 늦게 다시 만들어진 폴더도 실행이 끝나면 함께 지워진다.
export function withTempDb(): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(inject('axlabTestTmp') ?? tmpdir(), 'axlab-test-'));
  process.env.AXLAB_DATA_DIR = dir;
  resetDbForTests(dir);
  return {
    dir,
    cleanup() {
      resetDbForTests(dir);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// 리팩터링 측정용: fn 이 도는 동안 SQLite 에 보낸 문장 수(prepare 횟수)를 센다.
export async function countQueries<T>(fn: () => T): Promise<{ result: Awaited<T>; queries: number }> {
  const { getDb } = await import('@/server/db');
  const client = (getDb() as unknown as { $client: { prepare: (sql: string) => unknown } }).$client;
  const orig = client.prepare;
  let queries = 0;
  client.prepare = function (this: unknown, sql: string) {
    queries++;
    return orig.call(this, sql);
  };
  try {
    const result = await fn();
    return { result, queries };
  } finally {
    client.prepare = orig;
  }
}
