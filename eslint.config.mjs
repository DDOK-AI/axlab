import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// eslint-config-next 16 은 flat config 를 바로 내보낸다(이전 FlatCompat·@eslint/eslintrc 불필요).
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    "node_modules/**",
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "dist/**", // 설치 패키지 빌드 산출물(scripts/build-server-bundle.mjs)
    "cli/**", // 배포용 CLI 는 별도 패키지(CommonJS·Python)
    "deploy/**", // RunPod 이미지 안에서 도는 스크립트(CommonJS)
    "public/pdfjs/**", // pdf.js 배포 파일 복사본(scripts/copy-pdfjs.mjs)
    "design/**", // 디자인 원본·다른 저장소에서 옮겨 온 읽기 전용 참고 소스(design/reference) — 이 앱 코드가 아니다
    ".superpowers/**", // 작업 기록·임시 확인 스크립트(git 무시) — 앱 코드가 아니다
  ]),
]);

export default eslintConfig;
