#!/usr/bin/env node
// E2E 스모크용 서버(playwright.config.ts webServer 가 띄운다): 빈 임시 데이터 폴더 · 127.0.0.1 · 고정 포트(E2E_PORT).
// 기본은 운영 모드: 지금 코드로 `next build`(빌드 폴더 .next/e2e — 수 초) 뒤 NODE_ENV=production 으로 띄운다.
// 개발 모드는 처음 여는 화면을 컴파일하며 페이지를 다시 불러와 입력이 사라질 수 있어 결정적이지 않다 — 디버깅용 E2E_DEV=1.
// 끝나면(SIGTERM·SIGINT·서버 종료) 서버 프로세스 트리를 끄고 임시 폴더를 지운다.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const port = process.env.E2E_PORT || '39170';
const prod = process.env.E2E_DEV !== '1';
const data = mkdtempSync(join(tmpdir(), 'axlab-e2e-data-'));

// pdf.js 워커(public/pdfjs) — dev·build 스크립트가 하던 복사
const copy = spawnSync(process.execPath, [join(root, 'scripts', 'copy-pdfjs.mjs')], { cwd: root, stdio: 'inherit' });
if (copy.status !== 0) process.exit(copy.status ?? 1);

const env = { ...process.env, PORT: port, HOST: '127.0.0.1', AXLAB_DATA_DIR: data, NODE_ENV: prod ? 'production' : 'development', NEXT_TELEMETRY_DISABLED: '1' };
// 개발 PC 의 운영 설정이 끼지 않게(공개 주소·프록시 신뢰·설정 코드 등은 localhost 첫 설정을 바꾼다)
for (const k of Object.keys(env)) if (k.startsWith('AXLAB_') && k !== 'AXLAB_DATA_DIR') delete env[k];
// 빌드 폴더는 .next/e2e(next.config.ts) — 같은 폴더에서 개발 서버(.next)가 떠 있어도 잠금·빌드가 겹치지 않는다
env.AXLAB_NEXT_DIST_DIR = '.next/e2e';
// 첫 설정 코드는 어디서 열든 필요하다 — 스모크가 아는 고정 코드(운영에서는 시작 배너에 나오는 무작위 값)
env.AXLAB_SETUP_CODE = 'E2E-SMOKE-CODE';

if (prod) {
  const next = join(root, 'node_modules', '.bin', isWin ? 'next.cmd' : 'next');
  const build = spawnSync(next, ['build'], { cwd: root, env, stdio: 'inherit', shell: isWin });
  if (build.status !== 0) {
    rmSync(data, { recursive: true, force: true });
    process.exit(build.status ?? 1);
  }
}

const tsx = join(root, 'node_modules', '.bin', isWin ? 'tsx.cmd' : 'tsx');
// 같은 프로세스 그룹 — Playwright 가 그룹째 끄더라도 서버가 남지 않게(평소에는 gracefulShutdown SIGTERM → 아래 cleanup)
const child = spawn(tsx, ['server.ts'], { cwd: root, env, stdio: 'inherit', shell: isWin });

let done = false;
async function cleanup(code) {
  if (done) return;
  done = true;
  if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
    const exited = new Promise((r) => child.once('exit', r));
    if (isWin) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
    else child.kill('SIGTERM'); // tsx 가 서버 프로세스에 전달한다
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  // tsx 는 신호를 넘기고 먼저 끝날 수 있다 — 서버가 마지막 로그·WAL 을 쓸 틈을 두고 두 번 지운다
  for (const wait of [0, 1500]) {
    await new Promise((r) => setTimeout(r, wait));
    try {
      rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // 임시 폴더 — OS 가 치운다
    }
  }
  process.exit(code);
}
child.on('exit', (c) => void cleanup(c ?? 1));
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => void cleanup(0));
