// 수강생 설치 스크립트(/join)에 박을 client 의존성 고정 목록을 cli/python/uv.lock 에서 만든다.
// uvx 는 uv.lock 을 읽지 않는다 — 스크립트가 이 목록을 --constraints 로 넘겨 수강생 PC 도 개발·시험한 버전 그대로 설치한다.
// 의존성을 바꾸면(uv lock) 다시 돌린다: node scripts/gen-client-constraints.mjs  (cli/python/tests/test_install.py 가 어긋나면 실패)
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = execFileSync(
  'uv',
  ['export', '--frozen', '--extra', 'client', '--no-dev', '--no-emit-project', '--no-hashes', '--no-header', '--no-annotate'],
  { cwd: join(root, 'cli', 'python'), encoding: 'utf8' },
);
const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
writeFileSync(join(root, 'src', 'server', 'client-constraints.json'), JSON.stringify({ source: 'cli/python/uv.lock (uv export --extra client)', lines }, null, 2) + '\n');
console.log(`client constraints: ${lines.length} → src/server/client-constraints.json`);
