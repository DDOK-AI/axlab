// 판서 획 — 그리기·적중·단순화·양자화/델타 인코딩. 순수 로직(DOM 없음).
// 운영 LMS lib/strokes.js 이식(손글씨→텍스트 변환용 strokesToDataURL·captureSlide 는 제외).
// 좌표는 교안 폭 기준 정규화: x 는 W, y 는 H(=W*aspect) 로 나눈 0..1.

export type InkTool = 'pen' | 'hl' | 'line' | 'rect' | 'text' | 'eraser' | 'select';
export type InkKind = 'path' | 'line' | 'rect' | 'text';
export type Pt = [number, number];

export interface Stroke {
  id?: string;
  /** 'pen' | 'hl' | 'line' | 'rect' | 'text' (획을 만든 도구) */
  tool: InkTool;
  kind: InkKind;
  color: string;
  pts: Pt[];
  /** 굵기·글자 크기 배율 (기본 1) */
  size?: number;
  text?: string;
  fontSize?: number;
}

/** drawStroke 가 쓰는 Canvas 2D 의 최소 면 — 테스트에서 가짜로 대체한다. */
export interface InkCtx {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: CanvasLineJoin;
  lineCap: CanvasLineCap;
  globalAlpha: number;
  font: string;
  textBaseline: CanvasTextBaseline;
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
}

/** 캔버스는 CSS 변수(var())를 글꼴로 풀지 못하므로 실제 글꼴 이름을 쓴다. */
export const INK_FONT_FAMILY = "'IBM Plex Sans KR', sans-serif";
export const PEN_WIDTH = 3.4;
export const HL_WIDTH = 22;
export const HL_ALPHA = 0.3;
/** 지우개·선택 적중 반경(정규화, 폭 기준). */
export const HIT_RADIUS = 0.028;
/** 텍스트 적중 여유(손가락·마우스 오차). */
export const TEXT_HIT_MARGIN = 0.012;

const TEXT_LINE_HEIGHT = 1.3;
const DEFAULT_FONT_SIZE = 22;

