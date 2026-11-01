#!/usr/bin/env node
// 설치 시험(CI 행렬·로컬): 방금 만든 wheel 로 강사 한 줄 → 서버 기동 → 수강생 한 줄까지, 사용자가 하는 그대로.
//
//   node scripts/ci/install-e2e.mjs [--wheels dist/wheels] [--keep-uv]
//
// 1. 강사: `uvx --python ">=3.11,<3.15" --find-links <wheels> "axlab[server]==<버전>"`(명령 없는 axlab = 서버) — 빈 데이터 폴더·빈 포트·127.0.0.1
//    (--find-links 만 덧붙임: 아직 PyPI 에 없는 이 버전의 axlab·axlab-server 를 로컬 wheel 에서. Node 런타임 wheel 은 PyPI)
// 2. /api/version 이 이 버전 · /setup 200 · /join(sh) · /join.ps1 에 서버 주소·버전
// 3. 수강생: POSIX `curl -fsSL <서버>/join | sh`, Windows `irm <서버>/join.ps1 | iex`(Windows PowerShell 5.1).
//    - client 는 AXLAB_CLIENT_SPEC(개발 전용 — operations.md)로 로컬 axlab wheel 을 설치한다(나머지 의존성은 스크립트의 고정 목록 그대로)
//    - 기본은 "uv 없는 새 PC": PATH 에서 uv·uvx 가 든 폴더를 빼고 UV_INSTALL_DIR=임시 폴더 → 스크립트가 공식 설치 프로그램(고정 버전)으로 uv 를 받는다.
//      --keep-uv 면 PATH 의 uv 를 그대로 쓴다.
//    - 브라우저는 열지 않는다(BROWSER=없는 명령 → Python webbrowser 가 실패를 삼킴). 자리 설정은 임시 AXLAB_HOME.
//    - 확인: "자리 … 등록했어요" · 페어 주소(/pair?code=…) 출력 · 그 주소 GET 200 · client.json 저장 · "강사 서버와 실습 연결이 됐어요."(터널 연결)
//    - 사람이 브라우저에서 로그인해 자리에 앉는 단계(페어링 완료)는 대화형이라 여기서 하지 않는다.
// 4. 프로세스 트리를 끄고 임시 폴더를 지운다. 실패하면 서버·수강생 출력을 모두 보이고 종료 코드 1.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const wheels = resolve(root, opt('--wheels', join('dist', 'wheels')));
const keepUv = argv.includes('--keep-uv');
const isWin = process.platform === 'win32';
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const PY = '>=3.11,<3.15';

