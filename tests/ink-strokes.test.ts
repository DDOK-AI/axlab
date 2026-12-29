import { describe, expect, it } from 'vitest';
import {
  INK_MAX_POINTS, QUANT, bbox, decodeDelta, dequantize, distSeg, drawStroke, encodeDelta, hitIndex, hitStroke,
  lastQuantized, quantize, simplifyPts, simplifyStroke, smoothPoint, textBox, translateStroke,
  type InkCtx, type Pt, type Stroke,
} from '@/lib/ink/strokes';

const A = 0.5625; // 16:9

describe('quantize', () => {
  it('왕복 오차가 1/4096 이하', () => {
    for (let i = 0; i <= 5000; i++) {
      const v = i / 5000 + Math.sin(i) * 1e-4;
      expect(Math.abs(dequantize(quantize(v)) - v)).toBeLessThanOrEqual(1 / QUANT);
    }
  });
  it('0 과 1 은 정확히 보존', () => {
    expect(dequantize(quantize(0))).toBe(0);
    expect(dequantize(quantize(1))).toBe(1);
  });
});

describe('delta encoding', () => {
  const pts: Pt[] = [[0.1, 0.2], [0.1003, 0.2004], [0.5, 0.9], [0.49, 0.1], [1, 1]];
  it('왕복: 양자화 격자에서 정확히 같고 원본과 1/4096 이내', () => {
    const back = decodeDelta(encodeDelta(pts));
    expect(back).toHaveLength(pts.length);
    back.forEach((p, i) => {
      expect(p[0]).toBe(dequantize(quantize(pts[i][0])));
      expect(Math.abs(p[0] - pts[i][0])).toBeLessThanOrEqual(1 / QUANT);
      expect(Math.abs(p[1] - pts[i][1])).toBeLessThanOrEqual(1 / QUANT);
    });
  });
  it('첫 점 이후는 델타(작은 정수)', () => {
    const flat = encodeDelta([[0.1, 0.1], [0.1, 0.1], [0.1001, 0.1]]);
    expect(flat.slice(2)).toEqual([0, 0, 0, 0]);
  });
  it('origin 으로 이어 보낸 묶음이 한 번에 보낸 것과 같다', () => {
    const first = pts.slice(0, 2), rest = pts.slice(2);
    const joined = [...decodeDelta(encodeDelta(first)), ...decodeDelta(encodeDelta(rest, lastQuantized(first)), lastQuantized(first))];
    expect(joined).toEqual(decodeDelta(encodeDelta(pts)));
  });
  it('빈 입력·홀수 길이', () => {
    expect(encodeDelta([])).toEqual([]);
    expect(decodeDelta([])).toEqual([]);
    expect(decodeDelta([1, 2, 3])).toHaveLength(1);
    expect(lastQuantized([])).toBeUndefined();
  });
});

describe('delta 추가 케이스', () => {
  it('음수 델타(되돌아가는 획)가 명시적으로 음수 정수로 인코딩된다', () => {
    const flat = encodeDelta([[0.5, 0.5], [0.25, 0.1]]);
    expect(flat[2]).toBe(quantize(0.25) - quantize(0.5));
    expect(flat[2]).toBeLessThan(0);
    expect(flat[3]).toBeLessThan(0);
  });
  it('5,000점 왕복(스프레드 없이)·격자에서 정확', () => {
    const pts: Pt[] = Array.from({ length: INK_MAX_POINTS }, (_, i) => [0.5 + 0.4 * Math.sin(i / 37), 0.5 + 0.4 * Math.cos(i / 53)] as Pt);
    const back = decodeDelta(encodeDelta(pts));
    expect(back).toHaveLength(INK_MAX_POINTS);
    back.forEach((p, i) => {
      expect(p).toEqual([dequantize(quantize(pts[i][0])), dequantize(quantize(pts[i][1]))]);
    });
  });
  it('범위 밖 좌표는 clamp 하지 않고 그대로 왕복(검증은 서버 몫)', () => {
    const pts: Pt[] = [[-0.2, 1.5], [1.2, -0.3]];
    const back = decodeDelta(encodeDelta(pts));
    expect(back[0][0]).toBeLessThan(0);
    expect(back[0][1]).toBeGreaterThan(1);
    back.forEach((p, i) => {
      expect(Math.abs(p[0] - pts[i][0])).toBeLessThanOrEqual(1 / QUANT);
      expect(Math.abs(p[1] - pts[i][1])).toBeLessThanOrEqual(1 / QUANT);
    });
  });
});

