import { describe, expect, it } from 'vitest';
import {
  COMMIT_MAX_BYTES, INK_MAX_POINTS, MIN_SAMPLE_PX, SIMPLIFY_TOL, coalescedSamples, createInkSmoother, drawStroke, farEnough,
  predictedSamples, simplifyStroke, type InkCtx, type InkSample, type Pt, type Stroke,
} from '@/lib/ink/strokes';
import { PALM_MS, createPalmGuard, rejectPointer } from '@/lib/ink/palm';
import { validateStroke } from '@/server/ink';

// 필기감: 1€ 평활 · 합쳐진 표본 읽기 · 확정 단순화가 미리보기와 같게 · 손바닥 무시 · 옛 획 그리기 그대로.

const A = 0.5625;

describe('createInkSmoother (1€ 필터)', () => {
  it('멈춘 펜의 떨림(±1.5px)을 크게 줄인다', () => {
    const f = createInkSmoother();
    let maxDev = 0;
    for (let i = 0; i < 240; i++) {
      const j = i % 2 ? 1.5 : -1.5; // 240Hz 로 좌우 1.5px 떨림
      const [x] = f.push(100 + j, 100, i * 4.17);
      if (i > 20) maxDev = Math.max(maxDev, Math.abs(x - 100));
    }
    expect(maxDev).toBeLessThan(0.5);
  });
  it('빠른 획(1000px/s)에서도 펜 끝을 바짝 따라간다(지연 < 2.5px)', () => {
    const f = createInkSmoother();
    let lag = 0;
    for (let i = 0; i <= 120; i++) {
      const t = i * 4.17; // 240Hz
      const x = t; // 1px/ms = 1000px/s
      const [sx] = f.push(x, 50, t);
      if (i > 30) lag = Math.max(lag, x - sx);
    }
    expect(lag).toBeLessThan(2.5);
    expect(lag).toBeGreaterThanOrEqual(0);
  });
  it.each([500, 1000])('정지에서 %ipx/s 로 출발해도 처음 0–100ms 지연 ≤ 3px', (v) => {
    const f = createInkSmoother();
    for (let i = 0; i < 60; i++) f.push(100, 50, i * 4.17); // 멈춰 있다가
    const t0 = 60 * 4.17;
    let lag = 0;
    for (let i = 1; i * 4.17 <= 100; i++) {
      const t = t0 + i * 4.17;
      const x = 100 + (v / 1000) * (t - t0);
      lag = Math.max(lag, x - f.push(x, 50, t)[0]);
    }
    expect(lag).toBeLessThanOrEqual(3);
  });
  it('첫 표본은 그대로, 같은 시각 표본도 앞으로 간다(NaN 없음)', () => {
    const f = createInkSmoother();
    expect(f.push(10, 20, 5)).toEqual([10, 20]);
    const p = f.push(12, 20, 5);
    expect(Number.isFinite(p[0])).toBe(true);
    expect(p[0]).toBeGreaterThan(10);
  });
  it('clone 은 원래 필터 상태를 바꾸지 않는다(예측 꼬리 전용)', () => {
    const f = createInkSmoother();
    f.push(0, 0, 0); f.push(4, 0, 4);
    const a = createInkSmoother(); a.push(0, 0, 0); a.push(4, 0, 4);
    const c = f.clone();
    c.push(100, 100, 8);
    expect(f.push(8, 0, 8)).toEqual(a.push(8, 0, 8));
  });
});

describe('표본 읽기', () => {
  const ev = (x: number, t: number): InkSample => ({ clientX: x, clientY: 0, timeStamp: t });
  it('getCoalescedEvents 가 있으면 그 전부, 비었거나 없거나 던지면 이벤트 하나', () => {
    const e = ev(3, 30);
    const inner = [ev(1, 10), ev(2, 20), ev(3, 30)];
    expect(coalescedSamples({ ...e, getCoalescedEvents: () => inner })).toBe(inner);
    expect(coalescedSamples({ ...e, getCoalescedEvents: () => [] })).toHaveLength(1);
    expect(coalescedSamples(e)).toEqual([e]);
    expect(coalescedSamples({ ...e, getCoalescedEvents: () => { throw new Error('x'); } })).toHaveLength(1);
  });
  it('getPredictedEvents 가 없으면 빈 배열', () => {
    expect(predictedSamples(ev(0, 0))).toEqual([]);
    expect(predictedSamples({ ...ev(0, 0), getPredictedEvents: () => [ev(5, 8)] })).toHaveLength(1);
  });
  it('farEnough: 화면 px 기준(y 는 aspect 반영)', () => {
    expect(farEnough([0, 0], [0.0005, 0], 1000, A)).toBe(false); // 0.5px
    expect(farEnough([0, 0], [0.001, 0], 1000, A)).toBe(true); // 1px
    expect(farEnough([0, 0], [0, 0.001], 1000, A)).toBe(false); // 0.5625px
    expect(MIN_SAMPLE_PX).toBeLessThan(1);
  });
});

