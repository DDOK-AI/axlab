import { describe, expect, test } from 'vitest';
import { REPLAY_MAX_DT_MS, createReplayController, type ReplayScheduler } from '@/lib/ink/replay-controller';

// 가짜 프레임 시계: step(ms) 가 예약된 프레임 하나를 now 를 올려 실행한다.
function fake() {
  let now = 0;
  let id = 0;
  const pending = new Map<number, (n: number) => void>();
  const sched: ReplayScheduler = {
    request: (cb) => { pending.set(++id, cb); return id; },
    cancel: (i) => { pending.delete(i); },
  };
  return {
    sched,
    pending: () => pending.size,
    step(ms: number) {
      now += ms;
      const [k, cb] = [...pending][0] ?? [];
      if (k === undefined || !cb) return false;
      pending.delete(k);
      cb(now);
      return true;
    },
  };
}
const STARTS = [0, 1_000, 2_000]; // 길이 2,400ms

describe('재생 제어', () => {
  test('재생하면 프레임마다 시각이 흐르고(첫 프레임은 0), 배속을 곱한다', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    c.play();
    f.step(16); // 첫 프레임 dt=0
    expect(c.t).toBe(0);
    f.step(50);
    expect(c.t).toBe(50);
    c.setSpeed(4);
    f.step(50);
    expect(c.t).toBe(250);
  });

  test('프레임 사이가 길어도 한 번에 MAX_DT 만(숨겨진 탭)', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    c.play();
    f.step(16);
    f.step(60_000);
    expect(c.t).toBe(REPLAY_MAX_DT_MS);
    expect(c.playing).toBe(true);
  });

  test('끝까지 가면 자동으로 멈추고 프레임 예약이 남지 않는다. 끝에서 재생하면 처음부터', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    c.play();
    f.step(1);
    while (c.playing) f.step(100);
    expect(c.t).toBe(c.duration);
    expect(c.duration).toBe(2_400);
    expect(f.pending()).toBe(0);
    c.play();
    expect(c.t).toBe(0);
    expect(c.playing).toBe(true);
  });

  test('재생 중 탐색하면 멈추고 그 시각에 선다(범위 안으로)', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    c.play();
    f.step(1);
    f.step(50);
    c.seek(1_500);
    expect(c.playing).toBe(false);
    expect(c.t).toBe(1_500);
    expect(f.pending()).toBe(0);
    c.seek(99_999);
    expect(c.t).toBe(2_400);
    c.seek(-5);
    expect(c.t).toBe(0);
  });

  test('일시정지는 예약을 끊고 시각을 유지, 다시 재생하면 이어서', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    c.play();
    f.step(1);
    f.step(80);
    c.pause();
    expect(f.pending()).toBe(0);
    expect(c.t).toBe(80);
    c.play();
    f.step(1);
    f.step(20);
    expect(c.t).toBe(100);
  });

  test('처음부터 다시 재생', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    c.seek(2_000);
    c.restart();
    expect(c.t).toBe(0);
    expect(c.playing).toBe(true);
    expect(f.pending()).toBe(1);
  });

  test('stop(닫기·언마운트·쪽 바뀜): 예약한 프레임을 취소하고 멈춘다. 이후 프레임은 일어나지 않는다', () => {
    const f = fake();
    const c = createReplayController(STARTS, f.sched);
    let frames = 0;
    c.onFrame(() => { frames++; });
    c.play();
    f.step(1);
    f.step(50);
    const before = frames;
    c.stop();
    expect(c.playing).toBe(false);
    expect(f.pending()).toBe(0);
    expect(f.step(100)).toBe(false);
    expect(frames).toBe(before);
    expect(c.t).toBe(50);
  });

  test('획이 없으면(길이 0) 재생하지 않는다', () => {
    const f = fake();
    const c = createReplayController([], f.sched);
    c.play();
    expect(c.playing).toBe(false);
    expect(f.pending()).toBe(0);
  });

  test('화면 상태(onUi)는 일정 간격으로만, 상태가 바뀔 때는 바로 알린다', () => {
    const f = fake();
    const c = createReplayController([0, 100_000], f.sched, 100);
    let ui = 0;
    c.onUi(() => { ui++; });
    c.play(); // 즉시 1
    expect(ui).toBe(1);
    f.step(1);
    const afterFirst = ui;
    for (let i = 0; i < 9; i++) f.step(16); // 144ms 흐름(100ms 제한 안) → 간격 한 번 정도
    expect(ui - afterFirst).toBeLessThanOrEqual(2);
    expect(ui - afterFirst).toBeGreaterThanOrEqual(1);
    const before = ui;
    c.setSpeed(2);
    expect(ui).toBe(before + 1);
    expect(c.uiSnapshot()).toMatchObject({ speed: 2, playing: true });
  });
});
