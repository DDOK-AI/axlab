// 판서 다시보기 시간 계산 — 순수 로직(DOM·네트워크 없음).
// 서버(/api/courses/<id>/ink/replay)는 저장 시각 기준 offsetMs 를 준다. 화면은 여기서
//  1) 긴 빈 구간(3초 초과)을 1초로 줄여 재생 시각표(starts)를 만들고,
//  2) 재생 시각 t 에서 각 획이 얼마나 그려졌는지(진행률)로 일부만 그린 획을 만든다.
// 획의 실제 그린 시간은 저장하지 않으므로 획마다 고정 400ms 에 걸쳐 그려진다.
import type { Pt, Stroke } from './strokes';

export const REPLAY_GAP_LIMIT_MS = 3000;
export const REPLAY_GAP_SHORT_MS = 1000;
export const REPLAY_STROKE_MS = 400;
export const REPLAY_SPEEDS = [1, 2, 4] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** 저장 시각 offset(오름차순) → 재생 시각표. 앞 획과 3초보다 더 떨어진 획은 1초 뒤로 당긴다. 첫 획은 0. */
export function compressStarts(offsets: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < offsets.length; i++) {
    if (i === 0) { out.push(0); continue; }
    const gap = Math.max(0, offsets[i] - offsets[i - 1]);
    out.push(out[i - 1] + (gap > REPLAY_GAP_LIMIT_MS ? REPLAY_GAP_SHORT_MS : gap));
  }
  return out;
}

/** 전체 길이(ms): 마지막 획이 다 그려질 때까지. 획이 없으면 0. */
export function replayDuration(starts: readonly number[]): number {
  return starts.length ? starts[starts.length - 1] + REPLAY_STROKE_MS : 0; // 시각표는 늘지 않는 순서
}

/** 재생 시각 t 에서 한 획의 진행률(0..1). 0 이면 아직 시작 전. */
export function strokeProgress(start: number, t: number): number {
  return Math.min(1, Math.max(0, (t - start) / REPLAY_STROKE_MS));
}

/** 재생 시각 t 를 [0, duration] 안으로. */
export const clampTime = (t: number, duration: number): number => Math.min(Math.max(0, t), duration);

/** 실제로 dtMs 가 흘렀을 때 재생 시각 — 배속을 곱하고 끝에서 멈춘다. */
export const advanceTime = (t: number, dtMs: number, speed: number, duration: number): number => clampTime(t + dtMs * speed, duration);

/** 끝까지 재생했다. */
export const replayEnded = (t: number, duration: number): boolean => duration > 0 && t >= duration;

const lerp = (a: Pt, b: Pt, f: number): Pt => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];

/**
 * 진행률 p(0..1)만큼 그려진 획. p ≤ 0 이면 null(그리지 않음), p ≥ 1 이면 원래 획.
 * 자유 곡선은 점을 앞에서부터 길이(점 번호) 비율만큼 — 마지막 점은 다음 점 사이를 보간, 직선·네모는 끝점이 따라가며 늘고,
 * 텍스트는 시작과 함께 나타난다.
 */
export function partialStroke(st: Stroke, p: number): Stroke | null {
  if (!(p > 0)) return null;
  if (p >= 1 || st.kind === 'text' || st.pts.length < 2) return st;
  if (st.kind === 'line' || st.kind === 'rect') return { ...st, pts: [st.pts[0], lerp(st.pts[0], st.pts[1], p)] };
  const pos = p * (st.pts.length - 1);
  const i = Math.floor(pos);
  const pts = st.pts.slice(0, i + 1);
  const f = pos - i;
  if (f > 0 && i + 1 < st.pts.length) pts.push(lerp(st.pts[i], st.pts[i + 1], f));
  return { ...st, pts };
}

/** 'm:ss' 표기. */
export function fmtClock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 재생 시각 t 에서: done = 다 그려진 획 수(앞에서부터), started = 시작한 획 수. done..started-1 이 그리는 중. 시각표는 오름차순. */
export function replayCounts(starts: readonly number[], t: number): { done: number; started: number } {
  const lower = (pred: (s: number) => boolean): number => {
    let lo = 0, hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pred(starts[mid])) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  return { done: lower((s) => s + REPLAY_STROKE_MS <= t), started: lower((s) => s <= t) };
}
