// 강사 한 줄 설치(`uvx "axlab[server]==<버전>"`)용 서버 번들과 wheel 을 만든다.
//
//   node scripts/build-server-bundle.mjs            # 이 PC 의 OS·아키텍처용 번들 → 기동 시험 → wheel
//   node scripts/build-server-bundle.mjs --no-wheel # 번들과 기동 시험만
//   node scripts/build-server-bundle.mjs --no-smoke # 기동 시험 건너뛰기
//   node scripts/build-server-bundle.mjs --help     # 사용법만 보이고 끝(빌드 안 함)
//
// 결과(dist/wheels/):
//   axlab_server-<버전>-py3-none-<플랫폼 태그>.whl   서버 번들(이 플랫폼용)
//   axlab-<버전>-py3-none-any.whl · axlab-<버전>.tar.gz   실행기·client(모든 플랫폼 공통)
//
// 번들(cli/python-server/src/axlab_server/bundle/):
//   server.mjs        server.ts(+ src/server/*, socket.io·better-auth·drizzle 등)를 esbuild 로 묶은 것. next·better-sqlite3 는 node_modules 에서
//   .next/            Next standalone 빌드(+ .next/static)
//   node_modules/     standalone 이 추적한 패키지만, 평평하게(wheel·zip 은 심볼릭 링크를 못 담는다 — pnpm 의 .pnpm 링크를 풀어 옮김)
//   public/ drizzle/  정적 파일(pdf.js 포함)·마이그레이션
//   platform.json     {platform, node, version}
//
// OS별 파일은 better-sqlite3 네이티브 모듈 하나(N-API — Node 주 버전과 무관, 패키지에 OS별 prebuilds 동봉). sharp(next/image)는 넣지 않는다.
// 다른 플랫폼 wheel 은 그 플랫폼에서 이 스크립트를 돌려 만든다(CI 행렬: macOS arm64·x64, Linux x64·arm64 glibc, Windows x64) — 기동 시험이
// 그 플랫폼의 Node 로 돌아야 하기 때문. 다른 플랫폼용 번들을 여기서 만들지 않는다.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `사용법: node scripts/build-server-bundle.mjs [옵션]

이 PC 의 OS·아키텍처용 서버 번들을 만들고 기동 시험 뒤 wheel 을 dist/wheels/ 에 만든다.

