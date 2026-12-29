import { afterAll, expect, test } from 'vitest';
import { withTempDb } from './helpers/db';

// 빈도 제한기(설정 코드·PIN 입장·메시지)의 창 경계 — 창은 [t - window, t) 가 아니라 "지금 - 기록 < window" 인 기록만 센다.
const tmp = withTempDb();
afterAll(() => tmp.cleanup());

const S = await import('@/server/setup');
const C = await import('@/server/courses');
const chat = await import('@/server/chat');

test('설정 코드 제한: 10회 실패면 막고, 마지막 실패가 아니라 첫 실패에서 정확히 창(10분)이 지나면 하나씩 풀린다', () => {
  let now = 1_000_000;
  const l = S.createSetupLimiter(() => now);
  for (let i = 0; i < 10; i++) {
    expect(l.blocked('ip')).toBe(false);
    l.fail('ip');
    now += 1000;
  }
  expect(l.blocked('ip')).toBe(true);
  expect(l.blocked('other')).toBe(false);
  // 첫 실패 = 1_000_000 → 1_000_000 + window - 1 까지는 10건
  now = 1_000_000 + S.SETUP_WINDOW_MS - 1;
  expect(l.blocked('ip')).toBe(true);
  now = 1_000_000 + S.SETUP_WINDOW_MS;
  expect(l.blocked('ip')).toBe(false);
  // 하나 더 실패하면 다시 10건
  l.fail('ip');
  expect(l.blocked('ip')).toBe(true);
  l.reset();
  expect(l.blocked('ip')).toBe(false);
});

test('PIN 입장 제한: 사용자 20회 경계, PIN 50회 잠금은 잠근 시각 + 10분에 정확히 풀린다', () => {
  let now = 5_000_000;
  const l = C.createJoinLimiter(() => now);
  for (let i = 0; i < 20; i++) {
    expect(l.blocked(String(100000 + i), 'local', 'u')).toBe(false);
    l.fail(String(100000 + i), 'local', 'u');
  }
  expect(l.blocked('999999', 'local', 'u')).toBe(true);
  now += C.JOIN_WINDOW_MS - 1;
  expect(l.blocked('999999', 'local', 'u')).toBe(true);
  now += 1;
  expect(l.blocked('999999', 'local', 'u')).toBe(false);

  // 같은 PIN 50회(사용자 다르게, IP 모름) → 잠금
  const t0 = now;
  for (let i = 0; i < 50; i++) l.fail('424242', 'local', 'p' + i);
  expect(l.blocked('424242', 'local', 'fresh')).toBe(true);
  // 잠그면서 PIN 실패 기록은 지웠다 — 잠금이 풀리면 바로 들어올 수 있다
  now = t0 + C.JOIN_PIN_LOCK_MS - 1;
  expect(l.blocked('424242', 'local', 'fresh')).toBe(true);
  now = t0 + C.JOIN_PIN_LOCK_MS;
  expect(l.blocked('424242', 'local', 'fresh')).toBe(false);
});

