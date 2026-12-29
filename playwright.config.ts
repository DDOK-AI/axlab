import { defineConfig, devices } from '@playwright/test';

// E2E 스모크(`pnpm e2e`): 빈 데이터 폴더로 서버를 띄워(e2e/serve.mjs) 강사·수강생 두 브라우저로 v1 흐름을 한 번 지난다.
// 헤드리스 Chromium 하나, 직렬(테스트 하나가 서버 상태를 이어 쓴다). CI 는 .github/workflows/ci.yml e2e 잡.
const port = Number(process.env.E2E_PORT) || 39170;
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  // 개발 모드는 화면을 처음 열 때 컴파일한다 — 넉넉히
  timeout: 240_000,
  expect: { timeout: 30_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    headless: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    viewport: { width: 1440, height: 900 },
    // 단계가 막히면(비활성 단추 등) 테스트 전체 시간까지 기다리지 않고 바로 실패
    actionTimeout: 30_000,
    navigationTimeout: 90_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'node e2e/serve.mjs',
    url: `${baseURL}/api/version`,
    env: { E2E_PORT: String(port) },
    reuseExistingServer: false,
    // SIGTERM → e2e/serve.mjs 가 서버를 끄고 임시 데이터 폴더를 지운다
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