옵션:
  --no-wheel  번들과 기동 시험만(wheel 을 만들지 않음)
  --no-smoke  기동 시험 건너뛰기
  -h, --help  이 사용법을 보이고 끝`;
const KNOWN_ARGS = new Set(['--no-wheel', '--no-smoke']);
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const unknownArgs = argv.filter((a) => !KNOWN_ARGS.has(a));
if (unknownArgs.length) {
  console.error(`[bundle] 오류: 모르는 옵션 ${unknownArgs.join(' ')}\n\n${USAGE}`);
  process.exit(2);
}
const args = new Set(argv);
const PLATFORM_TAGS = {
  'darwin-arm64': 'macosx_13_0_arm64',
  'darwin-x64': 'macosx_13_0_x86_64',
  'linux-x64': 'manylinux_2_28_x86_64',
  'linux-arm64': 'manylinux_2_28_aarch64',
  'win32-x64': 'win_amd64',
};

const log = (m) => console.log(`[bundle] ${m}`);
const die = (m) => {
  console.error(`[bundle] 오류: ${m}`);
  process.exit(1);
};

const platform = `${process.platform}-${process.arch}`;
const tag = PLATFORM_TAGS[platform];
if (!tag) die(`지원하지 않는 플랫폼 ${platform} (${Object.keys(PLATFORM_TAGS).join(', ')})`);
if (process.platform === 'linux' && process.report?.getReport().header.glibcVersionRuntime === undefined) die('Linux 는 glibc 만(musl 미지원)');

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
// Node 런타임 버전은 한 곳: cli/python/pyproject.toml 의 server extra(nodejs-wheel-binaries==X)
const pyproject = readFileSync(join(root, 'cli', 'python', 'pyproject.toml'), 'utf8');
const nodeVersion = /"nodejs-wheel-binaries==(\d+\.\d+\.\d+)"/.exec(pyproject)?.[1] ?? die('pyproject 에 nodejs-wheel-binaries 고정 버전이 없어요');
const hostMajor = Number(process.versions.node.split('.')[0]);
if (![22, 24].includes(hostMajor)) die(`빌드는 Node 22·24 에서(지금 ${process.versions.node}) — package.json engines`);

const out = join(root, 'cli', 'python-server', 'src', 'axlab_server', 'bundle');
const standalone = join(root, '.next', 'standalone');

function run(cmd, argv, opts = {}) {
  log(`$ ${cmd} ${argv.join(' ')}`);
  execFileSync(cmd, argv, { stdio: 'inherit', cwd: root, ...opts });
}

// ── 1. Next standalone 빌드 ──────────────────────────────────────────────────
rmSync(standalone, { recursive: true, force: true });
run(process.execPath, ['scripts/copy-pdfjs.mjs']);
run(process.execPath, [join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], {
  env: { ...process.env, AXLAB_STANDALONE: '1', NEXT_TELEMETRY_DISABLED: '1' },
});
if (!existsSync(join(standalone, '.next'))) die('standalone 출력이 없어요(.next/standalone)');

// ── 2. 번들 폴더 ──────────────────────────────────────────────────────────────
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(standalone, '.next'), join(out, '.next'), { recursive: true });
cpSync(join(root, '.next', 'static'), join(out, '.next', 'static'), { recursive: true });
cpSync(join(root, 'public'), join(out, 'public'), { recursive: true });
cpSync(join(root, 'drizzle'), join(out, 'drizzle'), { recursive: true });
// 라이선스·고지(앱의 "오픈소스 라이선스" 화면이 AXLAB_APP_ROOT 에서 읽는다)·처음 실행 때 만들 axlab.yaml 예시
for (const f of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'axlab.example.yaml']) cpSync(join(root, f), join(out, f));
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'axlab-server-bundle', version, private: true }, null, 2) + '\n');

// node_modules: pnpm 의 .pnpm/<id>/node_modules/<이름>(실제 폴더)을 평평한 node_modules/<이름>으로. 같은 이름 두 버전이면 멈춘다.
function hoist() {
  const pnpm = join(standalone, 'node_modules', '.pnpm');
  const dest = join(out, 'node_modules');
  const placed = new Map();
  const place = (name, src) => {
    const real = realpathSync(src);
    const prev = placed.get(name);
    if (prev && prev !== real) die(`같은 패키지 두 버전: ${name} (${prev} · ${real}) — 평평하게 담을 수 없어요`);
    if (prev) return;
    placed.set(name, real);
    cpSync(real, join(dest, name), { recursive: true, dereference: true, verbatimSymlinks: false });
  };
  for (const id of readdirSync(pnpm)) {
    if (id === 'node_modules') continue;
    const nm = join(pnpm, id, 'node_modules');
    for (const entry of readdirSync(nm)) {
      const scoped = entry.startsWith('@') ? readdirSync(join(nm, entry)).map((n) => `${entry}/${n}`) : [entry];
      for (const name of scoped) {
        // 이 id 의 자기 패키지(실제 폴더)만 — 링크(의존성)는 그 패키지의 id 에서 옮긴다
        if (!lstatSync(join(nm, name)).isSymbolicLink()) place(name, join(nm, name));
      }
    }
  }
  // .pnpm 밖에 실제 폴더로 놓인 패키지(드묾)
  for (const entry of readdirSync(join(standalone, 'node_modules'))) {
    if (entry === '.pnpm') continue;
    const p = join(standalone, 'node_modules', entry);
    if (!lstatSync(p).isSymbolicLink() && !placed.has(entry)) place(entry, p);
  }
  return placed;
}
const hoisted = hoist();
log(`node_modules: ${hoisted.size} 패키지`);

// Next 16(Turbopack)은 서버 외부 패키지(better-sqlite3 등)를 require("<이름>-<해시>") 로 부르고, standalone 의
// .next/node_modules/<이름>-<해시> 를 .pnpm 의 실제 패키지로 잇는 심볼릭 링크로 둔다. wheel 은 링크를 못 담으니
// 같은 자리에 원래 이름을 다시 내보내는 작은 패키지를 둔다 — require 는 위로 올라가 평평한 node_modules/<이름> 을 찾는다.
function replaceExternalAliases() {
  const links = join(standalone, '.next', 'node_modules');
  if (!existsSync(links)) return 0;
  let n = 0;
  for (const entry of readdirSync(links)) {
    const aliases = entry.startsWith('@') ? readdirSync(join(links, entry)).map((a) => `${entry}/${a}`) : [entry];
    for (const alias of aliases) {
      const src = join(links, alias);
      if (!lstatSync(src).isSymbolicLink()) continue;
      const name = JSON.parse(readFileSync(join(realpathSync(src), 'package.json'), 'utf8')).name;
      if (!hoisted.has(name)) die(`외부 패키지 별칭 ${alias} → ${name} 이 번들 node_modules 에 없어요`);
      const dest = join(out, '.next', 'node_modules', alias);
      rmSync(dest, { recursive: true, force: true });
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, 'package.json'), JSON.stringify({ name: alias, private: true, main: 'index.js' }) + '\n');
      writeFileSync(join(dest, 'index.js'), `module.exports = require(${JSON.stringify(name)});\n`);
      n++;
    }
  }
  return n;
}
log(`외부 패키지 별칭: ${replaceExternalAliases()}개`);
for (const p of walk(out)) if (lstatSync(p).isSymbolicLink()) die(`번들에 심볼릭 링크가 남았어요: ${p}`);

// better-sqlite3: 이 플랫폼 prebuild 하나만(standalone 이 추적한 것과 같은 파일)
const bsq = join(out, 'node_modules', 'better-sqlite3');
const prebuilds = join(bsq, 'prebuilds');
const want = `${platform}.node`;
if (!existsSync(join(root, 'node_modules', 'better-sqlite3', 'prebuilds', want))) die(`better-sqlite3 에 ${want} prebuild 가 없어요`);
rmSync(prebuilds, { recursive: true, force: true });
mkdirSync(prebuilds);
cpSync(join(root, 'node_modules', 'better-sqlite3', 'prebuilds', want), join(prebuilds, want));
for (const d of ['src', 'deps', 'build']) rmSync(join(bsq, d), { recursive: true, force: true }); // 소스·빌드 산출물은 실행에 필요 없다

// 실행에 필요 없는 것: typescript(next.config.ts 를 다시 읽지 않는다 — 설정은 required-server-files.json), 빈 소스맵, Next 기본 SVG(코드에서 안 씀 — 아래 확인)
rmSync(join(out, 'node_modules', 'typescript'), { recursive: true, force: true });
let emptyMaps = 0;
for (const p of [...walk(join(out, '.next'))].filter((p) => p.endsWith('.map'))) {
  try {
    const m = JSON.parse(readFileSync(p, 'utf8'));
    if (!m.mappings && !(m.sections ?? []).length) {
      rmSync(p);
      emptyMaps++;
    }
  } catch {
    // 읽을 수 없는 맵은 둔다
  }
}
log(`정리: typescript · 빈 소스맵 ${emptyMaps}개`);

// 빌드한 PC 의 절대 경로(사용자 이름)를 번들에 남기지 않는다: required-server-files.json 의 경로를 번들 기준 상대로.
// 실행 때 scripts/server-bundle-env.ts 가 번들 위치로 다시 풀어 Next 에 넘긴다.
const rsfPath = join(out, '.next', 'required-server-files.json');
const relPath = (v) => (v === root ? '.' : v.startsWith(root + sep) ? v.slice(root.length + 1).split(sep).join('/') : v);
const relDeep = (o) => (typeof o === 'string' ? relPath(o) : Array.isArray(o) ? o.map(relDeep) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, relDeep(v)])) : o);
writeFileSync(rsfPath, JSON.stringify(relDeep(JSON.parse(readFileSync(rsfPath, 'utf8')))));

// ── 3. server.mjs ────────────────────────────────────────────────────────────
const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: [join(root, 'scripts', 'server-bundle-entry.ts')],
  outfile: join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  tsconfig: join(root, 'tsconfig.json'),
  // next 는 standalone 의 것(빌드와 같은 버전), better-sqlite3 는 네이티브, ws 의 선택 네이티브 가속은 없음
  external: ['next', 'next/*', 'react', 'react-dom', 'better-sqlite3', 'bufferutil', 'utf-8-validate'],
  // 묶인 CommonJS 패키지가 require·__dirname 을 쓴다
  banner: {
    js: "import { createRequire as __axlabCreateRequire } from 'node:module'; import { fileURLToPath as __axlabFileURLToPath } from 'node:url'; import { dirname as __axlabDirname } from 'node:path'; const require = __axlabCreateRequire(import.meta.url); const __filename = __axlabFileURLToPath(import.meta.url); const __dirname = __axlabDirname(__filename);",
  },
  legalComments: 'none',
  logLevel: 'warning',
});
writeFileSync(join(out, 'platform.json'), JSON.stringify({ platform, tag, node: nodeVersion, version }, null, 2) + '\n');
// 남은 절대 경로(빌드 PC 의 레포 위치·홈 폴더)가 없어야 한다
const home = process.env.HOME || process.env.USERPROFILE || '';
for (const p of walk(out)) {
  if (!lstatSync(p).isFile() || lstatSync(p).size > 64 * 1024 * 1024) continue;
  const text = readFileSync(p, 'latin1');
  if (text.includes(root) || (home.length > 3 && text.includes(home + sep))) die(`번들에 빌드 PC 경로가 남았어요: ${p}`);
}
log(`번들 → ${out}`);

// ── 4. 기동 시험: 고정 Node(nodejs-wheel-binaries)로 빈 데이터 폴더에서 → /setup 200 · /join 에 이 버전 ─────────────
// 서버 포트: 기본 실습 포트 범위(PORT+100~PORT+999)가 65535 를 넘지 않게 20000~59999 에서 빈 포트(아무 빈 포트는 6만대가 나와 서버가 시작을 거절한다)
function freePort(tries = 50) {
  return new Promise((res, rej) => {
    const port = 20000 + Math.floor(Math.random() * 40000);
    const s = createServer();
    s.once('error', (e) => (tries > 1 ? freePort(tries - 1).then(res, rej) : rej(e)));
    s.listen(port, '127.0.0.1', () => s.close(() => res(port)));
  });
}

function pinnedNode() {
  const code = 'import nodejs_wheel, os; r = os.path.dirname(nodejs_wheel.__file__); print(os.path.join(r, "node.exe") if os.name == "nt" else os.path.join(r, "bin", "node"))';
  return execFileSync('uv', ['run', '--no-project', '--with', `nodejs-wheel-binaries==${nodeVersion}`, 'python', '-c', code], { encoding: 'utf8' }).trim();
}

async function smoke() {
  const node = pinnedNode();
  const v = execFileSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
  if (v !== nodeVersion) die(`고정 Node 버전이 다름: ${v} ≠ ${nodeVersion}`);
  const data = mkdtempSync(join(tmpdir(), 'axlab-smoke-'));
  const port = await freePort();
  log(`기동 시험: Node ${v}, 데이터 ${data}, 포트 ${port}`);
  // 환경은 최소로(개발 PC 의 AXLAB_* 가 끼지 않게)
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PORT: String(port), HOST: '127.0.0.1', AXLAB_DATA_DIR: data, NEXT_TELEMETRY_DISABLED: '1' };
  if (process.platform === 'win32') Object.assign(env, { SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE, TEMP: process.env.TEMP });
  // 번들과 상관없는 폴더(데이터 폴더)에서 실행 — 번들이 cwd·빌드 PC 경로에 기대지 않는지
  const child = spawn(node, [join(out, 'server.mjs')], { env, cwd: data, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (b) => (output += b));
  child.stderr.on('data', (b) => (output += b));
  const exited = new Promise((r) => child.once('exit', r));
  try {
    const t0 = Date.now();
    // 배너 끝(수강생 한 줄)까지 — 빈 데이터 폴더라 첫 설정 안내(설정 코드)도 있어야 한다(server.ts listen 콜백)
    while (!output.includes('/join | sh')) {
      if (child.exitCode !== null) throw new Error(`서버가 끝남(${child.exitCode})`);
      if (Date.now() - t0 > 60_000) throw new Error('60초 안에 배너가 안 나옴');
      await new Promise((r) => setTimeout(r, 200));
    }
    const base = `http://127.0.0.1:${port}`;
    const setup = await fetch(`${base}/setup`);
    if (setup.status !== 200) throw new Error(`/setup ${setup.status}`);
    const join_ = await fetch(`${base}/join`);
    const body = await join_.text();
    if (join_.status !== 200 || !body.includes(`version='${version}'`) || !body.includes(`server='${base}'`)) throw new Error(`/join ${join_.status}`);
    const ver = await (await fetch(`${base}/api/version`)).json();
    if (ver.version !== version) throw new Error(`/api/version ${JSON.stringify(ver)}`);
    if (!output.includes(`curl -fsSL `) || !output.includes('/join | sh')) throw new Error('배너에 수강생 한 줄 명령이 없음');
    // 배너의 첫 설정 링크 http://localhost:<포트>/setup#code=<설정 코드> (코드는 어디서 열든 필요 — 2026-11-08)
    if (!output.includes('★ 첫 설정') || !/\/setup#code=[A-Za-z0-9_-]+/.test(output)) throw new Error('배너에 첫 설정 링크(설정 코드)가 없음');
    log('기동 시험 통과: 배너(설정 코드·수강생 한 줄) · /setup 200 · /join · /api/version');
  } catch (e) {
    console.error(output);
    die(`기동 시험 실패: ${e.message}`);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(data, { recursive: true, force: true });
  }
}
if (!args.has('--no-smoke')) await smoke();

// ── 5. wheel ─────────────────────────────────────────────────────────────────
if (!args.has('--no-wheel')) {
  const dist = join(root, 'dist', 'wheels');
  mkdirSync(dist, { recursive: true });
  run('uv', ['build', '--wheel', '--out-dir', dist], { cwd: join(root, 'cli', 'python-server'), env: { ...process.env, AXLAB_SERVER_PLATFORM_TAG: tag } });
  run('uv', ['build', '--out-dir', dist], { cwd: join(root, 'cli', 'python') });
  for (const f of readdirSync(dist).filter((f) => f.includes(version))) log(`→ dist/wheels/${f}`);
}

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    yield p;
    if (e.isDirectory()) yield* walk(p);
  }
}
