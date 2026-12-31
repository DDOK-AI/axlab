'use client';

// 교안 한 쪽 위 판서 층 합성: 공유 판서(강사) · 진행 중 획(라이브) · 내 개인 필기.
// - 아래 캔버스들(보기 전용, 포인터 없음): 편집하지 않는 층 + 진행 중 획. 확정 획 캔버스와 진행 중 캔버스를 나눠, 진행 중 묶음이
//   초당 수십 개 와도 진행 중 캔버스만 rAF 한 번에 한 번 다시 그린다. 진행 중 획은 스토어 상태가 아니라 liveInk() 를 구독한다.
// - 도구를 고르면(tool) 편집하는 층(layer)만 위 InkCanvas 가 받는다 — 지우개·선택이 다른 층 획을 건드리지 않는다.
//   공유 층은 공유 판서 작성자(inkCanWrite)만. 도구가 없으면 판 전체가 pointer-events:none(교안 조작이 그대로 된다).
// - 판서는 지금 교안(csSlide.id)과 deckFileId 가 같을 때만 그린다.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import { deckOf, type InkItem, type InkLayerId } from '@/lib/course/actions/ink';
import type { LiveInk } from '@/lib/ink/live';
import { frameScheduler, type FrameScheduler } from '@/lib/ink/frame';
import { drawStroke, type InkTool, type Stroke } from '@/lib/ink/strokes';
import { InkCanvas } from './InkCanvas';
import ReplayCanvas from './ReplayCanvas';
import type { ReplaySession } from './useReplay';

export interface InkLayerProps {
  /** 쪽 높이/폭 — 확정 획에 함께 저장한다(서버 좌표 검증) */
  aspect: number;
  /** 부모가 아는 쪽 폭(px) */
  boxW?: number;
  /** 고른 도구(null = 보기만) */
  tool: InkTool | null;
  color: string;
  width?: number;
  /** 그리는 층: 공유 판서 또는 내 개인 필기 */
  layer: InkLayerId;
  /** 강사 판서 보기(수강생 토글) */
  showShared?: boolean;
  /** 다시보기 중(로딩·준비) — 지금 공유 판서·진행 중 획은 숨기고, 준비되면 재생 판서를 그 자리에 그린다 */
  replay?: ReplaySession | null;
}

/** 판서 판이 포인터를 받는가 — 도구를 골랐고 그 층에 쓸 수 있을 때만(아니면 교안 PDF·HTML 조작이 그대로 된다). */
export function inkEditing(tool: InkTool | null, layer: InkLayerId, canWriteShared: boolean): boolean {
  return tool !== null && (layer === 'mine' || canWriteShared);
}

const EMPTY: readonly InkItem[] = [];
const LIVE_SWEEP_MS = 2000;
const toStrokes = (l: readonly InkItem[]): Stroke[] => l.map((x) => Object.assign({}, x.stroke, { id: x.strokeId }));

