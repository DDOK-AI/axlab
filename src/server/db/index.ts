import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as schema from './schema';

type Db = BetterSQLite3Database<typeof schema>;
type Handle = { sqlite: Database.Database; db: Db; dir: string };

// Next 개발 모드의 모듈 재평가에도 연결이 하나만 남도록 globalThis 에 둔다.
const g = globalThis as unknown as { __axlabDb?: Handle };

// 데이터 폴더는 실행 때 정해지는 사용자 데이터 — 빌드 추적(Next standalone 출력)에 넣지 않는다
export function dataDir(): string {
  return resolve(/*turbopackIgnore: true*/ process.env.AXLAB_DATA_DIR || './data');
}

// 마이그레이션 폴더: AXLAB_MIGRATIONS_DIR → AXLAB_APP_ROOT/drizzle(server.ts 가 시작할 때 자기 위치로 정한다) → cwd/drizzle.
// Next 번들 안에서는 import.meta.url·__dirname 이 원래 파일 위치가 아니므로 환경 변수로 받는다.
export function migrationsDir(): string {
  const env = process.env.AXLAB_MIGRATIONS_DIR?.trim();
  if (env) return resolve(env);
  const root = process.env.AXLAB_APP_ROOT?.trim();
  return resolve(root || process.cwd(), 'drizzle');
}

function open(dir: string): Handle {
  // 새로 만들면 본인만(0700). 이미 있는 폴더의 권한은 시작할 때 startup-checks.ts secureDataDir 가 본다
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sqlite = new Database(join(dir, 'axlab.db'));
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: migrationsDir() });
    return { sqlite, db, dir };
  } catch (e) {
    sqlite.close();
    throw e;
  }
}

export function getDb(): Db {
  const dir = dataDir();
  if (g.__axlabDb && g.__axlabDb.dir !== dir) closeDb();
  if (!g.__axlabDb) g.__axlabDb = open(dir);
  return g.__axlabDb.db;
}

function closeDb(): void {
  g.__axlabDb?.sqlite.close();
  g.__axlabDb = undefined;
}

// 테스트 전용: 캐시된 연결을 닫고, 다음 getDb() 가 dir 을 열도록 한다.
export function resetDbForTests(dir: string): void {
  closeDb();
  process.env.AXLAB_DATA_DIR = dir;
}
