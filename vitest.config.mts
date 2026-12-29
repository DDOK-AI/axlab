import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 페이지(서버 컴포넌트)의 이동(redirect) 판단을 테스트에서 부를 수 있게 JSX 를 자동 런타임으로 변환한다
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/helpers/global-tmp.ts'],
    // 실서버·비밀번호 해시를 쓰는 시험이 많아 바쁜 PC·CI 러너에서 5초 기본값을 넘는다(2026-11-02 부하 중 간헐 시간 초과)
    testTimeout: 20000,
  },
});
