// 계정 단위 로그인 잠금 — IP 제한이 꺼지거나 우회돼도(프록시 헤더 위조·신뢰할 IP 없음) 같은 아이디의 비밀번호 추측을 늦춘다(2026-11-08 보안 점검).
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { withTempDb } from './helpers/db';
import { createLoginThrottle, INFLIGHT_STALE_MS, lockMsFor, THROTTLE_BUCKETS, THROTTLE_LOCK_FROM, THROTTLE_RESET_MS } from '@/server/login-throttle';

test('잠금 단계: 4회 없음 → 5회 1분 → 8회 5분 → 12회 30분 → 20회 1시간', () => {
  const m = 60_000;
  expect([1, 4, 5, 7, 8, 11, 12, 19, 20, 100].map(lockMsFor)).toEqual([0, 0, m, m, 5 * m, 5 * m, 30 * m, 30 * m, 60 * m, 60 * m]);
});

test('틀릴수록 길게 잠기고, 시간이 지나면 풀리고, 맞게 로그인하면 지운다', () => {
  let now = 1_000_000;
  const t = createLoginThrottle(() => now);
  for (let i = 0; i < 4; i++) t.fail('Kim@Example.com');
  expect(t.retryAfter('kim@example.com')).toBe(0); // 대소문자 무시, 4회까지는 안 잠김
  t.fail('kim@example.com');
  expect(t.retryAfter('KIM@example.com')).toBe(60);
  now += 61_000;
  expect(t.retryAfter('kim@example.com')).toBe(0);
  for (let i = 0; i < 3; i++) t.fail('kim@example.com'); // 합계 8회
  expect(t.retryAfter('kim@example.com')).toBe(300);
  t.success('kim@example.com');
  expect(t.retryAfter('kim@example.com')).toBe(0);
  expect(t.activeBuckets()).toBe(0);
});

test('한 시간 동안 틀리지 않으면 횟수가 처음부터 · 다른 아이디는 영향 없음 · 빈 아이디는 기록하지 않음', () => {
  let now = 0;
  const t = createLoginThrottle(() => now);
  for (let i = 0; i < 5; i++) t.fail('a');
  now += THROTTLE_RESET_MS + 1;
  t.fail('a');
  expect(t.retryAfter('a')).toBe(0);
  expect(t.retryAfter('b')).toBe(0);
  t.fail('   ');
  expect(t.activeBuckets()).toBe(1); // a 한 칸(빈 아이디는 기록하지 않음)
});

test('고정 메모리: 무작위 아이디를 수십만 번 틀려도 칸 수는 그대로이고, 피해자의 부분 횟수·잠금은 밀려나 지워지지 않는다(밀어낼 항목이 없다)', () => {
  const t = createLoginThrottle(() => 0, Buffer.from('fixed-test-key-01'));
  for (let i = 0; i < THROTTLE_LOCK_FROM - 1; i++) t.fail('victim'); // 4회(아직 안 잠김)
  expect(t.retryAfter('victim')).toBe(0);
  for (let i = 0; i < 200_000; i++) t.fail(`junk${i}`);
  expect(t.activeBuckets()).toBeLessThanOrEqual(THROTTLE_BUCKETS);
  // 피해자의 4회가 그대로 남아 있어서 다음 한 번(5회째)에 잠긴다 — 옛 방식은 흘려 넣은 아이디로 이 횟수를 지울 수 있었다
  t.fail('victim');
  expect(t.retryAfter('victim')).toBeGreaterThanOrEqual(60);
  // 이미 잠긴 피해자도 같은 폭주 뒤에 풀리지 않는다
  for (let i = 0; i < 200_000; i++) t.fail(`more${i}`);
  expect(t.retryAfter('victim')).toBeGreaterThanOrEqual(60);
});

test('한 아이디의 실패가 다른(모르는) 아이디를 잠그지 않는다 — 공용 칸이 없어 전체가 함께 잠기지 않는다', () => {
  const t = createLoginThrottle(() => 0, Buffer.from('fixed-test-key-02'));
  for (let i = 0; i < 100; i++) t.fail('attacked'); // 한 아이디에 계속 실패
  expect(t.retryAfter('attacked')).toBeGreaterThan(0);
  let locked = 0;
  for (let i = 0; i < 5_000; i++) if (t.begin(`stranger${i}`).ok === false) locked++;
  expect(locked).toBe(0);
  // 무작위 아이디에 한 번씩 실패해도(한 칸에 5회가 모이려면 13만 칸에 수만 건이 필요) 처음 보는 아이디가 잠기지 않는다
  for (let i = 0; i < 20_000; i++) t.fail(`rand${i}`);
  let lockedAfter = 0;
  for (let i = 0; i < 5_000; i++) if (t.begin(`fresh${i}`).ok === false) lockedAfter++;
  expect(lockedAfter).toBeLessThan(5); // 우연히 같은 칸에 5회가 모인 소수(보통 0)만
});