test('PIN 잠금은 반복될수록 길어진다 — 10분 → 30분 → 2시간(상한), 24시간 조용하면 처음부터', () => {
  let now = 20_000_000;
  const l = C.createJoinLimiter(() => now);
  const lockOnce = (pin: string) => {
    for (let i = 0; i < C.JOIN_MAX_FAILS_PER_PIN; i++) l.fail(pin, 'local', `u${now}-${i}`);
    return now;
  };
  const [d1, d2, d3] = C.JOIN_PIN_LOCK_STEPS_MS;
  expect([d1, d2, d3]).toEqual([10 * 60_000, 30 * 60_000, 2 * 60 * 60_000]);
  const t1 = lockOnce('555555');
  now = t1 + d1 - 1;
  expect(l.blocked('555555', 'local', 'x')).toBe(true);
  now = t1 + d1;
  expect(l.blocked('555555', 'local', 'x')).toBe(false);
  const t2 = lockOnce('555555');
  now = t2 + d2 - 1;
  expect(l.blocked('555555', 'local', 'x')).toBe(true);
  now = t2 + d2;
  expect(l.blocked('555555', 'local', 'x')).toBe(false);
  const t3 = lockOnce('555555');
  now = t3 + d3 - 1;
  expect(l.blocked('555555', 'local', 'x')).toBe(true);
  now = t3 + d3;
  expect(l.blocked('555555', 'local', 'x')).toBe(false);
  const t4 = lockOnce('555555'); // 네 번째부터도 상한(2시간)
  now = t4 + d3 - 1;
  expect(l.blocked('555555', 'local', 'x')).toBe(true);
  now = t4 + d3;
  expect(l.blocked('555555', 'local', 'x')).toBe(false);
  // 다른 PIN 은 영향 없음, 24시간 조용하면 처음 단계로
  expect(l.blocked('666666', 'local', 'y')).toBe(false);
  now += C.JOIN_PIN_LOCK_RESET_MS;
  const t5 = lockOnce('555555');
  now = t5 + d1;
  expect(l.blocked('555555', 'local', 'x')).toBe(false);
  l.reset();
  expect(l.blocked('555555', 'local', 'x')).toBe(false);
});

test('PIN 입장 제한: IP 를 알 때 PIN·IP 10회, IP 30회', () => {
  let now = 9_000_000;
  const l = C.createJoinLimiter(() => now);
  for (let i = 0; i < 10; i++) l.fail('111111', '1.1.1.1', 'u' + i);
  expect(l.blocked('111111', '1.1.1.1', 'new')).toBe(true);
  expect(l.blocked('111111', '1.1.1.2', 'new')).toBe(false);
  expect(l.blocked('222222', '1.1.1.1', 'new')).toBe(false);
  for (let i = 0; i < 20; i++) l.fail(String(300000 + i), '1.1.1.1', 'v' + i);
  expect(l.blocked('222222', '1.1.1.1', 'new')).toBe(true);
  now += C.JOIN_WINDOW_MS;
  expect(l.blocked('222222', '1.1.1.1', 'new')).toBe(false);
  expect(l.blocked('111111', '1.1.1.1', 'new')).toBe(false);
});

test('메시지 제한: 창 안 10건, 막힌 시도는 세지 않고, 첫 기록 + 창에서 정확히 하나 풀린다', () => {
  let now = 100;
  const l = chat.createMsgLimiter(() => now);
  for (let i = 0; i < 10; i++) {
    expect(l.take('u')).toBe(true);
    now += 10;
  }
  expect(l.take('u')).toBe(false);
  expect(l.take('u')).toBe(false);
  expect(l.take('v')).toBe(true);
  now = 100 + chat.MSG_RATE_WINDOW_MS - 1;
  expect(l.take('u')).toBe(false);
  now = 100 + chat.MSG_RATE_WINDOW_MS;
  expect(l.take('u')).toBe(true);
  expect(l.take('u')).toBe(false);
  // prune 은 한도를 바꾸지 않는다
  l.prune();
  expect(l.take('u')).toBe(false);
  now += chat.MSG_RATE_WINDOW_MS;
  l.prune();
  expect(l.take('u')).toBe(true);
});

// ── 공통 저장(src/server/sliding-window.ts): 다시 오지 않는 키도 쌓이지 않는다 ─────────────

