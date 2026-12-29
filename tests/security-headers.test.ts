// 심층 방어 머리글 — 모든 경로에 nosniff·Referrer-Policy, 그리고 기존 클릭재킹 방어(frame-headers)는 그대로.
import { expect, test } from 'vitest';
import nextConfig from '../next.config';

test('모든 경로에 X-Content-Type-Options: nosniff 와 Referrer-Policy 가 붙고, 클릭재킹 방어 규칙도 남아 있다', async () => {
  const rules = await nextConfig.headers!();
  const all = rules.filter((r) => r.source === '/:path*');
  const flat = all.flatMap((r) => r.headers);
  expect(flat).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' });
  expect(flat).toContainEqual({ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' });
  // 클릭재킹 방어(X-Frame-Options 또는 frame-ancestors)가 어느 규칙에든 있다
  const keys = rules.flatMap((r) => r.headers.map((h) => h.key.toLowerCase()));
  expect(keys.some((k) => k === 'x-frame-options' || k === 'content-security-policy')).toBe(true);
});