const log = (m) => console.log(`[e2e] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const clientWheel = readdirSync(wheels).find((f) => f === `axlab-${version}-py3-none-any.whl`);
if (!clientWheel) throw new Error(`axlab-${version}-py3-none-any.whl 이 ${wheels} 에 없어요 — node scripts/build-server-bundle.mjs 먼저`);
if (!readdirSync(wheels).some((f) => f.startsWith(`axlab_server-${version}-`))) throw new Error(`axlab_server-${version} wheel 이 ${wheels} 에 없어요`);

const work = mkdtempSync(join(tmpdir(), 'axlab-e2e-'));
const dirs = Object.fromEntries(['data', 'uv-cache-server', 'uv-cache-student', 'axlab-home', 'uv-bin', 'student-home'].map((d) => [d, join(work, d)]));
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });

// 서버 포트: 기본 실습 포트 범위(PORT+100~PORT+999)가 65535 를 넘지 않게 20000~59999 에서 빈 포트(아무 빈 포트는 6만대가 나와 서버가 시작을 거절한다)
function freePort(tries = 50) {
  return new Promise((res, rej) => {
    const port = 20000 + Math.floor(Math.random() * 40000);
    const s = createServer();
    s.once('error', (e) => (tries > 1 ? freePort(tries - 1).then(res, rej) : rej(e)));
    s.listen(port, '127.0.0.1', () => s.close(() => res(port)));
  });
}

const procs = [];
function start(name, cmd, args, env) {
  log(`${name}: $ ${cmd} ${args.join(' ')}`);
  const child = spawn(cmd, args, { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWin, windowsHide: true });
  const p = { name, child, out: '' };
  child.stdout.on('data', (b) => (p.out += b.toString('utf8')));
  child.stderr.on('data', (b) => (p.out += b.toString('utf8')));
  child.on('error', (e) => (p.out += `\n[spawn error] ${e.message}\n`));
  procs.push(p);
  return p;
}

async function stop(p) {
  const { child } = p;
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise((r) => child.once('exit', r));
  if (isWin) {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // 이미 끝남
    }
  }
  await Promise.race([exited, sleep(10_000)]);
  if (!isWin && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // 이미 끝남
    }
  }
}

async function waitFor(what, p, test, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const v = await test();
    if (v) return v;
    if (p && (p.child.exitCode !== null || p.child.signalCode !== null)) throw new Error(`${what}: ${p.name} 가 먼저 끝남(${p.child.exitCode ?? p.child.signalCode})`);
    if (Date.now() - t0 > timeoutMs) throw new Error(`${what}: ${Math.round(timeoutMs / 1000)}초 안에 안 됨`);
    await sleep(500);
  }
}

async function get(url) {
  try {
    const r = await fetch(url, { redirect: 'manual' });
    return { status: r.status, body: await r.text() };
  } catch {
    return null;
  }
}

// uv·uvx 가 든 PATH 폴더를 뺀다("uv 없는 새 PC")
function pathWithoutUv(pathValue) {
  const exe = isWin ? ['uv.exe', 'uvx.exe'] : ['uv', 'uvx'];
  return pathValue
    .split(delimiter)
    .filter((d) => d && !exe.some((e) => existsSync(join(d, e))))
    .join(delimiter);
}

let failed = false;
try {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  // ── 1. 강사 한 줄 ──
  const serverEnv = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    AXLAB_DATA_DIR: dirs.data,
    UV_CACHE_DIR: dirs['uv-cache-server'],
    PYTHONIOENCODING: 'utf-8',
  };
  for (const k of Object.keys(serverEnv)) if (k.startsWith('AXLAB_') && k !== 'AXLAB_DATA_DIR') delete serverEnv[k];
  const server = start('server', 'uvx', ['--python', PY, '--find-links', wheels, `axlab[server]==${version}`], serverEnv);

  // ── 2. 서버 응답 ──
  const ver = await waitFor('서버 /api/version', server, async () => {
    const r = await get(`${base}/api/version`);
    return r?.status === 200 ? JSON.parse(r.body) : null;
  }, 600_000);
  if (ver.version !== version) throw new Error(`/api/version ${JSON.stringify(ver)} ≠ ${version}`);
  log(`서버 기동: ${JSON.stringify(ver)}`);
  const setup = await get(`${base}/setup`);
  if (setup?.status !== 200) throw new Error(`/setup ${setup?.status}`);
  const sh = await get(`${base}/join`);
  if (sh?.status !== 200 || !sh.body.includes(`server='${base}'`) || !sh.body.includes(`version='${version}'`)) throw new Error(`/join ${sh?.status}`);
  const ps1 = await get(`${base}/join.ps1`);
  if (ps1?.status !== 200 || !ps1.body.includes(`$server = '${base}'`) || !ps1.body.includes(`$version = '${version}'`)) throw new Error(`/join.ps1 ${ps1?.status}`);
  await waitFor('배너(첫 설정·수강생 한 줄)', server, async () => server.out.includes('★ 첫 설정') && server.out.includes(`curl -fsSL ${base}/join | sh`), 15_000);
  log('/api/version · /setup 200 · /join · /join.ps1 · 배너 확인');

  // ── 3. 수강생 한 줄 ──
  const studentEnv = {
    ...process.env,
    AXLAB_CLIENT_SPEC: `axlab[client] @ ${pathToFileURL(join(wheels, clientWheel)).href}`,
    AXLAB_HOME: dirs['axlab-home'],
    UV_CACHE_DIR: dirs['uv-cache-student'],
    BROWSER: 'axlab-ci-no-browser',
    PYTHONIOENCODING: 'utf-8',
  };
  for (const k of ['AXLAB_IDE', 'AXLAB_DATA_DIR', 'PORT', 'HOST']) delete studentEnv[k];
  if (!keepUv) {
    const pathKey = Object.keys(studentEnv).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    studentEnv[pathKey] = pathWithoutUv(studentEnv[pathKey] ?? '');
    Object.assign(studentEnv, { UV_INSTALL_DIR: dirs['uv-bin'], UV_NO_MODIFY_PATH: '1' });
    delete studentEnv.XDG_BIN_HOME;
    // POSIX: 빈 HOME — 스크립트는 ~/.local/bin/uvx 도 찾으므로 개발 PC 의 uv 가 끼지 않게(Windows 는 USERPROFILE 을 바꾸면 다른 것이 깨져 그대로)
    if (!isWin) studentEnv.HOME = dirs['student-home'];
    log(`uv 없는 PC 로 시험(PATH 에서 uv 폴더 제외, UV_INSTALL_DIR=${dirs['uv-bin']})`);
  }
  const student = isWin
    ? start('student', 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm '${base}/join.ps1' | iex`], studentEnv)
    : start('student', 'sh', ['-c', `curl -fsSL '${base}/join' | sh`], studentEnv);

  const pairUrl = await waitFor('수강생 자리 등록', student, async () => /(http:\/\/127\.0\.0\.1:\d+\/pair\?code=[A-Za-z0-9%-]+)/.exec(student.out)?.[1], 900_000);
  if (!/자리 \S+ 를 \S+ 에 등록했어요/.test(student.out)) throw new Error('등록 문구가 없음');
  log(`자리 등록 · 페어 주소 ${pairUrl.replace(/code=.*/, 'code=…')}`);
  await waitFor('터널 연결', student, async () => student.out.includes('강사 서버와 실습 연결이 됐어요.'), 120_000);
  log('터널 연결 확인');
  const pair = await get(pairUrl);
  // 로그인 전이라 로그인 화면으로 보낸다(307) — 서버가 이 페어 주소를 받는지만 본다
  if (!pair || pair.status >= 400) throw new Error(`페어 주소 GET ${pair?.status}`);
  const cfgFile = join(dirs['axlab-home'], 'client.json');
  if (!existsSync(cfgFile)) throw new Error('client.json 이 없음');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  if (cfg.server !== base || !cfg.lab_id) throw new Error(`client.json 내용이 다름(server=${cfg.server})`);
  if (!keepUv && !readdirSync(dirs['uv-bin']).some((f) => /^uvx(\.exe)?$/.test(f))) throw new Error('스크립트가 uv 를 UV_INSTALL_DIR 에 설치하지 않음');
  if (/터널 연결 (거절|실패)/.test(student.out)) log('(참고) 연결 전 재시도 경고가 있었음 — 위 출력 참고');
  log('통과: 강사 한 줄 → 서버 → 수강생 한 줄 → 자리 등록 · 터널 연결');
} catch (e) {
  failed = true;
  console.error(`[e2e] 실패: ${e.message}`);
} finally {
  for (const p of procs.reverse()) await stop(p);
  if (failed || process.env.AXLAB_E2E_VERBOSE) {
    // 토큰은 출력에 없다(client·서버 모두 찍지 않음). 설정 코드는 이 임시 서버의 것.
    for (const p of procs) console.log(`\n───── ${p.name} 출력 ─────\n${p.out}`);
  }
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch (e) {
    log(`(참고) 임시 폴더를 다 지우지 못함: ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