test('충돌 오라클 방지: 피해자와 같은 칸에 걸린 다른 아이디로 로그인에 성공해도 피해자의 횟수·잠금은 지워지지 않는다', () => {
  const secret = Buffer.from('fixed-test-key-03');
  const t = createLoginThrottle(() => 0, secret);
  // 키를 아는 시험이 피해자와 같은 칸이 되는 아이디 C 를 찾는다(공격자가 잠금 상태를 탐지해 찾는 것과 같은 효과)
  const probe = createLoginThrottle(() => 0, secret);
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) probe.fail('victim');
  let c = '';
  for (let i = 0; i < 2_000_000 && !c; i++) if (probe.retryAfter(`c${i}`) > 0) c = `c${i}`;
  expect(c).not.toBe('');
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) t.fail('victim');
  expect(t.retryAfter('victim')).toBe(60);
  expect(t.retryAfter(c)).toBe(60); // 같은 칸 — 충돌 아이디도 잠겨 보인다(알려진 한계)
  // 충돌 계정으로 성공해도 피해자의 잠금은 그대로
  t.success(c);
  expect(t.retryAfter('victim')).toBe(60);
  // 피해자 본인이 맞게 로그인하면(마지막으로 틀린 사람) 지워진다
  t.success('victim');
  expect(t.retryAfter('victim')).toBe(0);
  // 우연히 겹친 사람이 나중에 틀리면 상대의 성공이 칸을 비우지 못한다(최대 1시간) — 안전 쪽으로 닫힌다
  t.fail('victim');
  t.fail(c);
  t.success('victim');
  expect(t.retryAfter('victim')).toBe(0); // 횟수 2 라 아직 잠금은 아님
  t.fail('victim');
  t.fail('victim');
  t.fail('victim'); // 합쳐서 5
  expect(t.retryAfter('victim')).toBe(60);
});

test('충돌 오라클 방지(2): 충돌 계정이 먼저 한 번 틀려 꼬리표를 바꾼 뒤(잠금이 풀린 틈) 성공해도 피해자의 횟수는 지워지지 않는다', () => {
  let now = 0;
  const secret = Buffer.from('fixed-test-key-04');
  const t = createLoginThrottle(() => now, secret);
  const probe = createLoginThrottle(() => 0, secret);
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) probe.fail('victim');
  let c = '';
  for (let i = 0; i < 2_000_000 && !c; i++) if (probe.retryAfter(`c${i}`) > 0) c = `c${i}`;
  expect(c).not.toBe('');
  for (let i = 0; i < THROTTLE_LOCK_FROM - 1; i++) t.fail('victim'); // 4회 — 아직 안 잠김
  t.fail(c); // 충돌 계정이 틀려 꼬리표를 자기 것으로(합쳐서 5회 → 잠금)
  expect(t.retryAfter('victim')).toBe(60);
  now += 61_000; // 잠금이 풀린 틈
  t.success(c); // 예전 방식은 여기서 칸 전체를 지웠다
  t.fail('victim');
  expect(t.retryAfter('victim')).toBeGreaterThan(0); // 횟수가 이어져(6회째) 곧바로 다시 잠긴다
  // 섞이지 않은 칸은 본인의 성공으로 비워진다
  const clean = createLoginThrottle(() => 0, secret);
  clean.fail('victim');
  clean.fail('victim');
  clean.success('victim');
  for (let i = 0; i < THROTTLE_LOCK_FROM - 1; i++) clean.fail('victim');
  expect(clean.retryAfter('victim')).toBe(0); // 처음부터 4회(잠금 아님)
});

test('칸은 비밀 키로 정해진다 — 키가 다르면 같은 아이디도 다른 칸이라 남이 일부러 겹치게 만들 수 없다', () => {
  const a = createLoginThrottle(() => 0, Buffer.from('key-A-key-A-key-A'));
  const b = createLoginThrottle(() => 0, Buffer.from('key-B-key-B-key-B'));
  // 같은 키는 항상 같은 칸(잠금이 유지)
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) a.fail('victim');
  expect(a.retryAfter('victim')).toBe(60);
  expect(a.retryAfter('VICTIM  ')).toBe(60);
  // 다른 키에서 같은 아이디가 겹치는 다른 아이디 집합 — A 에서 피해자와 같은 칸이 되는 아이디를 찾아도 B 에서는 보통 그렇지 않다
  const collide: string[] = [];
  const probe = createLoginThrottle(() => 0, Buffer.from('key-A-key-A-key-A'));
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) probe.fail('victim');
  for (let i = 0; i < 400_000 && collide.length < 3; i++) if (probe.retryAfter(`c${i}`) > 0) collide.push(`c${i}`);
  expect(collide.length).toBeGreaterThan(0); // 키를 알면 겹치는 아이디를 찾을 수 있다(13만 칸이라 수천~수십만 번 시도)
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) b.fail('victim');
  // 키를 모르는 쪽(B)에서는 A 에서 찾은 충돌 아이디가 피해자와 같은 칸이 아니다
  expect(collide.filter((c) => b.retryAfter(c) > 0).length).toBeLessThan(collide.length);
});

