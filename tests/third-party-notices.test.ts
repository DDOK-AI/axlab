import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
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
