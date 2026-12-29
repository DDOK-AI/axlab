// 손바닥 무시(판서 캔버스) — 순수 로직(DOM 없음). 펜을 쓰는 동안(최근 PALM_MS) 손가락 터치는 무시, 두 손가락 터치는 그리지 않고,
// 손바닥으로 시작한 터치 획 위에 펜이 내려오면 터치 획을 버린다.
// 화면에 닿아 있는 손가락 기록은 떼기·취소·캔버스 이탈·캡처 상실·창 전체의 pointerup/pointercancel 어느 것으로도 지운다 —
// 무시한 손가락을 캔버스 밖에서 떼어 up 이 캔버스에 오지 않아도 다음 한 손가락이 "두 손가락"으로 남지 않게(2026-11-02 리뷰).

/** 펜을 마지막으로 본 뒤 이 시간 안의 손가락 터치는 손바닥으로 보고 무시한다. */
export const PALM_MS = 1500;

export type PalmVerdict = 'ignore' | 'cancel-touch' | 'ok';

/** 이 pointerdown 을 어떻게 할까(시험용 순수 함수). touches = 이 손가락을 포함해 지금 닿아 있는 손가락 수. */
export function rejectPointer(
  type: string, now: number,
  s: { penAt: number; touches: number; activeType: string | null },
): PalmVerdict {
  if (type === 'touch') {
    if (now - s.penAt < PALM_MS) return 'ignore';
    if (s.touches > 1) return s.activeType === 'touch' ? 'cancel-touch' : 'ignore'; // 두 손가락 — 그리지 않는다
    return 'ok';
  }
  if (type === 'pen' && s.activeType === 'touch') return 'cancel-touch';
  return 'ok';
}

export interface PointerLike { pointerType: string; pointerId: number; timeStamp: number }

/** 펜 시각 + 닿아 있는 손가락 모음. */
export function createPalmGuard() {
  let penAt = -Infinity;
  const touches = new Set<number>();
  const seen = (e: PointerLike) => { if (e.pointerType === 'pen') penAt = e.timeStamp; };
  return {
    /** pointerdown: 기록하고 판정. activeType = 지금 획을 잡고 있는 포인터 종류(없으면 null). */
    down(e: PointerLike, activeType: string | null): PalmVerdict {
      seen(e);
      if (e.pointerType === 'touch') touches.add(e.pointerId);
      return rejectPointer(e.pointerType, e.timeStamp, { penAt, touches: touches.size, activeType });
    },
    /** pointermove(떠 있는 펜 포함) — 펜 시각만 */
    move(e: PointerLike): void { seen(e); },
    /** 떼기·취소·이탈·캡처 상실·창 pointerup — 그 손가락을 지운다 */
    release(e: PointerLike): void {
      seen(e);
      touches.delete(e.pointerId);
    },
    get touches(): number { return touches.size; },
  };
}
export type PalmGuard = ReturnType<typeof createPalmGuard>;
