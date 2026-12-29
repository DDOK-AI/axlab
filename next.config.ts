import type { NextConfig } from "next";
import { frameHeaders } from "./src/lib/frame-headers";

// 커스텀 서버(server.ts)로 실행한다 — Docker 이미지는 일반 빌드(.next)를 server.ts 로 띄운다(deploy/Dockerfile).
// 설치 패키지(`uvx "axlab[server]"`)용 번들은 scripts/build-server-bundle.mjs 가 AXLAB_STANDALONE=1 로 standalone 출력(필요한 node_modules 만)을 만든다.
// 추적 기준은 이 레포(홈 폴더 등 바깥 lockfile 을 기준으로 잡지 않게), sharp(next/image 최적화 — 쓰지 않음)는 빼서 번들의 OS별 파일을 better-sqlite3 하나로.
const standalone: NextConfig =
  process.env.AXLAB_STANDALONE === "1"
    ? {
        output: "standalone",
        outputFileTracingRoot: __dirname,
        outputFileTracingExcludes: { "*": ["node_modules/sharp/**", "node_modules/@img/**", "node_modules/.pnpm/sharp@*/**", "node_modules/.pnpm/@img+*/**"] },
      }
    : {};

const nextConfig: NextConfig = {
  ...standalone,
  // E2E 스모크(e2e/serve.mjs)는 빌드 폴더를 따로(.next/e2e) — 같은 폴더에서 도는 개발 서버(.next)와 잠금·캐시가 겹치지 않게
  ...(process.env.AXLAB_NEXT_DIST_DIR ? { distDir: process.env.AXLAB_NEXT_DIST_DIR } : {}),
  // 클릭재킹 방어(src/lib/frame-headers.ts) — 실습 화면(같은 사이트 다른 출처)이 LMS 를 틀에 넣어 클릭을 훔치지 못하게
  // + 심층 방어 머리글: MIME 추측 금지(nosniff), 리퍼러는 다른 출처에 출처만(브라우저 기본값을 명시). CSP 는 넣지 않았다 — 실습 화면·교안 iframe·Next 인라인 스크립트와 부딪쳐 화면이 깨질 수 있어 따로 설계한다(docs/okf/known-limits.md).
  headers: async () => [...frameHeaders(), { source: "/:path*", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] }],
};

export default nextConfig;