describe('simplifyPts', () => {
  const line: Pt[] = Array.from({ length: 200 }, (_, i) => [i / 199, 0.5 + (i % 2 ? 1e-5 : -1e-5)] as Pt);
  it('거의 직선이면 양끝만 남는다', () => {
    const s = simplifyPts(line, 0.001);
    expect(s).toEqual([line[0], line[199]]);
  });
  it('꺾임(형태)은 유지하고 점 수는 줄인다', () => {
    const v: Pt[] = [];
    for (let i = 0; i <= 100; i++) v.push([i / 200, i / 200]);
    for (let i = 1; i <= 100; i++) v.push([0.5 + i / 200, 0.5 - i / 200]);
    const s = simplifyPts(v, 0.002);
    expect(s.length).toBeLessThan(v.length / 10);
    expect(s).toContainEqual([0.5, 0.5]);
    expect(s[0]).toEqual(v[0]);
    expect(s[s.length - 1]).toEqual(v[v.length - 1]);
  });
  it('2점 이하는 그대로', () => {
    const two: Pt[] = [[0, 0], [1, 1]];
    expect(simplifyPts(two, 0.1)).toBe(two);
  });
  it('simplifyStroke 는 path 만 줄인다', () => {
    const path: Stroke = { tool: 'pen', kind: 'path', color: '#000', pts: line };
    const rect: Stroke = { tool: 'rect', kind: 'rect', color: '#000', pts: [[0, 0], [1, 1]] };
    expect(simplifyStroke(path).pts.length).toBe(2);
    expect(simplifyStroke(rect)).toBe(rect);
  });
});

describe('distSeg / hitStroke', () => {
  const pen = (pts: Pt[]): Stroke => ({ tool: 'pen', kind: 'path', color: '#000', pts });
  it('distSeg: 끝점 밖은 끝점까지 거리, aspect 로 y 보정', () => {
    expect(distSeg([0.5, 0], [0, 0], [0.25, 0], A)).toBeCloseTo(0.25, 10);
    expect(distSeg([0.1, 0.2], [0, 0], [1, 0], A)).toBeCloseTo(0.2 * A, 10);
  });
  it('경계: 반경 0.028 안쪽은 적중, 바깥은 아님', () => {
    const st = pen([[0.2, 0.5], [0.8, 0.5]]);
    const dy = 0.027 / A, dyOut = 0.029 / A;
    expect(hitStroke(st, [0.5, 0.5 + dy], A)).toBe(true);
    expect(hitStroke(st, [0.5, 0.5 + dyOut], A)).toBe(false);
  });
  it('점 하나 획', () => {
    const st = pen([[0.3, 0.3]]);
    expect(hitStroke(st, [0.31, 0.3], A)).toBe(true);
    expect(hitStroke(st, [0.4, 0.3], A)).toBe(false);
  });
  it('사각형은 테두리만 적중(안쪽 중앙은 아님)', () => {
    const r: Stroke = { tool: 'rect', kind: 'rect', color: '#000', pts: [[0.2, 0.2], [0.8, 0.8]] };
    expect(hitStroke(r, [0.5, 0.2], A)).toBe(true);
    expect(hitStroke(r, [0.8, 0.5], A)).toBe(true);
    expect(hitStroke(r, [0.5, 0.5], A)).toBe(false);
  });
  it('텍스트는 상자 + 여유 0.012', () => {
    const t: Stroke = { tool: 'text', kind: 'text', color: '#000', pts: [[0.1, 0.1]], text: '가나다' };
    const b = textBox(t, A);
    expect(hitStroke(t, [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], A)).toBe(true);
    expect(hitStroke(t, [b.x1 + 0.011, b.y0], A)).toBe(true);
    expect(hitStroke(t, [b.x1 + 0.013, b.y0], A)).toBe(false);
  });
  it('textBox: 한글은 라틴보다 넓고 size·줄 수·aspect 에 비례', () => {
    const base = { pts: [[0, 0]] as Pt[] };
    const ko = textBox({ ...base, text: '가나' }, A), en = textBox({ ...base, text: 'ab' }, A);
    expect(ko.x1).toBeGreaterThan(en.x1);
    const big = textBox({ ...base, text: '가나', size: 2 }, A);
    expect(big.x1).toBeCloseTo(ko.x1 * 2, 10);
    const two = textBox({ ...base, text: '가나\n가나' }, A);
    expect(two.y1).toBeCloseTo(ko.y1 * 2, 10);
    expect(textBox({ ...base, text: '가나' }, 0.5).y1).toBeGreaterThan(ko.y1); // 납작한 교안일수록 y 정규화 높이가 커진다
  });
  it('hitIndex 는 위(뒤)에 있는 획을 먼저, accept 로 거른다', () => {
    const a = { ...pen([[0, 0.5], [1, 0.5]]), id: 'a' }, b = { ...pen([[0, 0.5], [1, 0.5]]), id: 'b' };
    expect(hitIndex([a, b], [0.5, 0.5], A)).toBe(1);
    expect(hitIndex([a, b], [0.5, 0.5], A, (s) => s.id === 'a')).toBe(0);
    expect(hitIndex([a, b], [0.5, 0.9], A)).toBe(-1);
  });
});

