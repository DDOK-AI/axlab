// 판서 다시보기 재생 제어(상태 기계) — 화면(React)과 분리한 순수 로직. 시간 원천(rAF)은 밖에서 넣는다(시험에서는 가짜).
// - 시각 t 는 여기(컨트롤러)가 갖고, 캔버스는 onFrame(프레임마다)으로 그린다. 시계·탐색 막대 같은 화면 상태는 onUi — 바뀔 때와 일정 간격(기본 100ms)마다만 알린다.
// - 숨겨졌다 돌아온 탭처럼 프레임 사이가 길어도 한 번에 MAX_DT_MS 만 흐른다(끝으로 튀지 않게).
// - 탐색(seek)은 재생을 멈춘다. 끝까지 가면 저절로 멈추고, 끝에서 재생하면 처음부터.
import { advanceTime, clampTime, replayDuration, replayEnded, type ReplaySpeed } from './replay';

export const REPLAY_MAX_DT_MS = 100;
export const REPLAY_UI_INTERVAL_MS = 100;

export interface ReplayScheduler {
  request(cb: (now: number) => void): number;
  cancel(id: number): void;
}
export interface ReplayUi {
  t: number;
  playing: boolean;
  speed: ReplaySpeed;
  duration: number;
}

export function createReplayController(starts: readonly number[], sched: ReplayScheduler, uiIntervalMs = REPLAY_UI_INTERVAL_MS) {
  const duration = replayDuration(starts);
  let t = 0;
  let speed: ReplaySpeed = 1;
  let playing = false;
  let raf: number | null = null;
  let last = -1;
  let lastUi = -Infinity;
  let ui: ReplayUi = { t: 0, playing: false, speed: 1, duration };
  const frames = new Set<() => void>();
  const uis = new Set<() => void>();

  const emitFrame = () => frames.forEach((f) => f());
  const emitUi = (now = lastUi) => {
    lastUi = now;
    ui = { t, playing, speed, duration };
    uis.forEach((f) => f());
  };
  const cancelLoop = () => {
    if (raf !== null) sched.cancel(raf);
    raf = null;
    last = -1;
  };
  const loop = (now: number) => {
    raf = null;
    if (!playing) return;
    const dt = last < 0 ? 0 : Math.min(REPLAY_MAX_DT_MS, Math.max(0, now - last));
    last = now;
    t = advanceTime(t, dt, speed, duration);
    emitFrame();
    if (replayEnded(t, duration)) {
      playing = false;
      emitUi(now);
      return;
    }
    if (now - lastUi >= uiIntervalMs) emitUi(now);
    raf = sched.request(loop);
  };

  const api = {
    get t() { return t; },
    get duration() { return duration; },
    get playing() { return playing; },
    get speed() { return speed; },
    starts,
    play() {
      if (playing || duration === 0) return;
      if (replayEnded(t, duration)) { t = 0; emitFrame(); }
      playing = true;
      last = -1;
      raf = sched.request(loop);
      emitUi();
    },
    pause() {
      if (!playing) return;
      playing = false;
      cancelLoop();
      emitUi();
    },
    toggle() { if (playing) api.pause(); else api.play(); },
    /** 처음부터 다시 재생 */
    restart() {
      cancelLoop();
      playing = false;
      t = 0;
      emitFrame();
      api.play();
    },
    seek(to: number) {
      const was = playing;
      playing = false;
      cancelLoop();
      t = clampTime(to, duration);
      emitFrame();
      if (was || ui.t !== t) emitUi();
    },
    setSpeed(s: ReplaySpeed) {
      if (s === speed) return;
      speed = s; // 재생 중이어도 끊김 없이 — 다음 프레임부터 새 배속
      emitUi();
    },
    /** 화면을 떠날 때(닫기·언마운트·쪽 바뀜): 예약한 프레임을 취소하고 멈춘다. 구독은 구독한 쪽이 푼다. */
    stop() {
      playing = false;
      cancelLoop();
    },
    onFrame(cb: () => void) { frames.add(cb); return () => { frames.delete(cb); }; },
    onUi(cb: () => void) { uis.add(cb); return () => { uis.delete(cb); }; },
    uiSnapshot: () => ui,
  };
  return api;
}
export type ReplayController = ReturnType<typeof createReplayController>;
