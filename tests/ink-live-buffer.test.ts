import { expect, test } from 'vitest';
import { LIVE_DROP_MS, LIVE_STALE_MS, createLiveInk, createLiveSender, type LivePoints } from '@/lib/ink/live';
import type { Pt } from '@/lib/ink/strokes';

// 진행 중 획: 보내는 쪽 묶음(sid·seq·start·델타) ↔ 받는 쪽 이어 그리기(순서·빠진 묶음·도형 교체·숨김·취소·확정 교체).
const near = (a: Pt[], b: Pt[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((p, i) => {
    expect(Math.abs(p[0] - b[i][0])).toBeLessThanOrEqual(1 / 4096);
    expect(Math.abs(p[1] - b[i][1])).toBeLessThanOrEqual(1 / 4096);
  });
};
const penBatch = (start: number, pts: Pt[]) => ({ tool: 'pen', kind: 'path' as const, color: '#123456', size: 1, start, pts });

test('보내는 쪽: 첫 묶음에 sid 를 만들고 seq 를 올린다, 확정(take)은 그 sid 를 돌려주고 비운다', () => {
  let n = 0;
  const tx = createLiveSender(() => 'id' + ++n);
  const a = tx.batch(3, penBatch(0, [[0.1, 0.1], [0.2, 0.2]]))!;
  const b = tx.batch(3, penBatch(2, [[0.3, 0.3]]))!;
  expect([a.sid, a.seq, a.start, a.page, b.sid, b.seq, b.start]).toEqual(['id1', 0, 0, 3, 'id1', 1, 2]);
  // 묶음마다 첫 점은 절대 좌표(양자화)
  expect(b.d).toEqual([Math.round(0.3 * 4096), Math.round(0.3 * 4096)]);
  expect(tx.take()).toBe('id1');
  // 라이브 없이 확정(텍스트)은 새 id
  expect(tx.take()).toBe('id2');
  expect(tx.batch(3, penBatch(0, [[0.5, 0.5]]))!.sid).toBe('id3');
  expect(tx.cancel()).toBe('id3');
  expect(tx.cancel()).toBeNull();
  // 펜의 start 0 은 새 획(확정을 놓쳐도)
  tx.batch(0, penBatch(0, [[0.1, 0.1]]));
  tx.batch(0, penBatch(1, [[0.2, 0.1]]));
  expect(tx.batch(0, penBatch(0, [[0.9, 0.9]]))!.sid).toBe('id5');
  // 라이브가 없는 도구·빈 묶음은 보내지 않는다
  expect(tx.batch(0, { ...penBatch(0, [[0.1, 0.1]]), tool: 'text', kind: 'text' })).toBeNull();
  expect(tx.batch(0, penBatch(0, []))).toBeNull();
});

test('받는 쪽: 묶음을 이어 그리고, 늦게 온 묶음은 버리고, 빠진 묶음 뒤도 제자리에 그린다', () => {
  const rx = createLiveInk(() => 0);
  const tx = createLiveSender(() => 's1');
  const p1: Pt[] = [[0.1, 0.1], [0.15, 0.12]];
  const p2: Pt[] = [[0.2, 0.14], [0.25, 0.2]];
  const p3: Pt[] = [[0.3, 0.3]];
  const m1 = tx.batch(0, penBatch(0, p1))!;
  const m2 = tx.batch(0, penBatch(2, p2))!;
  const m3 = tx.batch(0, penBatch(4, p3))!;
  expect(rx.apply({ ...m1, by: 't' })).toBe(true);
  expect(rx.apply(m3)).toBe(true); // m2 가 빠졌다(휘발성)
  expect(rx.apply(m2)).toBe(false); // 뒤늦게 온 m2 는 버린다
  const [st] = rx.visible();
  expect(st).toMatchObject({ id: 's1', tool: 'pen', kind: 'path', color: '#123456' });
  near(st.pts, [...p1, ...p3]);
});

test('늦게 들어온 사람은 중간 묶음부터 그린다 · 도형은 늘 전체 교체', () => {
  const rx = createLiveInk(() => 0);
  const mid: LivePoints = { page: 0, sid: 'm', seq: 7, start: 120, tool: 'hl', color: '#ff0', size: 1, d: [410, 410, 4, 0] };
  rx.apply(mid);
  near(rx.visible()[0].pts, [[410 / 4096, 410 / 4096], [414 / 4096, 410 / 4096]]);
  const tx = createLiveSender(() => 'r');
  const line = (pts: Pt[]) => ({ tool: 'rect', kind: 'rect' as const, color: '#000', size: 1, start: 0, pts });
  rx.apply(tx.batch(0, line([[0.1, 0.1], [0.2, 0.2]]))!);
  rx.apply(tx.batch(0, line([[0.1, 0.1], [0.4, 0.3]]))!);
  const rect = rx.visible().find((s) => s.id === 'r')!;
  expect(rect.kind).toBe('rect');
  near(rect.pts, [[0.1, 0.1], [0.4, 0.3]]);
});

test('1초 넘게 끊기면 숨기고(다시 오면 보인다), 오래되면 버린다 · 취소·확정은 바로 지운다', () => {
  let now = 0;
  const rx = createLiveInk(() => now);
  const tx = createLiveSender(() => 'a');
  rx.apply(tx.batch(0, penBatch(0, [[0.1, 0.1]]))!);
  expect(rx.nextHide()).toBe(LIVE_STALE_MS);
  now = LIVE_STALE_MS;
  expect(rx.visible()).toHaveLength(1);
  now = LIVE_STALE_MS + 1;
  expect(rx.visible()).toHaveLength(0);
  expect(rx.nextHide()).toBeNull();
  rx.apply(tx.batch(0, penBatch(1, [[0.2, 0.2]]))!);
  expect(rx.visible()[0].pts).toHaveLength(2);
  now += LIVE_DROP_MS + 1;
  rx.apply({ page: 0, sid: 'other', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [1, 1] });
  expect(rx.size).toBe(1); // 'a' 는 버려졌다

  let calls = 0;
  const off = rx.subscribe(() => calls++);
  rx.apply({ page: 0, sid: 'other', cancel: true });
  expect(rx.size).toBe(0);
  rx.apply({ page: 0, sid: 'b', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [1, 1] });
  rx.end('b');
  expect(rx.size).toBe(0);
  rx.end('b'); // 없는 획은 알리지 않는다
  off();
  expect(calls).toBe(3);
});

test('오래 끊긴 진행 중 획은 묶음이 더 오지 않아도 sweep·visible 이 버린다', () => {
  let now = 0;
  const rx = createLiveInk(() => now);
  rx.apply({ page: 0, sid: 'a', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [1, 1] });
  let calls = 0;
  rx.subscribe(() => calls++);
  now = LIVE_DROP_MS;
  rx.sweep();
  expect([rx.size, calls]).toEqual([1, 0]);
  now = LIVE_DROP_MS + 1;
  rx.sweep();
  expect([rx.size, calls]).toEqual([0, 1]);
  rx.apply({ page: 0, sid: 'b', seq: 0, start: 0, tool: 'pen', color: '#000', size: 1, d: [1, 1] });
  now += LIVE_DROP_MS + 1;
  expect(rx.visible()).toEqual([]);
  expect(rx.size).toBe(0);
});