describe('bbox / translate / smooth', () => {
  it('bbox', () => {
    expect(bbox([])).toBeNull();
    expect(bbox([{ pts: [[0.2, 0.9], [0.4, 0.1]] }, { pts: [[0.8, 0.5]] }])).toEqual({ x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.9 });
  });
  it('translateStroke 는 원본을 바꾸지 않는다', () => {
    const s: Stroke = { tool: 'pen', kind: 'path', color: '#000', pts: [[0.1, 0.1]] };
    expect(translateStroke(s, 0.1, 0.2).pts).toEqual([[0.2, 0.30000000000000004]]);
    expect(s.pts).toEqual([[0.1, 0.1]]);
  });
  it('smoothPoint: 최근 4개 평균, 원본 버퍼에 쌓인다', () => {
    const raw: Pt[] = [];
    expect(smoothPoint(raw, [0, 0])).toEqual([0, 0]);
    smoothPoint(raw, [0.2, 0.2]);
    smoothPoint(raw, [0.4, 0.4]);
    smoothPoint(raw, [0.6, 0.6]);
    const p = smoothPoint(raw, [0.8, 0.8]); // 마지막 4개: .2 .4 .6 .8
    expect(p[0]).toBeCloseTo(0.5, 10);
    expect(raw).toHaveLength(5);
  });
});

describe('drawStroke (가짜 ctx)', () => {
  function fake() {
    const calls: string[] = [];
    const ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: 'miter', lineCap: 'butt', globalAlpha: 1, font: '', textBaseline: 'alphabetic',
      save: () => calls.push('save'), restore: () => calls.push('restore'), beginPath: () => calls.push('begin'),
      moveTo: () => calls.push('move'), lineTo: () => calls.push('line'), bezierCurveTo: () => calls.push('bezier'),
      rect: () => calls.push('rect'), stroke: () => calls.push('stroke'), fillText: (t: string) => calls.push(`text:${t}`),
    } as unknown as InkCtx & { calls: string[] };
    return { ctx, calls };
  }
  it('펜 굵기는 W/1000 * 3.4 * size, 형광펜은 반투명 22', () => {
    const f = fake();
    drawStroke(f.ctx, { tool: 'pen', kind: 'path', color: '#f00', pts: [[0, 0], [1, 1]], size: 2 }, 2000, A);
    expect(f.ctx.lineWidth).toBeCloseTo(3.4 * 2 * 2);
    expect(f.ctx.globalAlpha).toBe(1);
    const g = fake();
    drawStroke(g.ctx, { tool: 'hl', kind: 'path', color: '#ff0', pts: [[0, 0], [1, 1]] }, 1000, A);
    expect(g.ctx.lineWidth).toBe(22);
    expect(g.ctx.globalAlpha).toBe(0.3);
  });
  it('3점 이상은 베지어, 사각형은 rect, 텍스트는 줄마다 fillText', () => {
    const f = fake();
    drawStroke(f.ctx, { tool: 'pen', kind: 'path', color: '#000', pts: [[0, 0], [0.5, 0.5], [1, 0]] }, 100, A);
    expect(f.calls.filter((c) => c === 'bezier')).toHaveLength(2);
    const r = fake();
    drawStroke(r.ctx, { tool: 'rect', kind: 'rect', color: '#000', pts: [[0, 0], [1, 1]] }, 100, A);
    expect(r.calls).toContain('rect');
    const t = fake();
    drawStroke(t.ctx, { tool: 'text', kind: 'text', color: '#000', pts: [[0, 0]], text: 'a\nb' }, 100, A);
    expect(t.calls.filter((c) => c.startsWith('text:'))).toEqual(['text:a', 'text:b']);
    expect(t.ctx.font).toContain('IBM Plex Sans KR');
  });
  it('점이 없으면 아무것도 그리지 않는다', () => {
    const f = fake();
    drawStroke(f.ctx, { tool: 'pen', kind: 'path', color: '#000', pts: [] }, 100, A);
    expect(f.calls).toEqual([]);
  });
});