export default function InkLayer({ aspect, boxW, tool, color, width = 1, layer, showShared = true, replay = null }: InkLayerProps) {
  const store = useCourseStore();
  const ink = useCourse((s) => s.ink);
  const deck = useCourse(deckOf);
  const canWrite = useCourse((s) => s.inkCanWrite);
  const live = useMemo(() => store.getState().liveInk(), [store]);

  const replaying = replay !== null;
  const editing = !replaying && inkEditing(tool, layer, canWrite);
  const current = ink.deckFileId === deck;
  const shared = current && showShared && !replaying ? ink.shared : EMPTY;
  const mine = current ? ink.mine : EMPTY;
  const editList = layer === 'shared' ? shared : mine;
  const editStrokes = useMemo(() => toStrokes(editList), [editList]);
  // 아래 캔버스: 공유 → (진행 중) → 내 필기. 편집 중인 층은 위 캔버스가 그린다.
  const below = useMemo(() => toStrokes(editing && layer === 'shared' ? EMPTY : shared), [editing, layer, shared]);
  const above = useMemo(() => toStrokes(editing && layer === 'mine' ? EMPTY : mine), [editing, layer, mine]);
  const editableIds = useMemo(() => new Set(editStrokes.map((s) => s.id!)), [editStrokes]);

  const st = () => store.getState();
  return (
    <div className="ink-layer" style={{ position: 'absolute', inset: 0, pointerEvents: editing ? 'auto' : 'none' }}>
      {/* 진행 중 획은 공유 판서다 — 강사 판서 보기를 껐거나 교안이 다르면 그리지 않는다 */}
      <BaseInk below={below} above={above} live={live} showLive={current && showShared && !replaying} aspect={aspect} boxW={boxW} />
      {replay?.status === 'ready' && <ReplayCanvas strokes={replay.strokes} starts={replay.starts} ctl={replay.ctl} aspect={aspect} boxW={boxW} />}
      {editing && tool && (
        <InkCanvas
          strokes={editStrokes}
          tool={tool}
          color={color}
          width={width}
          aspect={aspect}
          boxW={boxW}
          editableIds={editableIds}
          onCommit={(s) => { st().inkCommit(s, layer, aspect); }}
          onErase={(id) => st().inkErase(id, layer)}
          onReplace={(id, s) => { st().inkReplace(id, s, layer, aspect); }}
          onMove={(id, dx, dy) => st().inkMove(id, dx, dy, layer, aspect)}
          onLive={layer === 'shared' ? (b) => st().inkLive(b) : undefined}
          onLiveCancel={layer === 'shared' ? () => st().inkLiveCancel() : undefined}
        />
      )}
    </div>
  );
}

// 보기 전용 캔버스 세 장(아래 공유 · 진행 중 · 위 내 필기) — 진행 중 묶음이 초당 수십 번 와도 진행 중 캔버스만 다시 그리고,
// 확정 획 캔버스는 획이 바뀔 때만 그린다(획이 많은 쪽에서도 라이브가 가볍다). 바뀜이 몇 번이 오든 캔버스마다 rAF 한 번.
// 진행 중 획은 1초 넘게 끊기면 숨긴다(그때 한 번 더 그린다). 그리는 함수는 보내는 쪽 InkCanvas 와 같은 drawStroke.
type Geo = { w: number; h: number; dpr: number };
/** 캔버스 백스토어를 쪽 크기 × dpr 에 맞춘다(바뀔 때만 — 같은 크기로 다시 맞추면 내용이 지워진다). 2D 컨텍스트를 돌려준다. */
function fitCanvas(c: HTMLCanvasElement, g: Geo, last: { current: Geo }): CanvasRenderingContext2D | null {
  const sz = last.current;
  if (sz.w !== g.w || sz.h !== g.h || sz.dpr !== g.dpr) {
    c.width = Math.round(g.w * g.dpr);
    c.height = Math.round(g.h * g.dpr);
    c.style.width = `${g.w}px`;
    c.style.height = `${g.h}px`;
    last.current = g;
  }
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
  ctx.clearRect(0, 0, g.w, g.h);
  return ctx;
}

