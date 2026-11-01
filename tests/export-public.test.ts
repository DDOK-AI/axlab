import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { buildExport, isIgnored, parsePatterns, scanLeaks, stripInternal } from '../scripts/export-public.mjs';

// 공개 배포 트리(scripts/export-public.mjs) — 임시 git 레포에서 뺄 것·내부 구간·유출 검사를 확인한다.
// 유출 표본은 이 파일 자체가 공개 트리 검사에 걸리지 않도록 조각을 이어 만든다.
const root = join(__dirname, '..');
const script = join(root, 'scripts', 'export-public.mjs');
const J = (...parts: string[]) => parts.join('');
const dirs: string[] = [];

function tmp(prefix: string) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function makeRepo(files: Record<string, string>, opts: { exec?: string[] } = {}) {
  const repo = tmp('axlab-export-repo-');
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  for (const p of opts.exec ?? []) chmodSync(join(repo, p), 0o755);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  g('init', '-q');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  return repo;
}

function runExport(repo: string, target: string, ...extra: string[]) {
  const r = spawnSync(process.execPath, [script, target, '--repo', repo, ...extra], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('gitignore 모양 패턴', () => {
  const rules = parsePatterns(['# 주석', '.claude/', 'docs/okf/turn-log/', '/top.md', '*.secret', 'design/reference/**', 'keep/**', '!keep/ok.md', 'only-dir/'].join('\n'));
  test.each([
    ['.claude/settings.json', true],
    ['sub/.claude/x', true],
    ['docs/okf/turn-log/2026-11-01.md', true],
    ['docs/okf/overview.md', false],
    ['top.md', true],
    ['sub/top.md', false],
    ['a/b/c.secret', true],
    ['design/reference/x/y.js', true],
    ['design/source/a.html', false],
    ['keep/a.md', true],
    ['keep/ok.md', false],
    ['only-dir', false],
    ['only-dir/f', true],
  ])('%s → 뺌 %s', (p, want) => {
    expect(isIgnored(p, rules)).toBe(want);
  });
});

describe('내부 구간', () => {
  test('표시 줄과 그 사이를 지우고 나머지는 그대로', () => {
    const src = ['공개 1', '<!-- axlab-internal:begin -->', '내부', '<!-- axlab-internal:end -->', '공개 2', '# axlab-internal:begin', 'x: 1', '# axlab-internal:end', '// axlab-internal:begin', 'y', '// axlab-internal:end', '끝'].join('\n');
    expect(stripInternal(src)).toEqual({ text: '공개 1\n공개 2\n끝', sections: 3 });
  });

  test('짝이 맞지 않으면 오류', () => {
    expect(() => stripInternal('a\n<!-- axlab-internal:begin -->\nb', 'x.md')).toThrow(/x\.md:2/);
    expect(() => stripInternal('a\n# axlab-internal:end', 'y.yml')).toThrow(/짝 없는/);
    expect(() => stripInternal('<!-- axlab-internal:begin -->\n<!-- axlab-internal:begin -->', 'z.md')).toThrow(/겹쳤/);
  });

  test('줄 가운데의 표시 글자는 표시가 아니다', () => {
    const s = '설명: `<!-- axlab-internal:begin -->` 로 감싼다';
    expect(stripInternal(s).text).toBe(s);
  });
});

describe('유출 검사', () => {
  const samples: [string, string][] = [
    ['private-ip-10.10', J('host 10.', '10.40.10:3400')],
    ['internal-gitlab', J('https://gitlab', '.ddok.ai/x')],
    ['internal-registry', J('registry', '.ddok.ai/axlab')],
    ['internal-host', J('5600', 'X 배포')],
    ['internal-router', J('RB', '5009 규칙')],
    ['home-path', J('/Users/', 'baem1n/Workspace')],
    ['personal-email', J('baem1n', '@example.com')],
    ['internal-account', J('ddokai', '@10.0.0.1')],
    ['private-key', J('-----BEGIN ', 'RSA PRIVATE KEY-----')],
    ['token-gitlab', J('glpat-', 'abcdefghijklmnopqrstuvwx')],
    ['token-pypi', J('pypi-', 'AgEIcHlwaS5vcmcCJGFiY2RlZmdoLWlqa2wtbW5vcC1xcnN0')],
    ['token-github', J('ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789')],
    ['token-github', J('gho_', 'abcdefghijklmnopqrstuvwxyz0123456789')],
    ['token-openrouter', J('sk-or-', 'v1-0123456789abcdef0123456789')],
    ['token-anthropic', J('sk-ant-', 'api03-0123456789abcdefghij')],
    ['token-aws', J('AKIA', 'ABCDEFGHIJKLMNOP')],
  ];
  test.each(samples)('%s 를 찾는다', (rule, text) => {
    const leaks = scanLeaks([{ path: 'a.md', data: Buffer.from(`앞\n${text}\n뒤`) }]);
    expect(leaks.map((l: { rule: string; line: number }) => [l.rule, l.line])).toEqual([[rule, 2]]);
  });

  test('비슷하지만 무해한 글자는 넘긴다', () => {
    const ok = ['192.168.0.10', '10.0.0.1', '110.10.1.1', 'gitlab.com', 'sk-or- 키 모양', 'glpat- 접두사', '*.pem 은 gitignore', 'AKIA 로 시작'];
    expect(scanLeaks([{ path: 'a.md', data: Buffer.from(ok.join('\n')) }])).toEqual([]);
  });

  test('키 파일 이름도 유출', () => {
    expect(scanLeaks([{ path: 'deploy/server.pem', data: Buffer.from('x') }]).map((l: { rule: string }) => l.rule)).toEqual(['pem-file']);
  });

  test('바이너리는 내용을 보지 않는다', () => {
    const bin = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(J('glpat-', 'abcdefghijklmnopqrstuvwx'))]);
    expect(scanLeaks([{ path: 'font.woff2', data: bin }])).toEqual([]);
  });
});

