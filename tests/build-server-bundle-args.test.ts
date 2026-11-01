// scripts/build-server-bundle.mjs 의 인자 처리: --help 는 빌드 없이 사용법만(종료 0), 모르는 인자는 종료 2.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(__dirname, '..', 'scripts', 'build-server-bundle.mjs');
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20_000 });

describe('build-server-bundle 인자', () => {
  it('--help 는 사용법을 보이고 빌드하지 않고 0 으로 끝낸다', () => {
    for (const flag of ['--help', '-h']) {
      const r = run(flag);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('사용법');
      expect(r.stdout).toContain('--no-wheel');
      expect(r.stdout).not.toContain('[bundle] $');
    }
  });

  it('--help 는 다른 인자보다 먼저 처리한다', () => {
    expect(run('--no-wheel', '--help').status).toBe(0);
  });

  it('모르는 인자는 사용법과 함께 종료 코드 2', () => {
    const r = run('--no-wheels');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--no-wheels');
    expect(r.stderr).toContain('사용법');
  });
});
