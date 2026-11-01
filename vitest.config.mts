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
  },
});
