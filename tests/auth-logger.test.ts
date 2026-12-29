import { expect, test, vi } from 'vitest';

// Better Auth 로그 → 우리 구조화 로그. LAN 모드의 'Base URL is not set' 경고는 뺀다(QA 2026-11-02)
const lines: { level: string; msg: string; fields?: Record<string, unknown> }[] = [];
vi.mock('@/server/log', async (orig) => {
  const real = await orig<typeof import('@/server/log')>();
  const rec = (level: string) => (msg: string, fields?: Record<string, unknown>) => void lines.push({ level, msg, fields });
  return { ...real, log: { debug: rec('debug'), info: rec('info'), warn: rec('warn'), error: rec('error') } };
});
const { betterAuthLog } = await import('@/server/auth');

test('Base URL 경고는 버리고 나머지는 같은 수준으로 우리 로그에', () => {
  betterAuthLog('warn', '[better-auth] Base URL is not set. Set the baseURL option or BETTER_AUTH_URL env, ...');
  expect(lines).toEqual([]);
  const err = new Error('boom');
  betterAuthLog('error', 'Invalid origin: http://evil.example', err);
  betterAuthLog('warn', 'Invalid password');
  expect(lines).toEqual([
    { level: 'error', msg: 'Invalid origin: http://evil.example', fields: { source: 'better-auth', err } },
    { level: 'warn', msg: 'Invalid password', fields: { source: 'better-auth' } },
  ]);
});
