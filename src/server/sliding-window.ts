// 슬라이딩 윈도 기록(메모리 — 단일 프로세스): 키마다 시각 목록을 두고, "지금 - 기록 < windowMs" 인 것만 센다.
// 설정 코드(setup.ts)·PIN 입장(courses.ts)·메시지(chat.ts) 제한기가 저장과 정리만 함께 쓰고, 정책(키·한도·잠금)은 각자 정한다.
//
// 정리: 키를 다시 볼 때 그 키의 오래된 기록을 지운다. 다시 오지 않는 키(한 번 실패하고 떠난 IP 등)가 쌓이지 않게,
// 기록·조회가 pruneEvery 번 쌓이거나 키가 문턱(처음 maxKeys, 정리 뒤 max(maxKeys, 남은 키 × 2))을 넘으면 전체를 한 번 훑는다(기회적 정리 — 타이머 없음).
// 정리는 창이 지난 기록만 지우므로 어떤 키의 셈(한도 판단)도 바꾸지 않는다.

export interface SlidingWindowOptions {
  /** 이만큼 기록·조회하면 전체 정리(기본 256) */
  pruneEvery?: number;
  /** 키가 이보다 많아지면 전체 정리(기본 1000) */
  maxKeys?: number;
  /** 전체 정리 때 함께 부른다(제한기가 따로 둔 잠금 표 정리 등) */
  onPrune?: (now: number) => void;
}

export interface SlidingWindow {
  /** 창 안의 기록(오래된 것은 지운다). 돌려준 배열을 바꾸지 말 것. now 를 주지 않으면 clock() */
  recent(key: string, now?: number): number[];
  /** 지금(now 또는 clock()) 시각을 기록하고 창 안의 기록 수를 돌려준다 */
  push(key: string, now?: number): number;
  /** 키의 기록을 지운다 */
  delete(key: string): void;
  /** 모든 키의 오래된 기록을 지운다 */
  prune(): void;
  clear(): void;
  /** 기록이 남은 키 수(테스트·관찰용) */
  readonly size: number;
  /** 전체 정리 횟수(테스트·관찰용) */
  readonly prunes: number;
}

export function createSlidingWindow(windowMs: number, clock: () => number, opts: SlidingWindowOptions = {}): SlidingWindow {
  const pruneEvery = opts.pruneEvery ?? 256;
  const maxKeys = opts.maxKeys ?? 1000;
  const hits = new Map<string, number[]>();
  let ops = 0;
  // 키 수로 정리하는 문턱 — 정리 뒤 남은 키의 2배(최소 maxKeys)로 올려, 살아 있는 키가 많을 때 매 호출 전체 정리를 막는다
  let sizeLimit = maxKeys;
  let prunes = 0;

  const prune = () => {
    ops = 0;
    prunes++;
    const now = clock();
    for (const [k, list] of hits) {
      const keep = list.filter((t) => now - t < windowMs);
      if (keep.length) hits.set(k, keep);
      else hits.delete(k);
    }
    sizeLimit = Math.max(maxKeys, hits.size * 2);
    opts.onPrune?.(now);
  };
  // 매 호출: 횟수·크기가 넘으면 전체 정리
  const tick = () => {
    if (++ops >= pruneEvery || hits.size > sizeLimit) prune();
  };
  const fresh = (key: string, now: number) => {
    const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (list.length) hits.set(key, list);
    else hits.delete(key);
    return list;
  };

  return {
    recent(key, now) {
      tick();
      return fresh(key, now ?? clock());
    },
    push(key, now) {
      tick();
      const t = now ?? clock();
      const list = fresh(key, t).concat([t]);
      hits.set(key, list);
      return list.length;
    },
    delete(key) {
      hits.delete(key);
    },
    prune,
    clear() {
      hits.clear();
      ops = 0;
      sizeLimit = maxKeys;
    },
    get size() {
      return hits.size;
    },
    get prunes() {
      return prunes;
    },
  };
}
