// 계정 단위 로그인 잠금 — IP 단위 제한(Better Auth rateLimit)만으로는 막을 수 없다.
//  · 프록시 신뢰 헤더를 속이거나(AXLAB_TRUST_PROXY_HEADER 미설정) 신뢰할 IP 가 없으면('local') IP 제한이 꺼지거나 우회된다.
//  · 학습자 아이디는 실명이라 추측하기 쉽고, 비밀번호 최소 길이는 6 이다.
// 같은 아이디(이메일·사용자 이름)로 틀린 횟수가 늘수록 잠금이 길어진다 — 5회 1분, 8회 5분, 12회 30분, 20회 이상 1시간.
// 1시간 동안 틀리지 않으면 처음부터. 맞게 로그인하면 지운다. 메모리에만 둔다(서버를 다시 띄우면 비워짐).
// 대가: 남이 일부러 틀려서 그 사람을 잠깐 잠글 수 있다(첫 잠금은 1분이라 수업 중 영향이 작다).
//
// 저장은 **고정 크기 해시 칸**(THROTTLE_BUCKETS)이다 — 아이디마다 항목을 만들지 않는다. 아이디를 프로세스마다 다른 비밀 키의 HMAC 으로 칸에 넣으므로
//  · 메모리가 늘지 않고, 무작위 아이디를 아무리 많이 보내도 밀어낼 항목이 없다(예전의 '가득 차면 오래된 것 삭제'는 피해자의 횟수·잠금을 지울 수 있었다).
//  · 공용 '넘침' 칸이 없다 — 모르는 아이디 전체가 한꺼번에 잠기는 일이 없다(한 칸은 전체의 13만 분의 1).
//  · 칸이 겹쳐도(두 아이디가 같은 칸) 키를 모르는 사람이 일부러 겹치게 만들 수 없다. 우연히 겹치면 두 사람 횟수가 합쳐질 뿐이다(수업 규모에서는 드묾).
//  · 칸마다 마지막으로 틀린 아이디의 꼬리표(독립 해시 32비트)와 '섞임' 표시를 둔다. 맞게 로그인한 아이디의 꼬리표가 같고, 한 시간 안에 이 칸에서 다른 아이디가 틀린 적이 없을 때만
//    칸을 비운다 — 같은 칸에 걸린 다른 아이디(예: 가입해 둔 충돌 계정)가 먼저 한 번 틀려 꼬리표를 바꾼 뒤 성공해 피해자의 횟수·잠금을 지우는 우회(충돌 오라클)를 막는다.
//    대신 우연히 칸이 겹친 두 사람이 모두 틀렸다면 서로의 성공이 칸을 비우지 못한다(최대 1시간, 안전한 쪽).
// 같은 아이디는 동시에 한 건만 확인한다(begin → fail/success/release). 검사와 기록 사이의 틈에 병렬 요청 수십 개를 한꺼번에 보내
// 잠금이 걸리기 전에 추측을 쏟아붓는 것(TOCTOU)을 막는다. 끝나지 않은 표시는 INFLIGHT_STALE_MS 뒤 저절로 풀려 영구 잠금이 되지 않는다.
import { createHmac, randomBytes } from 'node:crypto';

export const THROTTLE_RESET_MS = 60 * 60 * 1000;
export const THROTTLE_BUCKETS = 1 << 17; // 131,072칸(약 2.5MB)
export const THROTTLE_LOCK_FROM = 5; // 이 횟수부터 잠금
export const INFLIGHT_STALE_MS = 20_000;
const MINUTE = 60_000;
const STEPS: ReadonlyArray<readonly [number, number]> = [
  [20, 60 * MINUTE],
  [12, 30 * MINUTE],
  [8, 5 * MINUTE],
  [THROTTLE_LOCK_FROM, 1 * MINUTE],
];

export const lockMsFor = (fails: number): number => (STEPS.find(([n]) => fails >= n)?.[1] ?? 0);

export type BeginResult = { ok: true } | { ok: false; reason: 'locked'; retryAfter: number } | { ok: false; reason: 'busy' };

