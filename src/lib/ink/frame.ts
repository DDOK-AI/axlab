// 한 프레임에 한 번만 그리기(rAF 합치기). cancel 은 걸린 프레임을 취소하고 상태를 비운다 —
// 화면이 다시 마운트돼도(StrictMode·Activity) schedule 이 다시 걸린다(취소만 하고 비우지 않으면 영영 그리지 않는다).
export interface FrameScheduler {
  schedule(): void;
  cancel(): void;
}
export function frameScheduler(
  run: () => void,
  raf: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  caf: (id: number) => void = (id) => cancelAnimationFrame(id),
): FrameScheduler {
  let id = 0;
  return {
    schedule() {
      if (id) return;
      id = raf(() => { id = 0; run(); });
    },
    cancel() {
      if (id) caf(id);
      id = 0;
    },
  };
}
