import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

// 실습 파드에서 교육생이 직접 실행하는 AI 도구 설치 도우미(public/lab/ai-tools.sh) — 내용 규칙과 문법
const file = join(process.cwd(), 'public', 'lab', 'ai-tools.sh');
const text = readFileSync(file, 'utf8');

describe('public/lab/ai-tools.sh', () => {
  test('bash 문법이 맞다', () => {
    const r = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });

  test('내려받는 곳은 각 제공사의 공식 주소뿐이다', () => {
    const urls = [...text.matchAll(/https?:\/\/[^\s"')]+/g)].map((m) => m[0]);
    const hosts = new Set(urls.map((u) => new URL(u.replace(/[.,]+$/, '')).host));
    // 내려받기(curl)에 쓰는 주소만 — 안내 문구의 약관 주소는 별도
    const downloads = [...text.matchAll(/curl[^\n]*?(https:\/\/[^\s"')]+)/g)].map((m) => new URL(m[1]).host);
    expect(new Set(downloads)).toEqual(new Set(['claude.ai', 'github.com']));
    expect(hosts.has('claude.ai')).toBe(true);
    expect(text).toContain('https://github.com/openai/codex/releases/latest/download/codex-x86_64-unknown-linux-musl.tar.gz');
  });

  test('AI 사용량을 대신 제공·결제하지 않고 본인 계정으로 로그인하라고 안내한다', () => {
    expect(text).toMatch(/본인의 \*\*?계정|본인 계정/);
    expect(text).toContain('AXLAB·운영자는 AI 사용량을 제공하거나 결제하지 않아요');
  });

  test('키·토큰을 읽거나 보내지 않고, sudo 도 쓰지 않는다', () => {
    expect(text).not.toMatch(/\bsudo\b/);
    expect(text).not.toMatch(/API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|\.claude\/\.credentials|auth\.json/);
  });

  test('이상한 인자는 거절한다', () => {
    const r = spawnSync('bash', [file, 'rm-rf'], { encoding: 'utf8', env: { ...process.env, HOME: '/tmp/axlab-aitools-test' } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('claude, codex, all 중 하나');
  });
});