export function drawStroke(ctx: InkCtx, st: Stroke, W: number, aspect: number): void {
  if (!st.pts || st.pts.length < 1) return;
  const H = W * aspect;
  const ref = W / 1000;
  const sz = st.size || 1;
  if (st.kind === 'text') {
    ctx.save();
    ctx.fillStyle = st.color;
    const fpx = (st.fontSize || DEFAULT_FONT_SIZE) * ref * sz;
    ctx.font = `600 ${fpx}px ${INK_FONT_FAMILY}`;
    ctx.textBaseline = 'top';
    const lh = fpx * TEXT_LINE_HEIGHT;
    String(st.text || '')
      .split('\n')
      .forEach((line, i) => ctx.fillText(line, st.pts[0][0] * W, st.pts[0][1] * H + i * lh));
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = st.color;
  if (st.tool === 'hl') {
    // 형광펜: 반투명 굵은 선 — 겹친 획이 진해지지 않도록 호출측이 획 단위로 그린다.
    ctx.globalAlpha = HL_ALPHA;
    ctx.lineWidth = HL_WIDTH * ref * sz;
  } else {
    ctx.lineWidth = PEN_WIDTH * ref * sz;
  }
  ctx.beginPath();
  if (st.kind === 'rect') {
    const [a, b] = st.pts;
    ctx.rect(a[0] * W, a[1] * H, (b[0] - a[0]) * W, (b[1] - a[1]) * H);
  } else if (st.pts.length <= 2) {
    ctx.moveTo(st.pts[0][0] * W, st.pts[0][1] * H);
    const p1 = st.pts[1] || st.pts[0];
    const dot = st.pts.length === 1 ? 0.5 : 0; // 점 하나는 둥근 끝점이 보이게 살짝 늘인다
    ctx.lineTo(p1[0] * W + dot, p1[1] * H + dot);
  } else {
    // Catmull-Rom → 베지어 (매 점을 지나면서 부드럽게)
    const n = st.pts.length;
    const pt = (i: number): Pt => {
      const p = st.pts[Math.max(0, Math.min(n - 1, i))];
      return [p[0] * W, p[1] * H];
    };
    const [x0, y0] = pt(0);
    ctx.moveTo(x0, y0);
    for (let i = 0; i < n - 1; i++) {
      const [x1, y1] = pt(i - 1);
      const [x2, y2] = pt(i);
      const [x3, y3] = pt(i + 1);
      const [x4, y4] = pt(i + 2);
      ctx.bezierCurveTo(
        x2 + (x3 - x1) / 6, y2 + (y3 - y1) / 6,
        x3 - (x4 - x2) / 6, y3 - (y4 - y2) / 6,
        x3, y3,
      );
    }
  }
  ctx.stroke();
  ctx.restore();
}

/** 점 p 에서 선분 a-b 까지 거리 (정규화 좌표, y 는 aspect 로 보정). */
export function distSeg(p: Pt, a: Pt, b: Pt, aspect: number): number {
  const ax = a[0], ay = a[1] * aspect, bx = b[0], by = b[1] * aspect;
  const px = p[0], py = p[1] * aspect;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-6;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// 한글·한자·가나는 글자 폭이 em 과 거의 같고 라틴·숫자는 절반쯤 — 텍스트 폭 추정용.
const WIDE = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿＀-｠]/;
const emWidth = (s: string): number => {
  let w = 0;
  for (const ch of s) w += WIDE.test(ch) ? 1 : 0.55;
  return w;
};

export interface Box { x0: number; y0: number; x1: number; y1: number }

/**
 * 텍스트 획이 차지하는 사각형(정규화). 히트테스트와 선택 외곽선이 같은 값을 쓰며
 * drawStroke 와 일치해야 한다: 글자 높이 = fontSize*size/1000 (x 단위), y 방향은 aspect 로 나눈다.
 */
export function textBox(st: Pick<Stroke, 'text' | 'fontSize' | 'size' | 'pts'>, aspect = 0.75): Box {
  const lines = String(st.text || '').split('\n');
  const fx = ((st.fontSize || DEFAULT_FONT_SIZE) * (st.size || 1)) / 1000;
  const fy = fx / (aspect || 0.75);
  const w = Math.max(...lines.map(emWidth), 0.5) * fx;
  const h = lines.length * fy * TEXT_LINE_HEIGHT;
  const [x, y] = st.pts[0];
  return { x0: x, y0: y, x1: x + w, y1: y + h };
}

/** 점 p 가 획에 닿았는지 (지우개·텍스트 편집 히트테스트). */
export function hitStroke(st: Stroke, p: Pt, aspect: number): boolean {
  if (!st.pts || st.pts.length === 0) return false;
  if (st.kind === 'text') {
    const b = textBox(st, aspect);
    const m = TEXT_HIT_MARGIN;
    return p[0] >= b.x0 - m && p[0] <= b.x1 + m && p[1] >= b.y0 - m && p[1] <= b.y1 + m;
  }
  if (st.kind === 'rect') {
    const [a, b] = st.pts;
    const c: Pt[] = [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]];
    for (let i = 0; i < 4; i++) if (distSeg(p, c[i], c[(i + 1) % 4], aspect) < HIT_RADIUS) return true;
    return false;
  }
  if (st.pts.length === 1) return distSeg(p, st.pts[0], st.pts[0], aspect) < HIT_RADIUS;
  for (let i = 0; i < st.pts.length - 1; i++) {
    if (distSeg(p, st.pts[i], st.pts[i + 1], aspect) < HIT_RADIUS) return true;
  }
  return false;
}

/** 위(나중에 그린 것)부터 찾아 p 에 닿는 첫 획의 인덱스. 없으면 -1. */
export function hitIndex(strokes: readonly Stroke[], p: Pt, aspect: number, accept?: (st: Stroke) => boolean): number {
  for (let i = strokes.length - 1; i >= 0; i--) {
    if (accept && !accept(strokes[i])) continue;
    if (hitStroke(strokes[i], p, aspect)) return i;
  }
  return -1;
}

