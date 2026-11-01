import { afterEach, beforeEach, expect, test } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GET as joinSh } from '@/app/join/route';
import { GET as joinPs1 } from '@/app/join.ps1/route';
import { CLIENT_PYTHON, joinScriptPs1, joinScriptSh, joinServerAddress, safeHostPort, UV_MIN_VERSION, UV_VERSION } from '@/server/join-script';
import { APP_VERSION } from '@/server/version';
import constraints from '@/server/client-constraints.json';
import { SEAT_REMOTE_ACCESS_NOTICE } from '@/lib/seats';

// 수강생 한 줄 설치 스크립트: 서버 주소·고정 버전·고정 의존성 목록을 박고, 요청 Host 로 셸·PowerShell 코드를 끼워 넣을 수 없어야 한다.

const ENV_KEYS = ['AXLAB_PUBLIC_URL', 'AXLAB_TRUST_PROXY'] as const;
const saved: Record<string, string | undefined> = {};
const tmp: string[] = [];
beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

const req = (host: string | null, extra: Record<string, string> = {}) => {
  const headers = new Headers(extra);
  if (host !== null) headers.set('host', host);
  return { headers, url: 'http://ignored/join' } as unknown as Request;
};

const HOSTILE = [
  "evil.com'; rm -rf ~; '",
  'a.com$(id)',
  'a.com`id`',
  'a.com:3000"',
  'a.com;id',
  'a.com|sh',
  'a.com&calc',
  'a com',
  'a.com\nid',
  'a.com\r\nx: y',
  '[::1]:3000',
  'user@a.com',
  'a.com/x',
  'a.com:0',
  'a.com:65536',
  'a.com:03000',
  'a.com:',
  '-a.com',
  'a-.com',
  'a..com',
  '.a.com',
  "a.com'@",
  '$env:USERPROFILE',
  'a'.repeat(64) + '.com',
  '',
];

test('safeHostPort: 호스트 이름·IPv4 + 포트만, 소문자로', () => {
  expect(safeHostPort('192.168.0.10:3000')).toBe('192.168.0.10:3000');
  expect(safeHostPort('Teacher-PC.local')).toBe('teacher-pc.local');
  expect(safeHostPort('localhost:65535')).toBe('localhost:65535');
  for (const h of HOSTILE) expect(safeHostPort(h), JSON.stringify(h)).toBeNull();
  expect(safeHostPort(null)).toBeNull();
});

test('joinServerAddress: AXLAB_PUBLIC_URL 이 있으면 그 출처, 잘못됐으면 요청 Host, https 는 믿는 프록시의 x-forwarded-proto 만', () => {
  expect(joinServerAddress({ host: '10.0.0.5:3000', env: {} })).toBe('http://10.0.0.5:3000');
  expect(joinServerAddress({ host: '10.0.0.5:3000', env: { AXLAB_PUBLIC_URL: 'https://lms.example.com/x' } })).toBe('https://lms.example.com');
  expect(joinServerAddress({ host: '10.0.0.5:3000', env: { AXLAB_PUBLIC_URL: 'not a url' } })).toBe('http://10.0.0.5:3000');
  expect(joinServerAddress({ host: '10.0.0.5:3000', env: { AXLAB_PUBLIC_URL: "https://a.com'x" } })).toBe('http://10.0.0.5:3000');
  expect(joinServerAddress({ host: '10.0.0.5:3000', env: { AXLAB_PUBLIC_URL: 'ftp://a.com' } })).toBe('http://10.0.0.5:3000');
  expect(joinServerAddress({ host: 'lms.example.com', forwardedProto: 'https', env: {} })).toBe('http://lms.example.com');
  expect(joinServerAddress({ host: 'lms.example.com', forwardedProto: 'https', env: { AXLAB_TRUST_PROXY: 'true' } })).toBe('https://lms.example.com');
  for (const h of HOSTILE) expect(joinServerAddress({ host: h, env: {} }), JSON.stringify(h)).toBeNull();
});

