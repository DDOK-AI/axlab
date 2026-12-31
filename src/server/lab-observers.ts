import { currentSeat, labObservation } from './seat-access';
import { emitToUser } from './realtime';
import { log } from './log';

// "강사가 보고 있음" 알림 — 강사·보조강사가 실습을 보면 수강생에게 lab:observed {labId, by} 를 보는 사람마다 OBSERVE_INTERVAL_MS 에 한 번.
// 다 보면(그 자리 WS 없음 + OBSERVE_INTERVAL_MS 동안 HTTP 없음, 또는 착석 바뀜) lab:observed-end {labId, by} — 실습 프록시가 20초마다 sweep.

export const OBSERVE_INTERVAL_MS = 30_000;

export class LabObservers {
  private readonly observed = new Map<string, number>();
  // 지금 보고 있다고 알린 (자리, 강사) — 다 보면 lab:observed-end
  private readonly watching = new Map<string, { labId: string; viewerUserId: string; ownerUserId: string; by: string; lastAt: number }>();

  constructor(private readonly now: () => number) {}

  /** 강사·보조강사의 요청 하나(HTTP·WS 업그레이드) */
  observe(labId: string, viewerUserId: string): void {
    const now = this.now();
    const key = labId + '|' + viewerUserId;
    const w = this.watching.get(key);
    if (w) w.lastAt = now;
    const last = this.observed.get(key);
    if (last !== undefined && now - last < OBSERVE_INTERVAL_MS) return;
    if (this.observed.size > 1000) for (const [k, t] of this.observed) if (now - t >= OBSERVE_INTERVAL_MS && !this.watching.has(k)) this.observed.delete(k);
    this.observed.set(key, now);
    try {
      const o = labObservation(labId, viewerUserId);
      if (!o) return;
      // 보는 사람이 바뀐 착석의 새 사람에게 알리면 이전 사람의 띠는 먼저 거둔다
      if (w && w.ownerUserId !== o.ownerUserId) emitToUser(w.ownerUserId, 'lab:observed-end', { labId, by: w.by });
      this.watching.set(key, { labId, viewerUserId, ownerUserId: o.ownerUserId, by: o.viewerName, lastAt: now });
      emitToUser(o.ownerUserId, 'lab:observed', { labId, by: o.viewerName });
    } catch (e) {
      log.error('[lab] observed', { err: e });
    }
  }

  /**
   * 다 본 강사를 수강생에게 알린다(lab:observed-end {labId, by}): 그 사람의 브라우저 WS(viewers)가 그 자리에 하나도 없고
   * 마지막 HTTP 요청도 OBSERVE_INTERVAL_MS 넘게 없거나, 착석이 바뀌었으면. 알린 수.
   */
  sweep(viewers: Array<[labId: string, userId: string]>): number {
    if (!this.watching.size) return 0;
    const now = this.now();
    const viewing = new Set(viewers.map(([labId, userId]) => labId + '|' + userId));
    let n = 0;
    for (const [key, w] of this.watching) {
      let owner: string | null = null;
      try {
        owner = currentSeat(w.labId)?.userId ?? null;
      } catch (e) {
        log.error('[lab] observers', { err: e });
      }
      const active = owner === w.ownerUserId && (viewing.has(key) || now - w.lastAt < OBSERVE_INTERVAL_MS);
      if (active) continue;
      this.watching.delete(key);
      this.observed.delete(key);
      emitToUser(w.ownerUserId, 'lab:observed-end', { labId: w.labId, by: w.by });
      n++;
    }
    return n;
  }
}