/** Douglas–Peucker 단순화 — 전송량 감소. 정규화 좌표, 양끝은 항상 유지. */
export function simplifyPts(pts: Pt[], tol: number): Pt[] {
  if (!pts || pts.length <= 2) return pts;
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const perp = (p: Pt, a: Pt, b: Pt): number => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    let maxD = 0, idx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = perp(pts[i], pts[lo], pts[hi]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = true; stack.push([lo, idx], [idx, hi]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** 획당 점 수 상한 — 서버 검증과 같은 값(Global Constraints). 캔버스가 넘기 전에 확정·분할한다. */
export const INK_MAX_POINTS = 5000;

/**
 * 확정 때 쓰는 기본 단순화 허용 오차(정규화, 폭 기준) — 양자화 1 단계(1/4096 ≈ 0.00024)와 비슷한 크기.
 * 폭 1000px 에서 0.45px: 확정 곡선(단순화한 점을 지나는 Catmull-Rom)이 그리던 미리보기와 눈에 띄게 달라지지 않는다
 * (tests/ink-feel.test.ts 가 차이를 본다). 예전 0.0006 은 굽은 곳이 살짝 납작해졌고, 0.0003 은 저장량이 30–40% 늘었다(리뷰 후 타협).
 */
export const SIMPLIFY_TOL = 0.00045;
/** 확정 획 직렬화 크기 목표(서버 64KB 한도 안 여유) — 넘으면 허용 오차를 키워 다시 줄인다. */
export const COMMIT_MAX_BYTES = 56 * 1024;

/** 자유 곡선(path)만 단순화한다. 직선·사각형·텍스트는 점 구조가 의미를 가지므로 그대로. */
export function simplifyStroke(st: Stroke, tol = SIMPLIFY_TOL): Stroke {
  if (st.kind !== 'path') return st;
  let out: Stroke = { ...st, pts: simplifyPts(st.pts, tol) };
  // 아주 긴 획은 직렬화가 한도에 닿지 않을 때까지 허용 오차를 두 배씩(점 하나 ≈ 16바이트 — 1/10000 반올림 기준 추정)
  const tooBig = (n: number) => n * 16 + 120 > COMMIT_MAX_BYTES;
  // 허용 오차는 폭 1000px 에서 4px(0.004)까지만 키운다 — 그래도 크면(아주 꼬불꼬불한 긴 획) 고르게 솎아 한도 안에 맞춘다(양끝 유지)
  for (let t = tol * 2; tooBig(out.pts.length) && t <= 0.004; t *= 2) out = { ...st, pts: simplifyPts(st.pts, t) };
  if (tooBig(out.pts.length)) {
    const src = out.pts, max = Math.floor((COMMIT_MAX_BYTES - 120) / 16), step = (src.length - 1) / (max - 1);
    out = { ...st, pts: Array.from({ length: max }, (_, i) => src[Math.round(i * step)]) };
  }
  return out;
}

/** 획 목록을 감싸는 정규화 bbox. 점이 없으면 null. */
export function bbox(strokes: readonly Pick<Stroke, 'pts'>[] | null | undefined): Box | null {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0, any = false;
  for (const st of strokes || []) {
    for (const p of st.pts || []) {
      any = true;
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    }
  }
  return any ? { x0, y0, x1, y1 } : null;
}

/**
 * (예전 방식 — 남겨 둠) 스트림라인: 최근 N(≤4)개 원본 포인터 평균. 움직임이 빠를수록 펜 끝보다 늦게 따라와서
 * 지금 캔버스는 createInkSmoother(1€ 필터)를 쓴다. raw 에 p 를 쌓고 평활 점을 돌려준다.
 */
export function smoothPoint(raw: Pt[], p: Pt, window = 4): Pt {
  raw.push(p);
  const n = Math.min(window, raw.length);
  let sx = 0, sy = 0;
  for (let i = raw.length - n; i < raw.length; i++) { sx += raw[i][0]; sy += raw[i][1]; }
  return [sx / n, sy / n];
}

/** 획을 (dx,dy) 만큼 옮긴 복사본. */
export function translateStroke(st: Stroke, dx: number, dy: number): Stroke {
  return { ...st, pts: st.pts.map(([x, y]) => [x + dx, y + dy] as Pt) };
}

// ── 양자화·델타 인코딩 (실시간 전송용) ──

/**
 * 좌표 양자화 단계: 1/4096. 범위(0..1) 밖 값도 clamp·거부하지 않고 그대로 양자화한다(음수 포함).
 * 범위 검증은 서버가 한다(범위 밖이면 거부).
 */
export const QUANT = 4096;
export const quantize = (v: number): number => Math.round(v * QUANT);
export const dequantize = (q: number): number => q / QUANT;

/** 정수 격자 점. */
export type QPt = [number, number];
export const quantizePt = (p: Pt): QPt => [quantize(p[0]), quantize(p[1])];
export const dequantizePt = (q: QPt): Pt => [dequantize(q[0]), dequantize(q[1])];

/**
 * 점열 → 평탄한 정수 배열 [x0,y0,dx1,dy1,...] (양자화 + 델타).
 * origin 을 주면 첫 점도 origin 기준 델타로 — 진행 중 획의 이어지는 묶음용.
 */
export function encodeDelta(pts: readonly Pt[], origin?: QPt): number[] {
  const out: number[] = [];
  let px = origin ? origin[0] : 0, py = origin ? origin[1] : 0;
  for (const p of pts) {
    const q = quantizePt(p);
    out.push(q[0] - px, q[1] - py);
    px = q[0]; py = q[1];
  }
  return out;
}

/** encodeDelta 의 역. 같은 origin 을 써야 한다. 홀수 길이 입력은 마지막 짝 없는 값을 버린다. */
export function decodeDelta(flat: readonly number[], origin?: QPt): Pt[] {
  const out: Pt[] = [];
  let x = origin ? origin[0] : 0, y = origin ? origin[1] : 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    x += flat[i]; y += flat[i + 1];
    out.push(dequantizePt([x, y]));
  }
  return out;
}

/** 점열의 마지막 점을 양자화 격자에서 돌려준다 (다음 묶음의 origin). */
export function lastQuantized(pts: readonly Pt[]): QPt | undefined {
  return pts.length ? quantizePt(pts[pts.length - 1]) : undefined;
}

// ── 입력 평활(1€ 필터) · 표본 거르기 ──
// 1€ 필터(Casiez 2012): 느릴 때는 강하게 걸러 손떨림을 없애고, 빠를수록 차단 주파수를 올려 펜 끝을 바짝 따라간다.
// 좌표는 CSS px 로 다룬다(화면 크기와 무관한 체감). 시간은 ms(PointerEvent.timeStamp).

export interface SmootherOpts {
  /** 멈춰 있을 때 차단 주파수(Hz) — 낮을수록 떨림이 줄고 굼떠진다 */
  minCutoff: number;
  /** 속도(px/s)에 곱해 차단 주파수에 더하는 값 — 클수록 빠른 움직임에서 지연이 준다 */
  beta: number;
  /** 속도 추정용 차단 주파수(Hz) */
  dCutoff: number;
}
/**
 * 시뮬레이션(240Hz, tests/ink-feel.test.ts): 일정 속도 지연 200·500·1000px/s 에서 약 0.4·0.5·0.5px, 정지에서 출발한 처음 100ms 최대
 * 약 1.1·1.7·2.2px, 멈춘 펜의 ±1.5px 떨림은 0.25px 안으로. dCutoff 를 1.2→4Hz 로 올려 출발할 때 속도 추정이 빨리 따라오게 했다(예전 값은
 * 출발 직후 5–7px 끌려왔다 — 2026-11-02 리뷰). 손을 뗄 때는 필터를 거치지 않은 마지막 좌표로 끝낸다(InkCanvas).
 */
export const INK_SMOOTHING: SmootherOpts = { minCutoff: 1.6, beta: 0.3, dCutoff: 4 };

const alphaOf = (cutoff: number, dtS: number): number => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dtS);
};