// Catmull-Rom 베지어를 받아 적어 곡선 위 점들로 펼친다(가짜 ctx)
function curvePoints(st: Stroke, W: number): Pt[] {
  const out: Pt[] = [];
  let cur: Pt = [0, 0];
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: 'round', lineCap: 'round', globalAlpha: 1, font: '', textBaseline: 'top',
    save() {}, restore() {}, beginPath() {}, stroke() {}, fillText() {}, rect() {},
    moveTo(x: number, y: number) { cur = [x, y]; out.push(cur); },
    lineTo(x: number, y: number) { cur = [x, y]; out.push(cur); },
    bezierCurveTo(a: number, b: number, c: number, d: number, x: number, y: number) {
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, u = 1 - t;
        out.push([u * u * u * cur[0] + 3 * u * u * t * a + 3 * u * t * t * c + t * t * t * x, u * u * u * cur[1] + 3 * u * u * t * b + 3 * u * t * t * d + t * t * t * y]);
      }
      cur = [x, y];
    },
  } as unknown as InkCtx;
  drawStroke(ctx, st, W, A);
  return out;
}
const segDist = (p: Pt, a: Pt, b: Pt) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};
function maxDeviation(from: Pt[], to: Pt[]): number {
  let m = 0;
  for (const p of from) {
    let best = Infinity;
    for (let i = 0; i + 1 < to.length; i++) best = Math.min(best, segDist(p, to[i], to[i + 1]));
    m = Math.max(m, best);
  }
  return m;
}

describe('확정 = 미리보기 (손 뗄 때 튀지 않음)', () => {
  // 필기 고리: 240Hz 펜 표본을 평활·거른 것과 같은 촘촘함
  const dense: Pt[] = [];
  for (let i = 0; i < 600; i++) {
    const t = i / 599;
    dense.push([0.1 + 0.32 * t + 0.03 * Math.cos(2 * Math.PI * 5 * t), 0.3 + 0.07 * Math.sin(2 * Math.PI * 5 * t)]);
  }
  const live: Stroke = { tool: 'pen', kind: 'path', color: '#000', pts: dense };
  it.each([1000, 1920])('폭 %ipx: 단순화한 확정 곡선과 미리보기 곡선 차이 ≤ 0.6px, 점은 크게 준다', (W) => {
    const committed = simplifyStroke(live);
    expect(committed.pts.length).toBeLessThan(dense.length * 0.5);
    const a = curvePoints(live, W), b = curvePoints(committed, W);
    expect(Math.max(maxDeviation(a, b), maxDeviation(b, a))).toBeLessThan(W === 1000 ? 0.5 : 0.6);
  });
  it('기본 허용 오차는 양자화 단계와 비슷한 크기', () => {
    expect(SIMPLIFY_TOL).toBeLessThanOrEqual(0.0005);
  });
  it('아주 긴 획도 확정 크기가 서버 64KB 한도 안(허용 오차를 키워 다시 줄인다)', () => {
    const noisy: Pt[] = [];
    for (let i = 0; i < INK_MAX_POINTS; i++) noisy.push([0.5 + 0.4 * Math.sin(i * 0.37) * Math.cos(i * 0.011), 0.5 + 0.4 * Math.cos(i * 0.23)]);
    const st = simplifyStroke({ tool: 'pen', kind: 'path', color: '#000', pts: noisy });
    const wire = { ...st, pts: st.pts.map(([x, y]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4]) };
    expect(Buffer.byteLength(JSON.stringify(wire))).toBeLessThanOrEqual(COMMIT_MAX_BYTES + 4096);
    expect(() => validateStroke(wire)).not.toThrow();
  });
});