test('begin: 같은 아이디는 동시에 한 건만 — 끝나면(fail·success·release) 다시, 끝나지 않은 표시는 20초 뒤 저절로 풀린다', () => {
  let now = 0;
  const t = createLoginThrottle(() => now);
  expect(t.begin('Kim')).toEqual({ ok: true });
  expect(t.begin('kim')).toEqual({ ok: false, reason: 'busy' });
  expect(t.begin('lee')).toEqual({ ok: true }); // 다른 아이디는 영향 없음
  t.release('kim');
  expect(t.begin('kim')).toEqual({ ok: true });
  t.success('kim');
  expect(t.begin('kim')).toEqual({ ok: true });
  t.fail('kim');
  expect(t.begin('kim')).toEqual({ ok: true });
  // 응답이 끝나지 않아도 영구히 막히지 않는다
  expect(t.begin('kim')).toEqual({ ok: false, reason: 'busy' });
  now += INFLIGHT_STALE_MS + 1;
  expect(t.begin('kim')).toEqual({ ok: true });
  // 빈 아이디는 표시하지 않는다
  expect(t.begin('  ')).toEqual({ ok: true });
  expect(t.begin('  ')).toEqual({ ok: true });
});

test('begin: 잠겨 있으면 locked(남은 초)', () => {
  let now = 0;
  const t = createLoginThrottle(() => now);
  for (let i = 0; i < THROTTLE_LOCK_FROM; i++) t.fail('kim');
  expect(t.begin('kim')).toEqual({ ok: false, reason: 'locked', retryAfter: 60 });
  now += 61_000;
  expect(t.begin('kim')).toEqual({ ok: true });
});

// ── Better Auth 경로에 실제로 걸린다 ──
const BASE = 'http://10.0.0.5:3000';
const tmp = withTempDb();
process.env.AXLAB_PUBLIC_URL = BASE;
delete process.env.AXLAB_SECRET;
const route = await import('@/app/api/auth/[...all]/route');
const { loginThrottle } = await import('@/server/login-throttle');
const { runSetup, ensureSetupCode } = await import('@/server/setup');
afterAll(() => tmp.cleanup());
vi.spyOn(console, 'warn').mockImplementation(() => {});
beforeEach(() => loginThrottle.clear());

const signIn = (email: string, password: string) =>
  route.POST(new Request(`${BASE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email, password }) }));

test('로그인: 틀린 비밀번호 5번 뒤에는 맞는 비밀번호도 429 — 막힌 동안 비밀번호를 확인하지 않는다 · 다른 계정은 영향 없음', async () => {
  await runSetup({ name: '관리자', email: 'owner@example.com', password: 'longpass1', code: ensureSetupCode()! }, { ip: '10.0.0.7' });
  expect((await signIn('owner@example.com', 'longpass1')).status).toBe(200); // 계정은 실제로 있고 맞는 비밀번호는 통한다
  loginThrottle.clear();
  for (let i = 0; i < 5; i++) expect((await signIn('owner@example.com', 'wrong-pass')).status).toBeGreaterThanOrEqual(400);
  const blocked = await signIn('owner@example.com', 'longpass1');
  expect(blocked.status).toBe(429);
  expect(await blocked.text()).toMatch(/Too many attempts/);
  expect((await signIn('other@example.com', 'x')).status).not.toBe(429);
});

const signInUser = (body: Record<string, unknown>) =>
  route.POST(new Request(`${BASE}/api/auth/sign-in/username`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body) }));

test('우회 방지: 사용자 이름 로그인에 email 을 같이 넣어도 잠금은 실제로 쓰이는 username 기준 — 5번 뒤 429', async () => {
  const { createLearnerAccount } = await import('@/server/auth');
  await createLearnerAccount({ username: '홍길동', name: '홍길동', password: 'secret1' });
  for (let i = 0; i < 5; i++) {
    const r = await signInUser({ username: '홍길동', email: `decoy${i}@example.com`, password: 'wrong' + i });
    expect(r.status).toBe(401);
  }
  // 맞는 비밀번호도, 다른 email 을 얹어도 막힌다
  expect((await signInUser({ username: '홍길동', email: 'another@example.com', password: 'secret1' })).status).toBe(429);
  expect((await signInUser({ username: '홍길동', password: 'secret1' })).status).toBe(429);
  // email 로그인 경로에 username 을 얹어 보아도 email 기준으로 센다
  const e = await signIn('nobody@example.com', 'x');
  expect(e.status).toBeGreaterThanOrEqual(400);
});

test('병렬 폭주: 같은 아이디로 동시에 수십 개를 보내도 비밀번호까지 확인되는 건 소수 — 나머지는 429 (검사와 기록 사이의 틈 TOCTOU)', async () => {
  loginThrottle.clear();
  const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => signInUser({ username: '홍길동', password: 'guess' + i })));
  const verified = burst.filter((r) => r.status === 401).length;
  const limited = burst.filter((r) => r.status === 429).length;
  expect(verified).toBeLessThanOrEqual(THROTTLE_LOCK_FROM);
  expect(verified + limited).toBe(40);
  expect(loginThrottle.inflightSize()).toBe(0); // 끝난 요청은 확인 중 표시를 남기지 않는다
});