test('/join·/join.ps1: text/plain utf-8 · 캐시 금지 · 서버 주소·서버 버전·uv 버전·고정 목록 포함', async () => {
  for (const [get, kind] of [[joinSh, 'sh'], [joinPs1, 'ps1']] as const) {
    const res = get(req('192.168.0.10:3000'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const body = await res.text();
    expect(body).toContain("'http://192.168.0.10:3000'");
    expect(body).toContain(`'${APP_VERSION}'`);
    expect(body).toContain(`astral.sh/uv/$${kind === 'sh' ? 'uv_version' : 'uvVersion'}/install.${kind}`);
    expect(body).toContain(`'${UV_VERSION}'`);
    expect(body).toContain('axlab[client]==$version');
    for (const l of constraints.lines) expect(body).toContain(`\n${l}\n`);
    // 착석 고지(강사·보조강사가 실습 환경을 열 수 있음)를 연결 전에 한 줄로
    expect(body).toContain(kind === 'sh' ? `echo '${SEAT_REMOTE_ACCESS_NOTICE}'` : `Write-Host '${SEAT_REMOTE_ACCESS_NOTICE}'`);
  }
});

test('/join·/join.ps1: 허용 모양이 아닌 Host(인젝션 시도 포함)·Host 없음 → 400, 그 값은 응답에 나오지 않는다', async () => {
  for (const h of [...HOSTILE.filter((x) => !/[\r\n]/.test(x)), null]) {
    for (const get of [joinSh, joinPs1]) {
      const res = get(req(h));
      expect(res.status, JSON.stringify(h)).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = await res.text();
      if (h) expect(body).not.toContain(h);
    }
  }
});

test('/join: AXLAB_PUBLIC_URL 이 있으면 Host 가 무엇이든(위조돼도) 공개 주소를 박는다', async () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  const body = await joinSh(req("evil.com'; id; '")).text();
  expect(body).toContain("server='https://lms.example.com'");
  expect(body).not.toContain('evil');
});

test('스크립트 생성기는 허용 모양이 아닌 주소·버전을 박지 않는다(이중 방어)', () => {
  expect(() => joinScriptSh("http://a.com'")).toThrow();
  expect(() => joinScriptPs1('http://a.com/$(id)')).toThrow();
  expect(() => joinScriptSh('http://a.com', "1.0.0'")).toThrow();
});

// curl … | sh 와 같이 표준 입력으로 실제 sh 에 흘려 넣고, PATH 의 가짜 uvx 가 받은 인자·고정 목록을 확인한다
function runSh(script: string, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axlab-join-'));
  tmp.push(dir);
  const out = join(dir, 'out');
  writeFileSync(
    join(dir, 'uvx'),
    `#!/bin/sh\nif [ "$1" = --version ]; then echo "uvx ${UV_VERSION} (stub)"; exit 0; fi\nfor a in "$@"; do printf '%s\\n' "$a" >> "${out}"; done\nprev=''\nfor a in "$@"; do if [ "$prev" = --constraints ]; then cp "$a" "${out}.constraints"; echo "$a" > "${out}.path"; fi; prev="$a"; done\n`,
  );
  chmodSync(join(dir, 'uvx'), 0o755);
  const r = spawnSync('/bin/sh', [], { input: script, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, ...env } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' });
  const args = existsSync(out) ? readFileSync(out, 'utf8').trimEnd().split('\n') : [];
  const cons = existsSync(`${out}.constraints`) ? readFileSync(`${out}.constraints`, 'utf8') : '';
  const consPath = existsSync(`${out}.path`) ? readFileSync(`${out}.path`, 'utf8').trim() : '';
  return { r, args, cons, consPath };
}

test('sh 스크립트 실행: 문법 검사 통과 · uvx --python >=3.11,<3.15 --constraints <고정 목록> --from "axlab[client]==<서버 버전>" axlab join <서버> · 고정 목록 파일은 끝나면 지움', () => {
  const script = joinScriptSh('http://192.168.0.10:3000');
  execFileSync('/bin/sh', ['-n'], { input: script });
  const { r, args, cons, consPath } = runSh(script);
  expect(r.status, r.stderr).toBe(0);
  expect(args).toEqual(['--python', '>=3.11,<3.15', '--constraints', consPath, '--from', `axlab[client]==${APP_VERSION}`, 'axlab', 'join', 'http://192.168.0.10:3000']);
  expect(cons).toBe(constraints.lines.join('\n') + '\n');
  expect(existsSync(consPath)).toBe(false);
});

test('sh 스크립트: AXLAB_CLIENT_SPEC(개발 전용)이면 그 spec 으로', () => {
  const { r, args } = runSh(joinScriptSh('http://127.0.0.1:3000'), { AXLAB_CLIENT_SPEC: 'axlab[client] @ file:///tmp/axlab.whl' });
  expect(r.status, r.stderr).toBe(0);
  expect(args.slice(4, 6)).toEqual(['--from', 'axlab[client] @ file:///tmp/axlab.whl']);
});

test('sh 스크립트: AXLAB_IDE 로 IDE 를 고른다(같은 고정 설치 그대로 — 문서의 VS Code·code-server 명령), 모르는 값은 멈춤', () => {
  const ok = runSh(joinScriptSh('http://127.0.0.1:3000'), { AXLAB_IDE: 'vscode' });
  expect(ok.r.status, ok.r.stderr).toBe(0);
  expect(ok.args.slice(-4)).toEqual(['join', 'http://127.0.0.1:3000', '--ide', 'vscode']);
  expect(ok.args.slice(0, 2)).toEqual(['--python', '>=3.11,<3.15']);
  const bad = runSh(joinScriptSh('http://127.0.0.1:3000'), { AXLAB_IDE: 'vscode; rm -rf ~' });
  expect(bad.r.status).not.toBe(0);
  expect(bad.args).toEqual([]);
  expect(bad.r.stderr).toContain('AXLAB_IDE');
});

test('ps1 스크립트: $env:AXLAB_IDE 도 같은 세 값만', () => {
  const s = joinScriptPs1('http://192.168.0.10:3000');
  expect(s).toContain("if ($env:AXLAB_IDE -cnotin @('jupyter', 'vscode', 'code-server'))");
  expect(s).toContain('& $uvx --python $python --constraints $constraints --from $spec axlab join $server @ide');
});

test('sh 스크립트: uvx 가 실패하면 그 종료 코드로 끝난다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axlab-join-'));
  tmp.push(dir);
  writeFileSync(join(dir, 'uvx'), `#!/bin/sh\n[ "$1" = --version ] && { echo "uvx ${UV_VERSION}"; exit 0; }\nexit 2\n`);
  chmodSync(join(dir, 'uvx'), 0o755);
  const r = spawnSync('/bin/sh', [], { input: joinScriptSh('http://127.0.0.1:3000'), env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' });
  expect(r.status).toBe(2);
});

test('ps1 스크립트: 주소·버전은 작은따옴표 문자열에만, 고정 목록은 리터럴 here-string, exit 없음(iex 창을 닫지 않게)', () => {
  const s = joinScriptPs1('http://192.168.0.10:3000');
  expect(s).toContain("$server = 'http://192.168.0.10:3000'");
  expect(s).toContain(`$version = '${APP_VERSION}'`);
  expect(s).toContain("@'\n" + constraints.lines.join('\n') + "\n'@");
  expect(s).not.toMatch(/\bexit\b/);
  expect(s).toContain("& $uvx --python $python --constraints $constraints --from $spec axlab join $server @ide");
  expect(s).toContain("$python = '>=3.11,<3.15'");
  // here-string 은 한 번만 열고 닫는다(고정 목록 안에 끝 표시가 끼지 않음)
  expect(s.split("\n'@").length).toBe(2);
});

test('client Python 범위는 고정 목록이 덮는 버전까지(위 한계 있음) — 새 uv 가 아직 휠이 없는 Python 을 고르지 않게', () => {
  expect(CLIENT_PYTHON).toMatch(/^>=3\.11,<3\.\d+$/);
  const upper = Number(CLIENT_PYTHON.split('<3.')[1]);
  // 고정 목록의 환경 표시가 이 범위 밖 Python 을 따로 다루지 않는다(예: python_full_version >= '3.15')
  for (const l of constraints.lines) {
    const m = /python_full_version >= '3\.(\d+)/.exec(l);
    if (m) expect(Number(m[1])).toBeLessThan(upper);
  }
  expect(joinScriptSh('http://a.com')).toContain(`--python '${CLIENT_PYTHON}'`);
  expect(joinScriptPs1('http://a.com')).toContain(`$python = '${CLIENT_PYTHON}'`);
});

// 오래된 uv(고정 설치 프로그램의 하한보다 낮음)가 PATH 에 있으면 모르는 옵션으로 실패하지 않고 고정 버전을 사용자 폴더에 설치해 그것을 쓴다.
// curl 은 가짜(설치 프로그램 대신 $HOME/.local/bin/uvx 를 만드는 스크립트를 내놓음) — 네트워크 없음
test('sh 스크립트: PATH 의 uv 가 하한보다 오래되면 고정 버전 설치 프로그램을 받아 그 uvx 로', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axlab-join-'));
  tmp.push(dir);
  const bin = join(dir, 'bin');
  const out = join(dir, 'out');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'uvx'), `#!/bin/sh\n[ "$1" = --version ] && { echo "uvx 0.4.30"; exit 0; }\necho old >> "${out}"; exit 9\n`);
  // 고정 버전 uvx(설치 뒤 생길 것)와 그것을 $HOME/.local/bin 에 놓는 가짜 설치 프로그램
  writeFileSync(join(dir, 'newuvx'), `#!/bin/sh\n[ "$1" = --version ] && { echo "uvx ${UV_VERSION}"; exit 0; }\necho new "$@" >> "${out}"\n`);
  writeFileSync(join(dir, 'installer.sh'), `mkdir -p "$HOME/.local/bin"\ncp "${dir}/newuvx" "$HOME/.local/bin/uvx"\nchmod +x "$HOME/.local/bin/uvx"\n`);
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\necho "$@" >> "${out}.curl"\ncat "${dir}/installer.sh"\n`);
  chmodSync(join(bin, 'uvx'), 0o755);
  chmodSync(join(bin, 'curl'), 0o755);
  const r = spawnSync('/bin/sh', [], { input: joinScriptSh('http://127.0.0.1:3000'), env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' });
  expect(r.status, r.stderr + r.stdout).toBe(0);
  expect(readFileSync(`${out}.curl`, 'utf8')).toContain(`https://astral.sh/uv/${UV_VERSION}/install.sh`);
  const ran = readFileSync(out, 'utf8');
  expect(ran.split('\n')).not.toContain('old');
  expect(ran).toContain(`new --python ${CLIENT_PYTHON} --constraints`);
  expect(UV_MIN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});

test('sh 스크립트: PATH 의 uv 가 하한 이상이면 설치하지 않고 그대로', () => {
  const { r, args } = runSh(joinScriptSh('http://127.0.0.1:3000'));
  expect(r.status).toBe(0);
  expect(r.stdout).not.toContain('설치해요');
  expect(args[0]).toBe('--python');
});
