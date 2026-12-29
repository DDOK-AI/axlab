'use client';

// 판서 다시보기 한 번의 진행: 그 쪽의 공유 판서를 받아(쪽이 바뀌면 다시) 재생 컨트롤러를 만든다.
import { useEffect, useMemo, useState } from 'react';
import { createReplayController, type ReplayController } from '@/lib/ink/replay-controller';
import { compressStarts } from '@/lib/ink/replay';
import type { Stroke } from '@/lib/ink/strokes';

export type ReplaySession =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'empty' }
  | { status: 'ready'; strokes: Stroke[]; starts: number[]; ctl: ReplayController };

interface Loaded { key: string; events: Array<{ stroke: Stroke; offsetMs: number }> | null } // null = 불러오지 못함

const raf = { request: (cb: (now: number) => void) => requestAnimationFrame(cb), cancel: (id: number) => cancelAnimationFrame(id) };

/** open 이 아니면 null. courseId·page(0부터)가 바뀌면 시각·재생을 처음으로 되돌리고 다시 받는다. */
export function useReplay(courseId: string, page: number, open: boolean): ReplaySession | null {
  const key = courseId + '|' + page;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch('/api/courses/' + encodeURIComponent(courseId) + '/ink/replay?page=' + page, { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { events?: Loaded['events'] }) => { if (alive) setLoaded({ key, events: Array.isArray(d.events) ? d.events : [] }); })
      .catch(() => { if (alive) setLoaded({ key, events: null }); });
    return () => { alive = false; setLoaded(null); }; // 닫거나 쪽이 바뀌면 받은 것을 버린다(다시 열 때 옛 판서가 비치지 않게)
  }, [open, courseId, page, key]);

  const events = open && loaded?.key === key ? loaded.events : undefined;
  const ctl = useMemo(
    () => (events && events.length ? createReplayController(compressStarts(events.map((e) => e.offsetMs)), raf) : null),
    [events],
  );
  // 닫기·쪽 바뀜·언마운트: 예약한 프레임을 끊는다
  useEffect(() => () => ctl?.stop(), [ctl]);

  const ready = useMemo<ReplaySession | null>(
    () => (ctl && events ? { status: 'ready', strokes: events.map((e) => e.stroke), starts: [...ctl.starts], ctl } : null),
    [ctl, events],
  );
  if (!open) return null;
  if (events === undefined) return { status: 'loading' };
  if (events === null) return { status: 'error' };
  return ready ?? { status: 'empty' };
}
