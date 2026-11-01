// 설치 패키지 번들(server.mjs)에서 server.ts 보다 먼저 도는 준비(ESM 은 import 순서대로 평가 — server-bundle-entry.ts 가 이 파일을 먼저 부른다).
// - 번들은 늘 운영 빌드: NODE_ENV=production(server.ts 가 모듈을 읽을 때 dev 여부를 정한다)
// - Next standalone 은 next.config 를 다시 읽지 않고 빌드 때 확정한 설정(.next/required-server-files.json)을 쓴다 — standalone 의 server.js 와 같은 방식
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
(process.env as Record<string, string>).NODE_ENV = 'production';
const required = join(root, '.next', 'required-server-files.json');
if (!process.env.__NEXT_PRIVATE_STANDALONE_CONFIG && existsSync(required)) {
  const config = JSON.parse(readFileSync(required, 'utf8')).config;
  // 빌드 스크립트가 빌드 PC 경로를 번들 기준 상대로 바꿔 두었다 — 지금 번들 위치로 푼다
  if (typeof config.outputFileTracingRoot === 'string') config.outputFileTracingRoot = resolve(root, config.outputFileTracingRoot);
  if (typeof config.turbopack?.root === 'string') config.turbopack.root = resolve(root, config.turbopack.root);
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
}
