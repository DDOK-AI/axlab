import { createSlidingWindow } from './sliding-window';

// 자리 등록·페어 실패 제한기(메모리 — 단일 프로세스). devices.ts 가 쓰고, 공개 이름은 devices.ts 가 다시 내보낸다.
// 회사 교육장은 NAT IP 하나 뒤에 반 전체(30~40명)가 있을 수 있다 — 다시 시도까지 감안해 IP 당 등록 10분 60회.
export const REGISTER_WINDOW_MS = 10 * 60 * 1000;
export const REGISTER_MAX_PER_IP = 60;
// IP 를 모를 때('local' — 프록시 헤더 없음 등)는 IP 한도 대신 전체 등록 빈도
export const REGISTER_MAX_UNKNOWN_IP = 300;
export const PAIR_FAIL_WINDOW_MS = 10 * 60 * 1000;
export const PAIR_MAX_FAILS_PER_USER = 10;
export const PAIR_MAX_FAILS_PER_IP = 200;

// IP 를 모를 때('local')는 IP 한도를 쓰지 않는다(교육장 전체가 한 칸으로 묶이지 않게) — 총수 제한·사용자 한도는 그대로.
export function createDeviceLimiter(clock: () => number = Date.now) {
  let now = clock;
  const reg = createSlidingWindow(REGISTER_WINDOW_MS, () => now());
  const fails = createSlidingWindow(PAIR_FAIL_WINDOW_MS, () => now());
  const known = (ip: string) => ip !== 'local';
  return {
    /** 등록 한 번을 센다. 한도를 넘으면 false */
    register(ip: string): boolean {
      const [key, max] = known(ip) ? ['ip|' + ip, REGISTER_MAX_PER_IP] : ['unknown-ip', REGISTER_MAX_UNKNOWN_IP];
      if (reg.recent(key).length >= max) return false;
      reg.push(key);
      return true;
    },
    pairBlocked(ip: string, userId: string): boolean {
      if (fails.recent('user|' + userId).length >= PAIR_MAX_FAILS_PER_USER) return true;
      return known(ip) && fails.recent('ip|' + ip).length >= PAIR_MAX_FAILS_PER_IP;
    },
    /** 실패 하나. countIp=false(화면 미리보기)면 사용자 칸만 센다 */
    pairFail(ip: string, userId: string, countIp = true): void {
      fails.push('user|' + userId);
      if (countIp && known(ip)) fails.push('ip|' + ip);
    },
    reset(): void {
      reg.clear();
      fails.clear();
    },
    setClock(c: () => number): void {
      now = c;
    },
  };
}
export type DeviceLimiter = ReturnType<typeof createDeviceLimiter>;

const g = globalThis as unknown as { __axlabDeviceLimiter?: DeviceLimiter };
export const deviceLimiter: DeviceLimiter = (g.__axlabDeviceLimiter ??= createDeviceLimiter());