describe('scripts/export-public.mjs (임시 레포)', () => {
  const base = {
    '.publicignore': '.superpowers/\ndocs/okf/turn-log/\ndeploy/internal/\n',
    'README.md': '# 공개\n',
    'docs/guide.md': ['# 안내', '공개 문단', '<!-- axlab-internal:begin -->', '사내 메모', '<!-- axlab-internal:end -->', '끝'].join('\n'),
    'docs/okf/turn-log/2026-11-01.md': J('사내 ', '5600', 'X\n'),
    '.superpowers/brief.md': '작업 메모\n',
    'deploy/internal/compose.yml': J('ports: ["10.', '10.40.10:3400:3000"]\n'),
    'deploy/compose.yml': 'ports: ["3000:3000"]\n',
    'bin/run.sh': '#!/bin/sh\necho hi\n',
  };

  test('뺄 것은 빼고, 내부 구간은 지우고, 실행 비트는 지킨다', () => {
    const repo = makeRepo(base, { exec: ['bin/run.sh'] });
    const target = join(tmp('axlab-export-out-'), 'public');
    const r = runExport(repo, target);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(target, 'README.md'))).toBe(true);
    expect(existsSync(join(target, 'deploy/compose.yml'))).toBe(true);
    expect(existsSync(join(target, '.publicignore'))).toBe(true);
    for (const p of ['docs/okf/turn-log', '.superpowers', 'deploy/internal']) expect(existsSync(join(target, p))).toBe(false);
    expect(readFileSync(join(target, 'docs/guide.md'), 'utf8')).toBe('# 안내\n공개 문단\n끝');
    if (process.platform !== 'win32') expect(statSync(join(target, 'bin/run.sh')).mode & 0o111).not.toBe(0);
    expect(r.out).toMatch(/뺀 파일 3, 지운 내부 구간 1/);
  });

  test('커밋된 내용만 담는다(작업 폴더의 고치다 만 파일·추적 안 하는 파일 제외)', () => {
    const repo = makeRepo(base);
    writeFileSync(join(repo, 'README.md'), '# 고치는 중\n');
    writeFileSync(join(repo, 'untracked.md'), '새 파일\n');
    const target = join(tmp('axlab-export-out-'), 'public');
    expect(runExport(repo, target).code).toBe(0);
    expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('# 공개\n');
    expect(existsSync(join(target, 'untracked.md'))).toBe(false);
  });

  test('유출이 있으면 아무것도 쓰지 않고 실패, 토큰 값은 가린다', () => {
    const token = J('glpat-', 'abcdefghijklmnopqrstuvwx');
    const repo = makeRepo({ ...base, 'docs/ops.md': J('서버 10.', '10.40.10 에 배포\n토큰 ', token, '\n') });
    const target = join(tmp('axlab-export-out-'), 'public');
    const r = runExport(repo, target);
    expect(r.code).toBe(1);
    expect(existsSync(target)).toBe(false);
    expect(r.err).toMatch(/docs\/ops\.md:1 {2}\[private-ip-10\.10\]/);
    expect(r.err).toMatch(/docs\/ops\.md:2 {2}\[token-gitlab\] .*glpa…\(가림\)/);
    expect(r.err).not.toContain(token);
  });

  test('.publicleak-allow 의 예외는 넘기고, 쓰이지 않는 예외는 알린다', () => {
    const repo = makeRepo({
      ...base,
      'tests/fixture.test.ts': J("const vpn = '10.", "10.100.10';\n"),
      '.publicleak-allow': '# 의도한 예외\ntests/fixture.test.ts private-ip-10.10  # VPN 주소 표본\nnothing/** home-path\n',
    });
    const target = join(tmp('axlab-export-out-'), 'public');
    const r = runExport(repo, target);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('쓰이지 않는 예외: nothing/** home-path');
  });

  test('예외 파일에 모르는 규칙이 있으면 실패', () => {
    const repo = makeRepo({ ...base, '.publicleak-allow': 'a.md no-such-rule\n' });
    const r = runExport(repo, join(tmp('axlab-export-out-'), 'public'));
    expect(r.code).toBe(1);
    expect(r.err).toContain('모르는 규칙 id');
  });

  test('대상 폴더가 비어 있지 않거나 레포 안이면 거절', () => {
    const repo = makeRepo(base);
    const target = tmp('axlab-export-out-');
    writeFileSync(join(target, 'keep.txt'), 'x');
    const r = runExport(repo, target);
    expect(r.code).toBe(1);
    expect(r.err).toContain('비어 있지 않아요');
    expect(readFileSync(join(target, 'keep.txt'), 'utf8')).toBe('x');
    expect(runExport(repo, join(repo, 'out')).code).toBe(2);
  });

  test('짝 없는 내부 표시는 실패', () => {
    const repo = makeRepo({ ...base, 'docs/bad.md': 'a\n<!-- axlab-internal:begin -->\nb\n' });
    const r = runExport(repo, join(tmp('axlab-export-out-'), 'public'));
    expect(r.code).toBe(1);
    expect(r.err).toContain('docs/bad.md:2');
  });
});

describe('이 레포', () => {
  const inGit = spawnSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { stdio: 'ignore' }).status === 0;
  // 커밋된 HEAD 기준 — 공개 트리가 깨끗해야 한다(걸리면 .publicignore·내부 구간·.publicleak-allow 로 정리)
  test.skipIf(!inGit)('HEAD 의 공개 트리에 유출이 없다', () => {
    const r = buildExport({ repo: root });
    expect(r.leaks.map((l: { path: string; line: number; rule: string }) => `${l.path}:${l.line} ${l.rule}`)).toEqual([]);
    expect(r.files.length).toBeGreaterThan(100);
  }, 30_000);
});
