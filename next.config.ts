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
  // 클릭재킹 방어(src/lib/frame-headers.ts) — 실습 화면(같은 사이트 다른 출처)이 LMS 를 틀에 넣어 클릭을 훔치지 못하게
  headers: async () => frameHeaders(),
};

export default nextConfig;