describe('손바닥 무시(rejectPointer)', () => {
  const base = { penAt: -Infinity, touches: 1, activeType: null };
  it('펜을 최근에 썼으면 손가락 터치는 무시', () => {
    expect(rejectPointer('touch', 1000, { ...base, penAt: 1000 - PALM_MS + 10 })).toBe('ignore');
    expect(rejectPointer('touch', 1000, { ...base, penAt: 1000 - PALM_MS - 10 })).toBe('ok');
  });
  it('두 손가락: 그리던 터치 획은 취소, 아니면 무시', () => {
    expect(rejectPointer('touch', 0, { ...base, touches: 2, activeType: 'touch' })).toBe('cancel-touch');
    expect(rejectPointer('touch', 0, { ...base, touches: 2, activeType: null })).toBe('ignore');
  });
  it('손바닥으로 시작한 터치 획 위에 펜이 내려오면 터치 획을 버린다 · 마우스·펜은 그대로', () => {
    expect(rejectPointer('pen', 0, { ...base, activeType: 'touch' })).toBe('cancel-touch');
    expect(rejectPointer('pen', 0, base)).toBe('ok');
    expect(rejectPointer('mouse', 0, base)).toBe('ok');
  });
});

describe('손바닥 무시 — 닿은 손가락 기록 정리(createPalmGuard)', () => {
  const touch = (id: number, t: number) => ({ pointerType: 'touch', pointerId: id, timeStamp: t });
  const pen = (t: number) => ({ pointerType: 'pen', pointerId: 99, timeStamp: t });
  it('무시한 손바닥을 캔버스 밖에서 떼도(창 pointerup·이탈·캡처 상실 = release) 다음 한 손가락은 그린다', () => {
    const g = createPalmGuard();
    g.move(pen(0));
    expect(g.down(touch(1, 100), null)).toBe('ignore'); // 펜 직후 손바닥
    // 캔버스에는 up 이 오지 않음 — 창 pointerup 이 지운다
    g.release(touch(1, 200));
    expect(g.touches).toBe(0);
    expect(g.down(touch(2, PALM_MS + 500), null)).toBe('ok');
  });
  it('기록을 지우지 않으면(예전 버그) 다음 한 손가락이 두 손가락으로 판정된다 — 회귀 방지', () => {
    const g = createPalmGuard();
    g.move(pen(0));
    g.down(touch(1, 100), null);
    expect(g.down(touch(2, PALM_MS + 500), null)).toBe('ignore');
  });
  it('두 손가락: 두 번째 손가락이 그리던 터치 획을 취소 · 둘 다 떼면 다시 그린다', () => {
    const g = createPalmGuard();
    expect(g.down(touch(1, 0), null)).toBe('ok');
    expect(g.down(touch(2, 10), 'touch')).toBe('cancel-touch');
    g.release(touch(1, 20)); g.release(touch(2, 20));
    expect(g.down(touch(3, 30), null)).toBe('ok');
  });
});

describe('옛 획은 예전과 똑같이 그린다(저장·전송 모양 그대로)', () => {
  it('3점 펜 획: 같은 굵기·같은 베지어 제어점', () => {
    const calls: unknown[] = [];
    const ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: 'miter', lineCap: 'butt', globalAlpha: 1, font: '', textBaseline: 'alphabetic',
      save() {}, restore() {}, beginPath() {}, stroke() { calls.push(['stroke', ctx.lineWidth, ctx.lineCap, ctx.lineJoin]); }, fillText() {}, rect() {},
      moveTo: (...a: number[]) => calls.push(['M', ...a]), lineTo: (...a: number[]) => calls.push(['L', ...a]),
      bezierCurveTo: (...a: number[]) => calls.push(['C', ...a.map((v) => Math.round(v * 1000) / 1000)]),
    };
    drawStroke(ctx as unknown as InkCtx, { tool: 'pen', kind: 'path', color: '#000', pts: [[0, 0], [0.5, 0.5], [1, 0]] }, 100, 1);
    expect(calls).toEqual([
      ['M', 0, 0],
      ['C', 8.333, 8.333, 33.333, 50, 50, 50],
      ['C', 66.667, 50, 91.667, 8.333, 100, 0],
      ['stroke', 3.4 * 0.1, 'round', 'round'],
    ]);
  });
  it('서버는 알 수 없는 키(예: 점마다 굵기)를 저장하지 않는다 — 모양은 예전 그대로', () => {
    const v = validateStroke({ tool: 'pen', kind: 'path', color: '#000000', pts: [[0.1, 0.1], [0.2, 0.2]], w: [1, 2] });
    expect(Object.keys(v).sort()).toEqual(['color', 'kind', 'pts', 'tool']);
  });
});
