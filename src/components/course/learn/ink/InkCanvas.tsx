'use client';

// 판서 캔버스 — 운영 LMS DrawCanvas 이식. 교안(PDF·HTML) 위에 겹쳐 쓰는 독립 컴포넌트.
// 좌표는 교안 폭 기준 정규화(0..1, y 는 높이 기준). 교안 연결·소켓은 이 컴포넌트 밖의 일이다.
// 손글씨→텍스트 변환(영역 선택 → AI)은 v1 범위 밖이라 select 도구는 텍스트 이동·수정만 한다.
// 필기감(2026-11-02):
// - 캔버스 두 장: 아래 = 확정 획(획·선택이 바뀔 때만 다시 그림), 위 = 그리는 중인 획만(rAF 마다, 저지연 desynchronized 컨텍스트).
//   그리는 동안 확정 획 전부를 다시 그리지 않는다. 위 캔버스가 포인터를 받는다(touch-action:none·포인터 캡처).
// - pointermove 마다 getCoalescedEvents() 의 중간 표본을 모두 쓰고(없으면 그 이벤트 하나), 1€ 필터로 떨림만 걸러 펜 끝을 바짝 따라간다.
//   getPredictedEvents() 는 위 캔버스 미리보기 꼬리에만 그리고 저장·전송하지 않는다.
// - 굵기는 획마다 하나(압력·속도로 바꾸지 않는다) — 보내는 쪽 미리보기·받는 쪽 라이브·확정·다시보기가 같은 drawStroke 로 같게 보인다.
// - 손바닥 무시(src/lib/ink/palm.ts): 펜을 쓰는 동안(최근 PALM_MS) 손가락 터치는 무시, 두 손가락 터치는 그리지 않는다(그리던 터치 획은 취소).
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  INK_FONT_FAMILY, INK_MAX_POINTS, coalescedSamples, createInkSmoother, drawStroke, farEnough, hitIndex, predictedSamples,
  simplifyStroke, textBox, translateStroke,
  type InkKind, type InkSmoother, type InkTool, type Pt, type Stroke,
} from '@/lib/ink/strokes';
import { frameScheduler, type FrameScheduler } from '@/lib/ink/frame';
import { createPalmGuard } from '@/lib/ink/palm';

/** 진행 중 획의 이어지는 점 묶음 (ink:live 용). start === 0 이면 새 획(또는 도형 전체 교체). */
export interface InkLiveBatch {
  tool: InkTool;
  kind: InkKind;
  color: string;
  size: number;
  start: number;
  pts: Pt[];
}

export interface InkCanvasProps {
  strokes: readonly Stroke[];
  tool: InkTool;
  color: string;
  /** 굵기·글자 크기 배율 (기본 1) */
  width?: number;
  /** 높이/폭 */
  aspect: number;
  /** 부모가 아는 캔버스 폭(px) — 있으면 즉시(동기) 쓴다. 없으면 자체 측정. */
  boxW?: number;
  /** false 면 그리기만 하고 입력은 받지 않는다(보기 전용) */
  interactive?: boolean;
  /** 편집(텍스트 수정·이동)할 수 있는 획 id. null 이면 전부. */
  editableIds?: ReadonlySet<string> | null;
  /** 확정된 획. 점은 이미 simplifyStroke 로 줄어 있다(한 곳에서만 단순화 — 호출측은 다시 하지 않는다). */
  onCommit(stroke: Stroke): void;
  onErase?(id: string): void;
  /** 텍스트를 고쳤을 때(옛 획 id → 새 획). 없으면 onErase + onCommit 으로 나눠 부른다. */
  onReplace?(id: string, stroke: Stroke): void;
  /** 텍스트를 옮겼을 때(정규화 변위). 새 획 id 를 돌려주면 선택을 이어 간다. */
  onMove?(id: string, dx: number, dy: number): string | void;
  /** 진행 중 획 점 묶음 (약 40ms 간격) */
  onLive?(batch: InkLiveBatch): void;
  /** 진행 중 획을 확정 없이 버렸다(포인터 취소) — 받는 쪽이 그리던 획을 지우도록 알린다 */
  onLiveCancel?(): void;
}

