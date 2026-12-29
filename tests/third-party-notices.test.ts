import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { pruneUnreachable, prodReachable } from '../scripts/prod-tree.mjs';
import { checkNotices, classify, obligationOf, platformFamily, readManifest } from '../scripts/third-party-notices.mjs';

// THIRD_PARTY_NOTICES.md 가 지금 의존성(lock → node_modules, cli/python/uv.lock)과 맞는지.
// 어긋나면: node scripts/third-party-notices.mjs 로 다시 만들어 함께 커밋한다.
const root = join(__dirname, '..');
const hasUv = (() => {
  try {
    execFileSync('uv', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('THIRD_PARTY_NOTICES.md', () => {
  test('지금 의존성과 맞고, 패키지 사본(cli/python·cli/python-server·cli/npm)도 루트와 같다', () => {
    // Python 쪽은 uv 가 있을 때만(없는 곳은 cli/python 의 pytest 가 본다)
    expect(checkNotices({ python: hasUv })).toEqual([]);
  }, 60_000);

  test('목록에는 서버 의존성·client extra 가 들어 있다', () => {
    const m = readManifest(readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'));
    for (const name of ['next@', 'better-auth@', 'better-sqlite3@', 'socket.io@', 'pdfjs-dist@', 'js-yaml@']) expect(m.npm.some((k: string) => k.startsWith(name))).toBe(true);
    for (const name of ['jupyterlab==', 'psutil==', 'aiohttp==', 'websockets==', 'nodejs-wheel-binaries==']) expect(m.python.some((k: string) => k.startsWith(name))).toBe(true);
    // 우리 패키지는 서드파티가 아니다
    expect(m.python.some((k: string) => k.startsWith('axlab'))).toBe(false);
  });

  test('라이선스 분류·플랫폼 계열', () => {
    expect(classify('MIT')).toBe('permissive');
    expect(classify('LGPL-3.0-or-later')).toBe('copyleft');
    expect(classify('MPL-2.0')).toBe('copyleft');
    expect(classify('GPL-2.0-only')).toBe('copyleft');
    expect(classify('CC-BY-4.0')).toBe('attention');
    expect(classify('알 수 없음')).toBe('unknown');
    expect(classify(undefined)).toBe('unknown');
    expect(obligationOf('MPL-2.0')).toMatch(/파일 단위/);
    expect(platformFamily('@esbuild/darwin-arm64')).toBe('@esbuild/*');
    expect(platformFamily('lightningcss-linux-x64-gnu')).toBe('lightningcss-*');
    expect(platformFamily('@img/sharp-libvips-darwin-arm64')).toBe('@img/sharp-libvips-*');
  });

  test('라이선스 파일·메타데이터', () => {
    const lic = readFileSync(join(root, 'LICENSE'), 'utf8');
    expect(lic).toMatch(/Apache License\s+Version 2\.0, January 2004/);
    expect(lic).toMatch(/END OF TERMS AND CONDITIONS/);
    expect(readFileSync(join(root, 'NOTICE'), 'utf8')).toMatch(/Copyright 2026 주식회사 똑똑한청년들 \(DDOK Inc\.\)/);
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).license).toBe('Apache-2.0');
    expect(JSON.parse(readFileSync(join(root, 'cli/npm/package.json'), 'utf8')).license).toBe('Apache-2.0');
    for (const p of ['cli/python/pyproject.toml', 'cli/python-server/pyproject.toml']) {
      const t = readFileSync(join(root, p), 'utf8');
      expect(t).toMatch(/^license = "Apache-2\.0"$/m);
      expect(t).toMatch(/^license-files = \["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES\.md"\]$/m);
    }
  });
});

test('서버 번들·Docker 이미지가 라이선스·고지·설정 예시를 담는다', () => {
  const bundle = readFileSync(join(root, 'scripts/build-server-bundle.mjs'), 'utf8');
  const docker = readFileSync(join(root, 'deploy/Dockerfile'), 'utf8');
  for (const f of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'axlab.example.yaml']) {
    expect(bundle).toContain(`'${f}'`);
    expect(docker).toContain(`/app/${f}`);
  }
});

describe('배포 트리 규칙(scripts/prod-tree.mjs) — 고지 목록과 Docker 이미지가 같은 규칙', () => {
  // pnpm 꼴 가짜 트리: app → a(필수 dep b, 필수 peer c, 선택 peer p) · p 는 개발 의존성으로 설치돼 a 칸에 링크돼 있다
  function fakeTree() {
    const root = mkdtempSync(join(tmpdir(), 'axlab-prodtree-'));
    const store = join(root, 'node_modules', '.pnpm');
    const pkg = (id: string, name: string, json: Record<string, unknown> = {}) => {
      const dir = join(store, id, 'node_modules', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...json }));
      return dir;
    };
    const link = (target: string, at: string) => {
      mkdirSync(dirname(at), { recursive: true });
      symlinkSync(target, at, 'junction');
    };
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { a: '1' }, devDependencies: { '@x/p': '1' } }));
    const a = pkg('a@1.0.0', 'a', { dependencies: { b: '1' }, peerDependencies: { c: '1', '@x/p': '1' }, peerDependenciesMeta: { '@x/p': { optional: true } } });
    const b = pkg('b@1.0.0', 'b');
    const c = pkg('c@1.0.0', 'c');
    const p = pkg('@x+p@1.0.0', '@x/p', { dependencies: { q: '1' } });
    const q = pkg('q@1.0.0', 'q');
    link(b, join(store, 'a@1.0.0', 'node_modules', 'b'));
    link(c, join(store, 'a@1.0.0', 'node_modules', 'c'));
    link(p, join(store, 'a@1.0.0', 'node_modules', '@x', 'p'));
    link(q, join(store, '@x+p@1.0.0', 'node_modules', 'q'));
    link(a, join(root, 'node_modules', 'a'));
    return { root, a, b, c, p, q, store };
  }

  test('선택 peer 와 그것으로만 닿는 패키지는 배포 트리 밖, 필수 dep·필수 peer 는 안', () => {
    const t = fakeTree();
    try {
      const got = prodReachable(t.root) as Set<string>;
      const real = (d: string) => realpathSync(d);
      expect([...got].sort()).toEqual([real(t.a), real(t.b), real(t.c)].sort());
    } finally {
      rmSync(t.root, { recursive: true, force: true });
    }
  });

  test('pruneUnreachable: 밖 패키지 칸과 그리로 가던 링크·빈 @범위 폴더를 지운다', () => {
    const t = fakeTree();
    try {
      expect((pruneUnreachable(t.root) as string[]).sort()).toEqual(['@x+p@1.0.0', 'q@1.0.0']);
      expect(existsSync(t.p)).toBe(false);
      expect(existsSync(join(t.store, 'a@1.0.0', 'node_modules', '@x'))).toBe(false);
      for (const d of [t.a, t.b, t.c]) expect(existsSync(join(d, 'package.json'))).toBe(true);
    } finally {
      rmSync(t.root, { recursive: true, force: true });
    }
  });

  test('고지 목록에는 선택 peer·개발 도구가 없고, Docker 는 같은 규칙으로 지운 트리를 담는다', () => {
    const m = readManifest(readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'));
    for (const name of ['@playwright/test@', 'playwright@', 'playwright-core@', 'vitest@', 'drizzle-kit@', 'typescript@', 'eslint@', 'vite@']) {
      expect(m.npm.some((k: string) => k.startsWith(name))).toBe(false);
    }
    const docker = readFileSync(join(root, 'deploy/Dockerfile'), 'utf8');
    expect(docker).toMatch(/pnpm prune --prod && node scripts\/prod-tree\.mjs --prune/);
    expect(docker).toMatch(/COPY --from=prod-deps --chown=app:app \/app\/node_modules \.\/node_modules/);
  });
});
