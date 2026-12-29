import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 판서 CSS 는 손으로 관리하는 src/styles/ink.css 에만. 자동 생성 screens/*.css 는 `pnpm design:css` 결과와 똑같아야 한다
// (거기에 손으로 넣은 규칙은 다음 생성 때 사라진다 — 2026-11-02 리뷰).

const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// 디자인 원본(design/source)은 공개 트리에서 빠진다(.publicignore) — 공개 저장소의 CI 에서는 이 재생성 시험을 건너뛴다(개발 저장소에서는 돈다)
const hasDesignSource = existsSync(join(root, 'design', 'source'));

describe('판서 CSS 분리', () => {
  it.skipIf(!hasDesignSource)('pnpm design:css 를 다시 돌려도 screens/*.css 는 모두 그대로(손으로 넣은 규칙 없음)이고 ink.css 는 쓰지 않는다', () => {
    const out = mkdtempSync(join(tmpdir(), 'axlab-design-css-'));
    try {
      execFileSync(process.execPath, [join(root, 'scripts/extract-design.mjs')], { env: { ...process.env, DESIGN_CSS_OUT: out }, stdio: 'ignore' });
      expect(readdirSync(out).sort()).toEqual(['courses.css', 'login.css', 'main.css']);
      for (const f of ['login.css', 'courses.css', 'main.css']) expect(readFileSync(join(out, f), 'utf8'), f).toBe(read(`src/styles/screens/${f}`));
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 30_000);
  it('screens/main.css 에 판서 선택자가 없고, ink.css 가 main.css 다음에 불린다', () => {
    expect(read('src/styles/screens/main.css')).not.toMatch(/\.(ink-|inkbar|replay-)/);
    const ink = read('src/styles/ink.css');
    expect(ink).toContain('손으로 관리');
    for (const sel of ['.inkbar{', '.ink-pop{', '.ink-swatch{', '.ink-slider{', '.replay-dock{']) expect(ink).toContain(sel);
    const layout = read('src/app/layout.tsx');
    expect(layout.indexOf('@/styles/ink.css')).toBeGreaterThan(layout.indexOf('@/styles/screens/main.css'));
  });
  it('로그인 외부 로그인 버튼(.btn-secondary)은 손으로 관리하는 login-extra.css 에 있고 screens/login.css 다음에 불린다', () => {
    expect(read('src/styles/screens/login.css')).not.toContain('btn-secondary');
    const extra = read('src/styles/login-extra.css');
    expect(extra).toContain('손으로 관리');
    expect(extra).toContain('.s-login .btn.btn-secondary');
    const layout = read('src/app/layout.tsx');
    expect(layout.indexOf('@/styles/login-extra.css')).toBeGreaterThan(layout.indexOf('@/styles/screens/login.css'));
  });
});