export function createLoginThrottle(clock: () => number = Date.now, secret: Buffer = randomBytes(16)) {
  const fails = new Uint16Array(THROTTLE_BUCKETS);
  const lastFailAt = new Float64Array(THROTTLE_BUCKETS);
  const lockedUntil = new Float64Array(THROTTLE_BUCKETS);
  const lastTag = new Uint32Array(THROTTLE_BUCKETS); // 칸에 마지막으로 틀린 아이디의 꼬리표
  const mixed = new Uint8Array(THROTTLE_BUCKETS); // 1 = 한 시간 안에 이 칸에서 서로 다른 아이디가 틀렸다
  const inflight = new Map<string, number>(); // 정규화한 아이디 → 확인을 시작한 시각(동시 요청 수만큼만 — 끝나면 지움)
  const norm = (id: string) => id.trim().toLowerCase().slice(0, 254);
  // 한 번의 HMAC 로 칸 번호(앞 4바이트)와 꼬리표(다음 4바이트)를 함께 얻는다 — 둘이 모두 같은 다른 아이디는 키 없이 만들 수 없다(약 49비트)
  const locate = (key: string): { i: number; tag: number } => {
    const d = createHmac('sha256', secret).update(key).digest();
    return { i: d.readUInt32BE(0) & (THROTTLE_BUCKETS - 1), tag: d.readUInt32BE(4) };
  };
  const slot = (key: string) => locate(key).i;

  return {
    /** 확인을 시작한다. 잠겨 있으면 locked(남은 초), 같은 아이디가 이미 확인 중이면 busy. 그 밖에는 ok(이 아이디를 확인 중으로 표시 — 끝나면 fail/success/release) */
    begin(id: string): BeginResult {
      const key = norm(id);
      if (!key) return { ok: true };
      const now = clock();
      const left = lockedUntil[slot(key)] - now;
      if (left > 0) return { ok: false, reason: 'locked', retryAfter: Math.ceil(left / 1000) };
      const started = inflight.get(key);
      if (started !== undefined && now - started < INFLIGHT_STALE_MS) return { ok: false, reason: 'busy' };
      inflight.set(key, now);
      return { ok: true };
    },
    /** 잠겨 있으면 남은 초(올림), 아니면 0 — 표시·시험용(시작 표시는 하지 않는다) */
    retryAfter(id: string): number {
      const key = norm(id);
      if (!key) return 0;
      const left = lockedUntil[slot(key)] - clock();
      return left > 0 ? Math.ceil(left / 1000) : 0;
    },
    release(id: string): void {
      inflight.delete(norm(id));
    },
    fail(id: string): void {
      const key = norm(id);
      if (!key) return;
      inflight.delete(key);
      const { i, tag } = locate(key);
      const now = clock();
      const alive = fails[i] > 0 && now - lastFailAt[i] < THROTTLE_RESET_MS;
      if (!alive) mixed[i] = 0;
      else if (lastTag[i] !== tag) mixed[i] = 1;
      lastTag[i] = tag;
      const n = alive ? Math.min(fails[i] + 1, 0xffff) : 1;
      fails[i] = n;
      lastFailAt[i] = now;
      lockedUntil[i] = now + lockMsFor(n);
    },
    success(id: string): void {
      const key = norm(id);
      if (!key) return;
      inflight.delete(key);
      const { i, tag } = locate(key);
      if (mixed[i] === 1 || lastTag[i] !== tag) return; // 마지막으로 틀린 사람이 아니거나 다른 아이디도 틀린 칸이면 비우지 않는다(충돌 계정의 성공으로 남의 잠금을 풀지 못하게)
      fails[i] = 0;
      lastFailAt[i] = 0;
      lockedUntil[i] = 0;
    },
    clear: () => {
      fails.fill(0);
      lastFailAt.fill(0);
      lockedUntil.fill(0);
      lastTag.fill(0);
      mixed.fill(0);
      inflight.clear();
    },
    /** 지금 횟수가 남아 있는(한 시간 안에 틀린) 칸 수 — 시험·관찰용(O(칸 수)) */
    activeBuckets: (): number => {
      const now = clock();
      let n = 0;
      for (let i = 0; i < THROTTLE_BUCKETS; i++) if (fails[i] > 0 && now - lastFailAt[i] < THROTTLE_RESET_MS) n++;
      return n;
    },
    inflightSize: () => inflight.size,
  };
}
export type LoginThrottle = ReturnType<typeof createLoginThrottle>;

const g = globalThis as unknown as { __axlabLoginThrottle?: LoginThrottle };
export const loginThrottle: LoginThrottle = (g.__axlabLoginThrottle ??= createLoginThrottle());