interface AxisState { x: number; dx: number }
export interface InkSmoother {
  /** 표본 하나(px, ms) → 평활 좌표(px) */
  push(x: number, y: number, t: number): [number, number];
  /** 지금 상태의 사본 — 예측 표본을 미리보기에만 흘려 보낼 때(원래 상태는 그대로) */
  clone(): InkSmoother;
}
export function createInkSmoother(opts: SmootherOpts = INK_SMOOTHING): InkSmoother {
  const make = (init: { ax: AxisState; ay: AxisState; t: number } | null): InkSmoother => {
    let st = init ? { ax: { ...init.ax }, ay: { ...init.ay }, t: init.t } : null;
    return {
      push(x, y, t) {
        if (!st) { st = { ax: { x, dx: 0 }, ay: { x: y, dx: 0 }, t }; return [x, y]; }
        // 같은 시각·뒤집힌 시각(합성 이벤트·일부 드라이버)도 전진하도록 최소 1ms
        const dtS = Math.max(1, t - st.t) / 1000;
        st.t = Math.max(t, st.t + 1);
        // 속도는 두 축을 합친 크기로 — 대각선에서 축마다 다르게 걸러져 모양이 비틀리지 않게
        const vx = (x - st.ax.x) / dtS, vy = (y - st.ay.x) / dtS;
        const aD = alphaOf(opts.dCutoff, dtS);
        st.ax.dx += aD * (vx - st.ax.dx);
        st.ay.dx += aD * (vy - st.ay.dx);
        const speed = Math.hypot(st.ax.dx, st.ay.dx);
        const a = alphaOf(opts.minCutoff + opts.beta * speed, dtS);
        st.ax.x += a * (x - st.ax.x);
        st.ay.x += a * (y - st.ay.x);
        return [st.ax.x, st.ay.x];
      },
      clone() { return make(st); },
    };
  };
  return make(null);
}

