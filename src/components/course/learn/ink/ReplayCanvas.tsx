'use client';

// 다시보기 캔버스(InkLayer 안, 교안 위): 컨트롤러의 재생 시각까지 시작한 획을 그린다.
// - 캔버스 크기는 폭·비율·dpr 이 바뀔 때만 다시 맞춘다(프레임마다 비트맵을 다시 만들지 않는다).
// - 다 그려진 획은 화면 밖 캔버스에 쌓아 두고(앞에서부터 늘어남), 프레임마다 그것을 복사한 뒤 그리는 중인 획(최대 400ms 분량)만 새로 그린다.
//   뒤로 탐색하면 화면 밖 캔버스를 처음부터 다시 쌓는다.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { drawStroke, type Stroke } from '@/lib/ink/strokes';
import { partialStroke, replayCounts, strokeProgress } from '@/lib/ink/replay';
import type { ReplayController } from '@/lib/ink/replay-controller';

export interface ReplayCanvasProps {
  strokes: readonly Stroke[];
  starts: readonly number[];
  ctl: ReplayController;
  aspect: number;
  boxW?: number;
}

export default function ReplayCanvas({ strokes, starts, ctl, aspect, boxW }: ReplayCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canRef = useRef<HTMLCanvasElement>(null);
  const cache = useRef<{ can: HTMLCanvasElement | null; done: number }>({ can: null, done: 0 });
  const geo = useRef({ w: 0, h: 0, dpr: 1 });
  const [measured, setMeasured] = useState(0);
  const w = boxW || measured;

  useEffect(() => {
    if (boxW) return;
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setMeasured(el.getBoundingClientRect().width);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxW]);

  const paint = () => {
    const c = canRef.current;
    const { w: gw, dpr } = geo.current;
    if (!c || !gw) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const t = ctl.t;
    const { done, started } = replayCounts(starts, t);
    const ch = cache.current;
    const off = ch.can!;
    const octx = off.getContext('2d');
    if (!octx) return;
    if (done < ch.done) { octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, off.width, off.height); ch.done = 0; }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let i = ch.done; i < done; i++) drawStroke(octx, strokes[i], gw, aspect);
    ch.done = done;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(off, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let i = done; i < started; i++) {
      const s = partialStroke(strokes[i], strokeProgress(starts[i], t));
      if (s) drawStroke(ctx, s, gw, aspect);
    }
  };
  const paintRef = useRef(paint);
  useLayoutEffect(() => { paintRef.current = paint; });

  // 크기·비율·획이 바뀔 때만 비트맵을 다시 맞추고 처음부터 쌓는다
  useLayoutEffect(() => {
    const c = canRef.current;
    if (!c || !w) return;
    const h = w * aspect;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    const off = (cache.current.can ??= document.createElement('canvas'));
    off.width = c.width;
    off.height = c.height;
    cache.current.done = 0;
    geo.current = { w, h, dpr };
    paintRef.current();
  }, [w, aspect, strokes, starts]);

  useEffect(() => ctl.onFrame(() => paintRef.current()), [ctl]);

  return (
    <div ref={wrapRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <canvas ref={canRef} aria-hidden="true" style={{ position: 'absolute', inset: 0 }} />
    </div>
  );
}