function BaseInk({ below, above, live, showLive, aspect, boxW }: { below: Stroke[]; above: Stroke[]; live: LiveInk; showLive: boolean; aspect: number; boxW?: number }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const belowRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const aboveRef = useRef<HTMLCanvasElement>(null);
  const [measuredW, setMeasuredW] = useState(0);
  const w = boxW || measuredW;
  const sizes = { below: useRef<Geo>({ w: 0, h: 0, dpr: 0 }), live: useRef<Geo>({ w: 0, h: 0, dpr: 0 }), above: useRef<Geo>({ w: 0, h: 0, dpr: 0 }) };
  // 다음 프레임에 한 번 그리기(src/lib/ink/frame.ts) — 확정 획 캔버스와 진행 중 캔버스 따로
  const frameRef = useRef<FrameScheduler | null>(null);
  const liveFrameRef = useRef<FrameScheduler | null>(null);
  const hideRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const propsRef = useRef({ below, above, live, showLive, aspect, w });
  useLayoutEffect(() => { propsRef.current = { below, above, live, showLive, aspect, w }; });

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

  const paintRef = useRef(() => {});
  const paintLiveRef = useRef(() => {});
  const scheduleLive = useCallback(() => { (liveFrameRef.current ??= frameScheduler(() => paintLiveRef.current())).schedule(); }, []);
  const schedule = useCallback(() => {
    (frameRef.current ??= frameScheduler(() => paintRef.current())).schedule();
    scheduleLive();
  }, [scheduleLive]);
  const geo = (): Geo | null => {
    const p = propsRef.current;
    return p.w ? { w: p.w, h: p.w * p.aspect, dpr: window.devicePixelRatio || 1 } : null;
  };
  useLayoutEffect(() => {
    paintRef.current = () => {
      const g = geo();
      const p = propsRef.current;
      if (!g) return;
      const b = belowRef.current && fitCanvas(belowRef.current, g, sizes.below);
      if (b) for (const s of p.below) drawStroke(b, s, g.w, p.aspect);
      const a = aboveRef.current && fitCanvas(aboveRef.current, g, sizes.above);
      if (a) for (const s of p.above) drawStroke(a, s, g.w, p.aspect);
    };
    paintLiveRef.current = () => {
      const g = geo();
      const p = propsRef.current;
      if (!g || !liveRef.current) return;
      const ctx = fitCanvas(liveRef.current, g, sizes.live);
      if (ctx && p.showLive) for (const s of p.live.visible()) drawStroke(ctx, s, g.w, p.aspect);
      // 보이는 진행 중 획이 숨겨질 때 다시 그린다
      if (hideRef.current) clearTimeout(hideRef.current);
      const left = p.showLive ? p.live.nextHide() : null;
      hideRef.current = left === null ? null : setTimeout(() => { hideRef.current = null; scheduleLive(); }, left + 20);
    };
  });

  // 확정 획·크기 바뀜 → 다음 프레임에 한 번
  useEffect(() => { schedule(); }, [schedule, below, above, showLive, aspect, w]);
  // 진행 중 묶음 → 진행 중 캔버스만 다음 프레임에 한 번(같은 프레임의 묶음은 합쳐진다)
  useEffect(() => live.subscribe(scheduleLive), [live, scheduleLive]);
  // 묶음이 더 오지 않아도 오래 끊긴 진행 중 획을 주기적으로 버린다
  useEffect(() => {
    const t = setInterval(() => live.sweep(), LIVE_SWEEP_MS);
    return () => clearInterval(t);
  }, [live]);
  // 창 크기·전체화면 바뀜(같은 폭이어도 백스토어를 다시 맞춘다)
  useEffect(() => {
    window.addEventListener('resize', schedule);
    document.addEventListener('fullscreenchange', schedule);
    return () => {
      window.removeEventListener('resize', schedule);
      document.removeEventListener('fullscreenchange', schedule);
    };
  }, [schedule]);
  useEffect(() => () => {
    // 다시 마운트(StrictMode·Activity)되면 schedule 이 새로 걸 수 있게 비운다
    frameRef.current?.cancel();
    liveFrameRef.current?.cancel();
    if (hideRef.current) { clearTimeout(hideRef.current); hideRef.current = null; }
  }, []);

  const cs = { position: 'absolute', inset: 0 } as const;
  return (
    <div ref={wrapRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <canvas ref={belowRef} aria-hidden="true" style={cs} />
      <canvas ref={liveRef} aria-hidden="true" style={cs} />
      <canvas ref={aboveRef} aria-hidden="true" style={cs} />
    </div>
  );
}