/** 이 거리(CSS px)보다 가까운 새 표본은 버린다 — 1000Hz 마우스·240Hz 펜에서도 점 수·전송량이 불어나지 않게(모양에는 영향 없음). */
export const MIN_SAMPLE_PX = 0.75;
/** 정규화 점 두 개가 화면에서 minPx 이상 떨어졌는가(W = 폭 px, aspect = 높이/폭). */
export function farEnough(a: Pt, b: Pt, W: number, aspect: number, minPx = MIN_SAMPLE_PX): boolean {
  const dx = (b[0] - a[0]) * W, dy = (b[1] - a[1]) * W * aspect;
  return dx * dx + dy * dy >= minPx * minPx;
}

/** 포인터 표본(좌표·시각) — PointerEvent·getCoalescedEvents() 항목에서 읽는다. */
export interface InkSample { clientX: number; clientY: number; timeStamp: number }
/**
 * 한 번의 pointermove 에서 쓸 표본들: getCoalescedEvents() 가 있고 비어 있지 않으면 그 전부(브라우저가 한 프레임에 합친
 * 중간 표본까지), 없으면(지원 안 함·합성 이벤트) 그 이벤트 하나.
 */
export function coalescedSamples(e: InkSample & { getCoalescedEvents?: () => InkSample[] }): InkSample[] {
  let list: InkSample[] | undefined;
  try { list = e.getCoalescedEvents?.(); } catch { list = undefined; }
  return list && list.length ? list : [e];
}
/** 미리보기에만 쓰는 예측 표본(getPredictedEvents) — 지원하지 않으면 빈 배열. 확정 획에는 절대 넣지 않는다. */
export function predictedSamples(e: InkSample & { getPredictedEvents?: () => InkSample[] }): InkSample[] {
  try { return e.getPredictedEvents?.() ?? []; } catch { return []; }
}