const LIVE_INTERVAL_MS = 40;
const SELECT_COLOR = '#2563eb';
// 아주 작은 움직임은 "클릭"으로 본다 — 손떨림으로 텍스트가 밀리지 않게.
const MOVE_EPS = 0.003;
/** 예측 표본은 이만큼(ms) 앞까지만 미리보기에 쓴다 — 너무 멀리 예측하면 손을 뗄 때 꼬리가 튄다. */
const PREDICT_MAX_MS = 24;

/** 지우개: 이만큼(CSS px) 움직일 때마다 한 번만 적중 검사(합쳐진 표본이 많아도 획 수 × 표본 수로 불어나지 않게). */
const ERASE_STEP_PX = 2;

// 캔버스 포인터 이벤트 좌표 읽기에 쓰는 최소 면(포인터·더블클릭 공통).
type XY = { clientX: number; clientY: number };
interface Draft { tool: InkTool; kind: InkKind; color: string; size: number; pts: Pt[]; erasing?: boolean }
interface TextEditor { x: number; y: number; value: string; editId?: string; color?: string; size?: number }

export function InkCanvas({
  strokes, tool, color, width = 1, aspect, boxW, interactive = true, editableIds = null,
  onCommit, onErase, onReplace, onMove, onLive, onLiveCancel,
}: InkCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canRef = useRef<HTMLCanvasElement>(null);
  const wetRef = useRef<HTMLCanvasElement>(null);
  const wetCtx = useRef<CanvasRenderingContext2D | null>(null);
  const wetSize = useRef({ w: 0, h: 0, dpr: 0 });
  const [measuredW, setMeasuredW] = useState(0);
  // boxW 가 있으면 ResizeObserver 지연 없이 바로 쓴다 — 전체화면↔창 전환 때 판서가 교안과 한 프레임 어긋나던 문제 방지.
  const w = boxW || measuredW;

  const drawing = useRef<Draft | null>(null);
  const smoother = useRef<InkSmoother | null>(null); // 1€ 필터(획마다 새로)
  const predicted = useRef<Pt[]>([]); // 미리보기 전용 예측 꼬리
  const linger = useRef<Stroke | null>(null); // 확정 직후 아래 캔버스가 그릴 때까지 위 캔버스에 남겨 두는 획(깜빡임 방지)
  const rect = useRef<DOMRect | null>(null); // 획 도중 캔버스 위치(표본마다 레이아웃을 읽지 않게 pointerdown 에 한 번)
  const palm = useRef(createPalmGuard()); // 손바닥 무시(src/lib/ink/palm.ts)
  const lastErase = useRef<Pt | null>(null);
  const lingerRaf = useRef(0);
  const activeType = useRef<string | null>(null);
  const liveSent = useRef(0);
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const strokesRef = useRef(strokes);
  const aspectRef = useRef(aspect);
  // 콜백은 ref 로 — 40ms 타이머·긴 획 도중에도 항상 최신 핸들러를 부른다.
  const onLiveRef = useRef(onLive);
  const onCommitRef = useRef(onCommit);
  const onLiveCancelRef = useRef(onLiveCancel);
  useLayoutEffect(() => {
    strokesRef.current = strokes; aspectRef.current = aspect;
    onLiveRef.current = onLive; onCommitRef.current = onCommit; onLiveCancelRef.current = onLiveCancel;
  });
  const activePointer = useRef<number | null>(null); // 획을 잡고 있는 포인터 — 다른 손가락은 무시

  // 선택은 고른 도구와 함께 기억해, 도구가 바뀌면 저절로 해제된다(effect 로 상태를 지우지 않는다).
  const [selection, setSelection] = useState<{ id: string | null; tool: InkTool }>({ id: null, tool });
  const selId = selection.tool === tool ? selection.id : null;
  const setSelId = (id: string | null) => setSelection({ id, tool });
  const dragRef = useRef<{ id: string; from: Pt; dx: number; dy: number } | null>(null);

  useEffect(() => {
    if (boxW) return;
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setMeasuredW(el.getBoundingClientRect().width);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxW]);

  const sizeRef = useRef({ w: 0, dpr: 0 });
  // 다음 프레임에 한 번 그리기(src/lib/ink/frame.ts)
  const frameRef = useRef<FrameScheduler | null>(null);

  const paint = useCallback(() => {
    const c = canRef.current;
    if (!c || !w) return;
    const h = w * aspect;
    const dpr = window.devicePixelRatio || 1;
    if (sizeRef.current.w !== w || sizeRef.current.dpr !== dpr) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      sizeRef.current = { w, dpr };
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const drag = dragRef.current;
    // 끌고 있는 텍스트는 옮긴 자리에 미리 그린다(커밋은 손을 뗄 때 한 번).
    const base = drag && (drag.dx || drag.dy)
      ? strokes.map((s) => (s.id === drag.id ? translateStroke(s, drag.dx, drag.dy) : s))
      : strokes;
    // 그리는 중인 획은 위 캔버스가 그린다 — 여기는 확정 획만
    for (const st of base) drawStroke(ctx, st, w, aspect);
    if (tool !== 'select') return;
    const sel = base.find((s) => s.id === selId);
    if (sel?.kind === 'text') {
      const b = textBox(sel, aspect);
      ctx.save();
      ctx.strokeStyle = SELECT_COLOR;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(b.x0 * w - 4, b.y0 * h - 3, (b.x1 - b.x0) * w + 8, (b.y1 - b.y0) * h + 6);
      ctx.restore();
    }
  }, [w, aspect, strokes, tool, selId]);

  const paintRef = useRef(paint);
  useLayoutEffect(() => { paintRef.current = paint; });
  const schedule = useCallback(() => { (frameRef.current ??= frameScheduler(() => paintRef.current())).schedule(); }, []);

  // 위 캔버스: 그리는 중인 획(+ 예측 꼬리)과 확정 직후 남겨 둔 획만. 프레임마다 한 번.
  const wetFrame = useRef<FrameScheduler | null>(null);
  const paintWetRef = useRef(() => {});
  useLayoutEffect(() => {
    paintWetRef.current = () => {
      const c = wetRef.current;
      if (!c || !w) return;
      const h = w * aspect;
      const dpr = window.devicePixelRatio || 1;
      const sz = wetSize.current;
      if (sz.w !== w || sz.h !== h || sz.dpr !== dpr) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
        wetSize.current = { w, h, dpr };
      }
      // 저지연 컨텍스트(지원하는 브라우저만 — 첫 getContext 에서 정해진다)
      const ctx = (wetCtx.current ??= c.getContext('2d', { desynchronized: true }));
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (linger.current) drawStroke(ctx, linger.current, w, aspect);
      const d = drawing.current;
      if (!d || d.erasing) return;
      const tail = predicted.current;
      drawStroke(ctx, tail.length ? { ...d, pts: d.pts.concat(tail) } : d, w, aspect);
    };
  });
  const scheduleWet = useCallback(() => { (wetFrame.current ??= frameScheduler(() => paintWetRef.current())).schedule(); }, []);
  // 크기가 바뀌면 위 캔버스도 다시 맞춘다
  useLayoutEffect(() => { paintWetRef.current(); }, [w, aspect]);

  // 크기·획 변경은 페인트 직전 레이아웃 단계에서 동기 리페인트.
  useLayoutEffect(() => { paint(); }, [paint]);
  // 전체화면·창 리사이즈·DPR 변화(다른 모니터)는 w 가 그대로여도 백스토어를 다시 맞춰야 한다.
  // DPR 미디어쿼리는 현재 dppx 에 묶여 한 번만 울리므로 변화 때마다 새 값으로 다시 건다.
  useEffect(() => {
    let kickRaf = 0;
    const kick = () => {
      cancelAnimationFrame(kickRaf);
      kickRaf = requestAnimationFrame(() => { paintRef.current(); paintWetRef.current(); });
    };
    let mq: MediaQueryList | null = null;
    const onDpr = () => { kick(); bindDpr(); };
    const bindDpr = () => {
      mq?.removeEventListener?.('change', onDpr);
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      mq.addEventListener?.('change', onDpr);
    };
    bindDpr();
    document.addEventListener('fullscreenchange', kick);
    window.addEventListener('resize', kick);
    return () => {
      cancelAnimationFrame(kickRaf);
      document.removeEventListener('fullscreenchange', kick);
      window.removeEventListener('resize', kick);
      mq?.removeEventListener?.('change', onDpr);
    };
  }, []);
  // 캔버스는 @font-face 를 스스로 불러오지 않는다 — 텍스트 획에 쓰는 굵기(600)를 미리 로드하고 끝나면 다시 그린다.
  useEffect(() => {
    let alive = true;
    document.fonts?.load(`600 16px ${INK_FONT_FAMILY}`).then(() => { if (alive) paintRef.current(); }, () => {});
    return () => { alive = false; };
  }, []);
  // 캔버스 밖에서 뗀 손가락(무시한 손바닥 등 — 캡처가 없으면 up 이 캔버스에 오지 않는다)도 기록에서 지운다
  useEffect(() => {
    const off = (e: PointerEvent) => palm.current.release(e);
    window.addEventListener('pointerup', off, true);
    window.addEventListener('pointercancel', off, true);
    return () => {
      window.removeEventListener('pointerup', off, true);
      window.removeEventListener('pointercancel', off, true);
    };
  }, []);
  useEffect(() => () => {
    // 다시 마운트(StrictMode·Activity)되면 schedule 이 새로 걸 수 있게 비운다
    frameRef.current?.cancel();
    wetFrame.current?.cancel();
    cancelAnimationFrame(lingerRaf.current);
    lingerRaf.current = 0;
    if (liveTimer.current) { clearTimeout(liveTimer.current); liveTimer.current = null; }
    // 그리는 도중 사라지면(도구 끔·쪽 이동) 받는 쪽의 진행 중 획도 버리게 한다
    if (drawing.current && !drawing.current.erasing) onLiveCancelRef.current?.();
  }, []);

  // ── 진행 중 획 라이브 전송 ──
  const flushLive = useCallback(() => {
    if (liveTimer.current) { clearTimeout(liveTimer.current); liveTimer.current = null; }
    const d = drawing.current;
    const live = onLiveRef.current;
    if (!d || d.erasing || !live) return;
    if (d.kind === 'path') {
      if (d.pts.length <= liveSent.current) return;
      live({ tool: d.tool, kind: d.kind, color: d.color, size: d.size, start: liveSent.current, pts: d.pts.slice(liveSent.current) });
      liveSent.current = d.pts.length;
    } else {
      // 도형은 끝점만 바뀐다 — 매번 전체(2점)를 start=0 으로 보내 교체한다.
      live({ tool: d.tool, kind: d.kind, color: d.color, size: d.size, start: 0, pts: d.pts.slice() });
      liveSent.current = d.pts.length;
    }
  }, []);
  const queueLive = () => {
    if (!onLiveRef.current || liveTimer.current) return;
    liveTimer.current = setTimeout(flushLive, LIVE_INTERVAL_MS);
  };

  // 획을 잡고 있는 동안만 pointerdown 때 읽은 위치를 쓴다(그 밖에는 — 더블클릭 등 — 지금 위치)
  const box = (): DOMRect => (activePointer.current !== null && rect.current) || wetRef.current!.getBoundingClientRect();
  const pt = (e: XY): Pt => {
    const r = box();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  // 표본 하나를 1€ 필터에 넣어 정규화 점으로(필터는 CSS px 로 동작)
  const smoothPt = (f: InkSmoother, e: XY & { timeStamp: number }): Pt => {
    const r = box();
    const [x, y] = f.push(e.clientX - r.left, e.clientY - r.top, e.timeStamp);
    return [x / r.width, y / r.height];
  };
  const capture = (e: ReactPointerEvent) => { try { wetRef.current?.setPointerCapture(e.pointerId); } catch { /* 합성 이벤트 등 */ } };
  const canEdit = (st: Stroke) => !editableIds || (st.id !== undefined && editableIds.has(st.id));

  const eraseAt = (p: Pt) => {
    const list = strokesRef.current;
    const i = hitIndex(list, p, aspectRef.current);
    const id = i >= 0 ? list[i].id : undefined;
    if (id !== undefined) onErase?.(id);
  };

  // ── 텍스트 입력창 ──
  const [textEditor, setTextEditorState] = useState<TextEditor | null>(null);
  // blur 가 낡은 클로저로 불려도 Escape 취소가 살아 있도록, 현재 편집 상태를 ref 에 동기로 둔다.
  const editorRef = useRef<TextEditor | null>(null);
  const setTextEditor = (v: TextEditor | null) => { editorRef.current = v; setTextEditorState(v); };
  const taRef = useRef<HTMLTextAreaElement>(null);
  const teKey = textEditor ? `${textEditor.editId || ''}:${textEditor.x},${textEditor.y}` : null;
  // React autoFocus 는 pointerdown 처리 중 마운트되면 body 로 되돌아간다 — 다음 프레임과 60ms 뒤 두 번 명시 focus.
  useEffect(() => {
    if (!teKey) return;
    const focus = () => {
      const el = taRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const n = el.value.length;
      try { el.setSelectionRange(n, n); } catch { /* noop */ }
    };
    const raf = requestAnimationFrame(focus);
    const t = setTimeout(focus, 60);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [teKey]);

  const commitText = () => {
    const te = editorRef.current; // Escape 로 취소됐으면 null — 이어지는 blur 가 커밋하지 못한다
    setTextEditor(null);
    if (!te) return;
    const val = te.value.trim();
    const st: Stroke | null = val ? { tool: 'text', kind: 'text', color: te.color || color, pts: [[te.x, te.y]], text: val, size: te.size || width } : null;
    // 편집 = 옛 획을 새 획으로(onReplace — 실행 취소 한 단계), 없으면 옛 획 제거 후 새로 커밋. 빈 값이면 삭제만.
    if (te.editId && st && onReplace) { onReplace(te.editId, st); return; }
    if (te.editId) onErase?.(te.editId);
    if (st) onCommitRef.current(st);
  };
  const editText = (st: Stroke) =>
    setTextEditor({ x: st.pts[0][0], y: st.pts[0][1], value: st.text || '', editId: st.id, color: st.color, size: st.size || 1 });

  const endSelect = () => {
    const d = dragRef.current;
    dragRef.current = null;
    activePointer.current = null;
    rect.current = null;
    if (d && (Math.abs(d.dx) > MOVE_EPS || Math.abs(d.dy) > MOVE_EPS)) {
      const nid = onMove?.(d.id, d.dx, d.dy);
      if (nid) setSelId(nid); // 옮긴 획은 새 id 로 다시 커밋되므로 선택을 이어준다
    }
    schedule();
  };

  const resetDraft = () => {
    if (liveTimer.current) { clearTimeout(liveTimer.current); liveTimer.current = null; }
    drawing.current = null;
    smoother.current = null;
    predicted.current = [];
    rect.current = null;
    activeType.current = null;
    lastErase.current = null;
    liveSent.current = 0;
    scheduleWet();
  };
  // 확정한 획을 아래 캔버스로 넘긴다(사라졌다 나타나는 깜빡임 없이).
  // - 불투명 펜·도형: 위 캔버스에 두 프레임 남겨 아래 캔버스가 확정 획을 그린 프레임과 겹치게(겹쳐도 같은 모습).
  // - 형광펜(반투명): 겹치면 그 프레임만 진해 보이므로 남기지 않는다 — 아래 캔버스에 지금 바로 그리고 위 캔버스는 같은 태스크에서 비운다.
  //   (저지연 위 캔버스가 먼저 화면에 나가면 한 프레임 옅어 보일 수 있다 — 진해지는 것보다 덜 거슬린다.)
  const handOff = (st: Stroke) => {
    cancelAnimationFrame(lingerRaf.current);
    if (st.tool === 'hl') {
      linger.current = null;
      const c = canRef.current, ctx = c?.getContext('2d');
      if (ctx && w) {
        const dpr = sizeRef.current.dpr || window.devicePixelRatio || 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawStroke(ctx, st, w, aspect);
      }
      wetFrame.current?.cancel();
      paintWetRef.current();
      return;
    }
    linger.current = st;
    scheduleWet();
    let n = 0;
    const tick = () => {
      if (++n < 2) { lingerRaf.current = requestAnimationFrame(tick); return; }
      lingerRaf.current = 0;
      if (linger.current === st) { linger.current = null; scheduleWet(); }
    };
    lingerRaf.current = requestAnimationFrame(tick);
  };
  // 진행 중 획을 확정한다(손 뗌·캔버스 이탈 공통). 라이브 잔여분을 먼저 보내고, 점은 여기서 한 번 단순화한다.
  const finish = () => {
    const d = drawing.current;
    if (d && !d.erasing) flushLive();
    resetDraft();
    activePointer.current = null;
    if (d && !d.erasing) {
      const st = simplifyStroke({ tool: d.tool, kind: d.kind, color: d.color, pts: d.pts, size: d.size });
      onCommitRef.current(st);
      handOff(st);
    }
  };
  // 포인터 취소(터치 제스처·팜리젝션 등) — 커밋 없이 버린다.
  const cancelDraft = () => {
    const d = drawing.current;
    resetDraft();
    if (d && !d.erasing) onLiveCancelRef.current?.();
    dragRef.current = null;
    activePointer.current = null;
    schedule();
  };
  const mine = (e: ReactPointerEvent) => activePointer.current === null || activePointer.current === e.pointerId;
  // 표본들을 진행 중 획에 더한다(평활 + 너무 가까운 표본 버리기). 획 점 한도에 닿으면 확정하고 이어서 새 획.
  const addSamples = (d: Draft, samples: readonly (XY & { timeStamp: number })[]) => {
    const f = smoother.current;
    if (!f) return;
    for (const s of samples) {
      const q = smoothPt(f, s);
      if (!farEnough(d.pts[d.pts.length - 1], q, w, aspectRef.current)) continue;
      d.pts.push(q);
      if (d.pts.length >= INK_MAX_POINTS) {
        // 서버 한도(획당 점 수·페이로드)를 넘기지 않도록 여기서 확정하고 이어서 새 획을 시작한다.
        const { tool: t, color: c, size: z } = d;
        const keep = activePointer.current, keepType = activeType.current, keepRect = rect.current;
        finish();
        activePointer.current = keep; activeType.current = keepType; rect.current = keepRect;
        drawing.current = { tool: t, kind: 'path', color: c, size: z, pts: [q] };
        smoother.current = f; // 같은 필터를 이어 써서 이음매가 튀지 않게
        return addSamples(drawing.current, samples.slice(samples.indexOf(s) + 1));
      }
    }
  };

  const isShape = tool === 'line' || tool === 'rect';

  const handlers = !interactive ? {} : {
    onPointerDown: (e: ReactPointerEvent) => {
      const verdict = palm.current.down(e, activePointer.current !== null ? activeType.current : null);
      if (verdict === 'ignore') return;
      if (verdict === 'cancel-touch') {
        cancelDraft();
        if (e.pointerType === 'touch') return; // 두 번째 손가락: 그리던 것만 버린다
      }
      if (activePointer.current !== null) return; // 이미 다른 포인터가 잡고 있다
      rect.current = wetRef.current?.getBoundingClientRect() ?? null;
      const p = pt(e);
      if (tool === 'select') {
        e.preventDefault();
        const list = strokesRef.current;
        const i = hitIndex(list, p, aspectRef.current, (s) => s.kind === 'text' && canEdit(s));
        if (i < 0) { setSelId(null); return; }
        const st = list[i];
        setSelId(st.id ?? null);
        if (st.id !== undefined) {
          dragRef.current = { id: st.id, from: p, dx: 0, dy: 0 };
          activePointer.current = e.pointerId;
        }
        capture(e);
        return;
      }
      if (tool === 'text') {
        e.preventDefault(); // 기본 포커스 이동(→ body) 차단 — 새 입력창이 커서를 잡게
        commitText();
        const list = strokesRef.current;
        const i = hitIndex(list, p, aspectRef.current, (s) => s.kind === 'text' && canEdit(s));
        if (i >= 0) { editText(list[i]); return; }
        setTextEditor({ x: p[0], y: p[1], value: '', size: width });
        return;
      }
      capture(e);
      activePointer.current = e.pointerId;
      activeType.current = e.pointerType;
      if (tool === 'eraser') { drawing.current = { tool, kind: 'path', color, size: width, pts: [], erasing: true }; lastErase.current = p; eraseAt(p); return; }
      liveSent.current = 0;
      if (isShape) drawing.current = { tool, kind: tool as InkKind, color, size: width, pts: [p, p] };
      else {
        const f = createInkSmoother();
        smoother.current = f;
        drawing.current = { tool, kind: 'path', color, size: width, pts: [smoothPt(f, e)] };
      }
      queueLive();
      scheduleWet();
    },
    onPointerMove: (e: ReactPointerEvent) => {
      palm.current.move(e);
      if (!mine(e)) return;
      if (tool === 'select') {
        const d = dragRef.current;
        if (!d) return;
        const p = pt(e);
        d.dx = p[0] - d.from[0];
        d.dy = p[1] - d.from[1];
        schedule();
        return;
      }
      const d = drawing.current;
      if (!d) return;
      const native = e.nativeEvent;
      if (d.erasing) {
        for (const s of coalescedSamples(native)) {
          const p = pt(s);
          if (lastErase.current && !farEnough(lastErase.current, p, w, aspectRef.current, ERASE_STEP_PX)) continue;
          lastErase.current = p;
          eraseAt(p);
        }
        return;
      }
      if (isShape) d.pts[1] = pt(e);
      else {
        addSamples(d, coalescedSamples(native));
        // 예측 표본: 필터 사본에 흘려 미리보기 꼬리만(저장·전송 안 함)
        const pred = predictedSamples(native).filter((s) => s.timeStamp - native.timeStamp <= PREDICT_MAX_MS);
        const cur = drawing.current;
        if (pred.length && smoother.current && cur) {
          const f = smoother.current.clone();
          predicted.current = pred.map((s) => smoothPt(f, s));
        } else predicted.current = [];
      }
      queueLive();
      scheduleWet();
    },
    onPointerUp: (e: ReactPointerEvent) => {
      palm.current.release(e);
      if (!mine(e) || activePointer.current === null) return;
      if (tool === 'select') { endSelect(); return; }
      // 손을 뗀 자리 그대로(필터를 거치지 않은 원래 좌표 — 평활 지연만큼 짧게 끝나지 않게). 예측 꼬리는 버린다.
      const d = drawing.current;
      if (d && !d.erasing && d.kind === 'path') {
        const end = pt(e);
        if (farEnough(d.pts[d.pts.length - 1], end, w, aspectRef.current)) d.pts.push(end);
      }
      finish();
    },
    onPointerLeave: (e: ReactPointerEvent) => {
      if (e.pointerType === 'touch') palm.current.release(e);
      // 캡처 중에는 leave 가 오지 않는다 — 캡처가 안 된 경우(합성 이벤트)만 여기서 확정
      if (!mine(e) || activePointer.current === null) return;
      if (tool === 'select') endSelect(); else finish();
    },
    onPointerCancel: (e: ReactPointerEvent) => { palm.current.release(e); if (activePointer.current === e.pointerId) cancelDraft(); },
    // 캡처가 정상 종료(up) 뒤에는 이미 상태가 비어 있어 무해하다. 그 밖의 캡처 상실은 취소로 본다.
    onLostPointerCapture: (e: ReactPointerEvent) => { palm.current.release(e); if (activePointer.current === e.pointerId) cancelDraft(); },
    onDoubleClick: (e: ReactMouseEvent) => {
      if (tool !== 'select') return;
      const list = strokesRef.current;
      const i = hitIndex(list, pt(e), aspectRef.current, (st) => st.kind === 'text' && canEdit(st));
      if (i >= 0) { dragRef.current = null; editText(list[i]); } // 텍스트 도구와 같은 편집창
    },
  };

  const cursor: CSSProperties['cursor'] = !interactive ? 'default'
    : tool === 'select' ? 'default' : tool === 'text' ? 'text' : tool === 'eraser' ? 'cell' : 'crosshair';

  return (
    <div ref={wrapRef} style={{ position: 'absolute', inset: 0 }}>
      {/* width·height 100%: 크기를 재기 전(도구를 고른 직후 첫 프레임)에도 캔버스 상자가 기본 300×150 이 아니라 층 전체 —
          그때 시작한 획이 엉뚱한 좌표로 저장 거절되거나, 300×150 밖에서 시작한 획이 아예 잡히지 않던 문제(2026-11-02 QA) */}
      <canvas ref={canRef} aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
      {/* 위 캔버스: 그리는 중인 획(저지연) + 포인터 입력 */}
      <canvas ref={wetRef} {...handlers} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor, touchAction: 'none' }} />
      {textEditor && (
        <textarea
          ref={taRef}
          rows={1}
          value={textEditor.value}
          onChange={(e) => { const cur = editorRef.current; if (cur) setTextEditor({ ...cur, value: e.target.value }); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); }
            if (e.key === 'Escape') setTextEditor(null);
          }}
          onBlur={commitText}
          maxLength={500}
          placeholder="텍스트 입력… (Enter로 확정)"
          style={{
            position: 'absolute', left: `${textEditor.x * 100}%`, top: `${textEditor.y * 100}%`,
            font: `600 ${22 * (w / 1000) * (textEditor.size || width)}px ${INK_FONT_FAMILY}`,
            color: textEditor.color || color, background: 'rgba(255,255,255,.92)',
            border: `1px dashed ${SELECT_COLOR}`, borderRadius: 4, padding: '2px 4px', outline: 'none', resize: 'none',
            minWidth: 120, lineHeight: 1.3, zIndex: 5,
          }}
        />
      )}
    </div>
  );
}
