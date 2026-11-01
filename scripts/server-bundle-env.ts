// 설치 패키지 번들(server.mjs)에서 server.ts 보다 먼저 도는 준비(ESM 은 import 순서대로 평가 — server-bundle-entry.ts 가 이 파일을 먼저 부른다).
// - 번들은 늘 운영 빌드: NODE_ENV=production(server.ts 가 모듈을 읽을 때 dev 여부를 정한다)
// - Next standalone 은 next.config 를 다시 읽지 않고 빌드 때 확정한 설정(.next/required-server-files.json)을 쓴다 — standalone 의 server.js 와 같은 방식
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
(process.env as Record<string, string>).NODE_ENV = 'production';
// Windows: 작업 폴더(cwd)와 번들이 다른 드라이브면(예 D:\ 에서 실행, 번들은 C:\…\uv\cache) Next 가 path.relative(cwd, 번들)로 만든
// "상대" 경로가 드라이브가 붙은 절대 경로가 되고, 그것을 다시 join(cwd, …) 해 C:\…\D:\…\.next\routes-manifest.json 같은 경로로 깨진다(/setup 500).
// → 번들 폴더로 옮긴다. cwd 기준 상대 경로 환경 변수는 먼저 원래 cwd 기준 절대 경로로 바꿔 둔다(데이터 폴더 기본값 ./data 포함).
if (process.platform === 'win32' && parse(process.cwd()).root.toLowerCase() !== parse(root).root.toLowerCase()) {
  const cwd = process.cwd();
  const env = process.env as Record<string, string | undefined>;
  env.AXLAB_DATA_DIR = resolve(cwd, env.AXLAB_DATA_DIR?.trim() || './data');
  for (const k of ['AXLAB_CONFIG', 'AXLAB_MIGRATIONS_DIR']) {
    const v = env[k]?.trim();
    if (v) env[k] = resolve(cwd, v);
  }
  process.chdir(root);
}
const required = join(root, '.next', 'required-server-files.json');
if (!process.env.__NEXT_PRIVATE_STANDALONE_CONFIG && existsSync(required)) {
  const config = JSON.parse(readFileSync(required, 'utf8')).config;
  // 빌드 스크립트가 빌드 PC 경로를 번들 기준 상대로 바꿔 두었다 — 지금 번들 위치로 푼다
  if (typeof config.outputFileTracingRoot === 'string') config.outputFileTracingRoot = resolve(root, config.outputFileTracingRoot);
  if (typeof config.turbopack?.root === 'string') config.turbopack.root = resolve(root, config.turbopack.root);
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
}
