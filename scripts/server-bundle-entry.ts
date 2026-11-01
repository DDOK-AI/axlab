// 설치 패키지 번들의 진입점 — scripts/build-server-bundle.mjs 가 esbuild 로 server.mjs 하나로 묶는다(next·better-sqlite3 는 바깥 node_modules).
import './server-bundle-env';
import '../server';
