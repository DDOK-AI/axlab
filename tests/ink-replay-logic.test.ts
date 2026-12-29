import { describe, expect, test } from 'vitest';
import { REPLAY_STROKE_MS, replayCounts, advanceTime, clampTime, compressStarts, fmtClock, partialStroke, replayDuration, replayEnded, strokeProgress } from '@/lib/ink/replay';
import type { Stroke } from '@/lib/ink/strokes';

describe('재생 시각표', () => {
  test('첫 획은 0, 3초 이하 간격은 그대로', () => {
    expect(compressStarts([])).toEqual([]);
    expect(compressStarts([7_000])).toEqual([0]);
    expect(compressStarts([100, 600, 3_600])).toEqual([0, 500, 3_500]); // 정확히 3초는 줄이지 않는다
  });
  test('3초 넘게 쉰 구간은 1초로 — 여러 번이어도 누적', () => {
    expect(compressStarts([0, 3_001, 10_000, 10_200, 60_000])).toEqual([0, 1_000, 2_000, 2_200, 3_200]);
  });
  test('길이 = 마지막 획 시작 + 400ms, 획이 없으면 0', () => {
    expect(replayDuration([])).toBe(0);
    expect(replayDuration([0, 500, 1_500])).toBe(1_500 + REPLAY_STROKE_MS);
  });
});

describe('진행률·시각 진행', () => {
  test('획 진행률은 시작 전 0, 400ms 에 걸쳐 1', () => {
    expect(strokeProgress(1_000, 999)).toBe(0);
    expect(strokeProgress(1_000, 1_200)).toBeCloseTo(0.5);
    expect(strokeProgress(1_000, 1_400)).toBe(1);
    expect(strokeProgress(1_000, 9_999)).toBe(1);
  });
  test('배속을 곱하고 끝에서 멈춘다', () => {
    expect(advanceTime(0, 100, 1, 5_000)).toBe(100);
    expect(advanceTime(0, 100, 2, 5_000)).toBe(200);
    expect(advanceTime(0, 100, 4, 5_000)).toBe(400);
    expect(advanceTime(4_900, 100, 4, 5_000)).toBe(5_000);
  });
  test('탐색 범위 고정·끝 판정', () => {
    expect(clampTime(-5, 1_000)).toBe(0);
    expect(clampTime(2_000, 1_000)).toBe(1_000);
    expect(replayEnded(1_000, 1_000)).toBe(true);
    expect(replayEnded(999, 1_000)).toBe(false);
    expect(replayEnded(0, 0)).toBe(false);
  });
  test('시계 표기', () => {
    expect(fmtClock(0)).toBe('0:00');
    expect(fmtClock(65_900)).toBe('1:05');
    expect(fmtClock(-1)).toBe('0:00');
  });
});

describe('일부만 그린 획', () => {
  const path: Stroke = { tool: 'pen', kind: 'path', color: '#000', pts: [[0, 0], [0.2, 0], [0.2, 0.4]] };
  test('시작 전 null, 끝나면 원래 획', () => {
    expect(partialStroke(path, 0)).toBeNull();
    expect(partialStroke(path, 1)).toBe(path);
  });
  test('자유 곡선: 점 번호 비율로 앞에서부터, 마지막 점은 보간', () => {
    expect(partialStroke(path, 0.5)!.pts).toEqual([[0, 0], [0.2, 0]]);
    expect(partialStroke(path, 0.25)!.pts).toEqual([[0, 0], [0.1, 0]]);
    expect(partialStroke(path, 0.75)!.pts[2][0]).toBeCloseTo(0.2);
    expect(partialStroke(path, 0.75)!.pts[2][1]).toBeCloseTo(0.2);
  });
  test('직선·네모는 끝점이 늘고, 텍스트·한 점 획은 바로 나타난다', () => {
    const line: Stroke = { tool: 'line', kind: 'line', color: '#000', pts: [[0.1, 0.1], [0.5, 0.3]] };
    const half = partialStroke(line, 0.5)!.pts;
    expect(half[0]).toEqual([0.1, 0.1]);
    expect(half[1][0]).toBeCloseTo(0.3);
    expect(half[1][1]).toBeCloseTo(0.2);
    const rect: Stroke = { ...line, tool: 'rect', kind: 'rect' };
    expect(partialStroke(rect, 0.5)!.pts[1][0]).toBeCloseTo(0.3);
    const text: Stroke = { tool: 'text', kind: 'text', color: '#000', pts: [[0.1, 0.1]], text: '가' };
    expect(partialStroke(text, 0.1)).toBe(text);
    const dot: Stroke = { tool: 'pen', kind: 'path', color: '#000', pts: [[0.1, 0.1]] };
    expect(partialStroke(dot, 0.1)).toBe(dot);
  });
});

describe('replayCounts', () => {
  const starts = [0, 100, 100, 1_000];
  test('다 그려진 획 수와 시작한 획 수', () => {
    expect(replayCounts(starts, -1)).toEqual({ done: 0, started: 0 });
    expect(replayCounts(starts, 0)).toEqual({ done: 0, started: 1 });
    expect(replayCounts(starts, 400)).toEqual({ done: 1, started: 3 });
    expect(replayCounts(starts, 500)).toEqual({ done: 3, started: 3 });
    expect(replayCounts(starts, 1_400)).toEqual({ done: 4, started: 4 });
    expect(replayCounts([], 5)).toEqual({ done: 0, started: 0 });
  });
});