test('한 번만 오고 떠난 키는 창이 지난 뒤 기회적 정리로 지워지고, 창 안의 기록·한도는 그대로다', async () => {
  const { createSlidingWindow } = await import('@/server/sliding-window');
  let now = 0;
  const w = createSlidingWindow(1000, () => now, { pruneEvery: 50, maxKeys: 10_000 });
  for (let i = 0; i < 40; i++) w.push('once' + i);
  for (let i = 0; i < 3; i++) w.push('keep');
  expect(w.size).toBe(41);
  now = 999;
  // 아직 창 안 — 정리돼도 아무것도 지워지지 않는다
  for (let i = 0; i < 10; i++) w.recent('probe');
  expect(w.size).toBe(41);
  expect(w.recent('keep')).toHaveLength(3);
  now = 1000;
  // 다음 정리 주기(50번째 호출)까지 다른 키만 본다 — 떠난 키 40개가 지워진다
  for (let i = 0; i < 50; i++) w.recent('probe');
  expect(w.size).toBe(0);
  // 키 수 상한을 넘어도 바로 정리
  const m = createSlidingWindow(1000, () => now, { pruneEvery: 1_000_000, maxKeys: 5 });
  for (let i = 0; i < 6; i++) m.push('k' + i);
  now += 1000;
  m.recent('x');
  expect(m.size).toBe(0);
});

test('제한기 셋 모두: 떠난 키가 쌓이지 않는다(PIN 잠금 포함), 남은 키의 한도는 그대로', () => {
  let now = 0;
  const setup = S.createSetupLimiter(() => now);
  for (let i = 0; i < 9; i++) setup.fail('stay');
  for (let i = 0; i < 300; i++) setup.fail('10.0.' + Math.floor(i / 256) + '.' + (i % 256));
  // 창 안: 정리돼도 'stay' 는 9건 — 한 번 더 실패하면 막힌다
  expect(setup.blocked('stay')).toBe(false);
  setup.fail('stay');
  expect(setup.blocked('stay')).toBe(true);
  now += S.SETUP_WINDOW_MS;
  for (let i = 0; i < 300; i++) setup.blocked('probe');
  expect(setup.size()).toBe(0);

  const join = C.createJoinLimiter(() => now);
  for (let i = 0; i < 50; i++) join.fail('777777', 'local', 'x' + i);
  for (let i = 0; i < 300; i++) join.fail(String(100000 + i), '9.9.9.' + (i % 200), 'y' + i);
  expect(join.size().locks).toBe(1);
  expect(join.blocked('777777', 'local', 'z')).toBe(true);
  now += C.JOIN_PIN_LOCK_MS;
  for (let i = 0; i < 300; i++) join.blocked('123123', 'local', 'probe');
  expect(join.size()).toEqual({ keys: 0, locks: 0 });

  const msg = chat.createMsgLimiter(() => now);
  for (let i = 0; i < 300; i++) msg.take('user' + i);
  now += chat.MSG_RATE_WINDOW_MS;
  for (let i = 0; i < 300; i++) msg.take('active');
  // 'active' 는 10건만 받아들였고(나머지는 막힘) 다른 사용자 기록은 지워졌다
  expect(msg.size()).toBe(1);
  expect(msg.take('active')).toBe(false);
});

test('살아 있는 키가 maxKeys 를 넘어도 매 호출 전체 정리를 하지 않는다(문턱이 남은 키 × 2 로 오른다)', async () => {
  const { createSlidingWindow } = await import('@/server/sliding-window');
  let now = 0;
  const w = createSlidingWindow(1000, () => now, { pruneEvery: 1_000_000, maxKeys: 100 });
  for (let i = 0; i < 101; i++) w.push('live' + i);
  // 101번째 이후 첫 호출에서 한 번 정리(아무것도 안 지워짐) → 문턱 202
  w.recent('probe');
  expect(w.prunes).toBe(1);
  for (let i = 0; i < 50; i++) w.recent('probe');
  for (let i = 0; i < 100; i++) w.push('more' + i);
  expect(w.prunes).toBe(1);
  expect(w.size).toBe(201);
  // 문턱(202)을 넘으면 다음 호출에서 다시 한 번
  w.push('x1');
  w.push('x2');
  expect(w.prunes).toBe(1);
  w.recent('probe');
  expect(w.prunes).toBe(2);
  // 창이 지나면 정리로 비워지고, 셈은 그대로
  now += 1000;
  for (let i = 0; i < 405; i++) w.push('n' + i);
  expect(w.prunes).toBe(3);
  expect(w.recent('n0')).toHaveLength(1);
  w.clear();
  expect(w.size).toBe(0);
});
