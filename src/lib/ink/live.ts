// 진행 중 획 라이브(ink:live) — 보내는 쪽 묶음 만들기와 받는 쪽 이어 그리기. 순수 로직(DOM·소켓 없음).
// 묶음 모양: { page, sid, seq, start, tool, color, size, d }. d = encodeDelta(점) — 첫 점은 절대 좌표(양자화 1/4096), 나머지는 앞 점과의 차.
// 묶음마다 첫 점을 절대로 보내므로 휘발성 전송에서 묶음 하나가 빠져도 다음 묶음이 제자리에 그려진다(빠진 구간은 직선으로 이어진다).
// 늦게 들어온 사람도 다음 묶음부터 그린다(묶음마다 도구·색·굵기를 함께 보낸다). 확정 획(ink:stroke, strokeId = sid)이 오면 같은 sid 진행 중 획을 지운다.
import { INK_MAX_POINTS, decodeDelta, encodeDelta, type InkKind, type Pt, type Stroke } from './strokes';

/** 진행 중 획을 그리는 도구(텍스트·지우개·선택은 라이브가 없다). */
export type LiveTool = 'pen' | 'hl' | 'line' | 'rect';
export const LIVE_KIND: Record<LiveTool, InkKind> = { pen: 'path', hl: 'path', line: 'line', rect: 'rect' };
export const isLiveTool = (t: unknown): t is LiveTool => typeof t === 'string' && Object.hasOwn(LIVE_KIND, t);

/** 이어지는 점 묶음. start = 획 안에서 이 묶음 첫 점의 번호(0 이면 새 획, 도형은 늘 0 — 전체 교체). */
export interface LivePoints {
  page: number;
  sid: string;
  seq: number;
  start: number;
  tool: LiveTool;
  color: string;
  size: number;
  d: number[];
}
/** 그리던 획을 버렸다(포인터 취소) — 받는 쪽은 그 획을 바로 지운다. */
export interface LiveCancel {
  page: number;
  sid: string;
  cancel: true;
}
export type LiveMsg = LivePoints | LiveCancel;
/** 서버가 붙여 방송하는 모양(그린 사람·과정·지금 교안 — 받는 쪽은 교안·쪽이 다르면 버린다). */
export type LiveEvent = LiveMsg & { courseId: string; deckFileId: string | null; by: string };

/** 묶음이 이만큼 끊기면 그 진행 중 획을 숨긴다. */
export const LIVE_STALE_MS = 1000;
/** 이만큼 끊긴 진행 중 획은 버린다(숨긴 채 쌓이지 않게). */
export const LIVE_DROP_MS = 10_000;

// ── 보내는 쪽 ────────────────────────────────────────────────────────────────

export interface LiveBatchIn {
  tool: string;
  kind: InkKind;
  color: string;
  size: number;
  start: number;
  pts: Pt[];
}

/**
 * 캔버스의 묶음(InkCanvas onLive) → 보낼 메시지. 획 id(sid)는 첫 묶음에 새로 만들고, 확정(take)·취소(cancel) 때 비운다.
 * 확정 획은 take() 가 돌려준 sid 를 strokeId 로 쓴다 — 받는 쪽이 같은 sid 진행 중 획을 확정 획으로 바꾼다.
 */
export function createLiveSender(newId: () => string) {
  let cur: { sid: string; seq: number } | null = null;
  return {
    batch(page: number, b: LiveBatchIn): LivePoints | null {
      if (!isLiveTool(b.tool) || !b.pts.length) return null;
      // 펜·형광펜은 start 0 이 새 획이다 — 앞 획의 확정·취소를 놓쳤어도 sid 를 새로 만든다
      if (!cur || (b.kind === 'path' && b.start === 0 && cur.seq > 0)) cur = { sid: newId(), seq: 0 };
      return { page, sid: cur.sid, seq: cur.seq++, start: b.start, tool: b.tool, color: b.color, size: b.size, d: encodeDelta(b.pts) };
    },
    /** 확정: 지금 획 id(라이브를 보낸 적 없으면 새 id)를 돌려주고 비운다. */
    take(): string {
      const sid = cur?.sid ?? newId();
      cur = null;
      return sid;
    },
    /** 취소: 라이브를 보낸 획이었으면 그 id(받는 쪽에 취소를 알릴 것), 아니면 null. */
    cancel(): string | null {
      const sid = cur?.sid ?? null;
      cur = null;
      return sid;
    },
  };
}

// ── 받는 쪽 ─────────────────────────────────────────────────────────────────

export interface LiveStroke {
  sid: string;
  by: string;
  stroke: Stroke;
  seq: number;
  /** 마지막 묶음을 받은 시각 */
  at: number;
}

/**
 * 받은 진행 중 획 모음. 화면(InkLayer)은 subscribe 로 바뀜을 듣고 rAF 한 번에 visible() 을 그린다.
 * 상태를 스토어(React 상태)에 두지 않는다 — 초당 수십 번 바뀌는 값이 화면 전체를 다시 그리지 않게.
 */
export function createLiveInk(clock: () => number = Date.now) {
  const map = new Map<string, LiveStroke>();
  const subs = new Set<() => void>();
  const notify = () => subs.forEach((f) => f());
  const dropOld = (now: number): boolean => {
    let dropped = false;
    for (const [k, v] of map) {
      if (now - v.at > LIVE_DROP_MS) {
        map.delete(k);
        dropped = true;
      }
    }
    return dropped;
  };
  return {
    /** 묶음 하나(과정·쪽은 부르는 쪽이 이미 걸렀다). 그림이 바뀌었으면 true. */
    apply(m: LiveMsg & { by?: string }): boolean {
      const now = clock();
      dropOld(now);
      if ('cancel' in m) {
        const had = map.delete(m.sid);
        if (had) notify();
        return had;
      }
      const cur = map.get(m.sid);
      if (cur && m.seq <= cur.seq) return false; // 늦게 온(순서가 뒤집힌) 묶음
      const pts = decodeDelta(m.d);
      if (!pts.length) return false;
      let all: Pt[];
      if (!cur || m.start === 0) all = pts;
      else {
        const old = cur.stroke.pts;
        // 겹치면 start 부터 바꾸고, 빠진 묶음이 있으면(start > 길이) 그대로 이어 붙인다
        all = (m.start < old.length ? old.slice(0, m.start) : old).concat(pts);
      }
      if (all.length > INK_MAX_POINTS) all = all.slice(0, INK_MAX_POINTS);
      map.set(m.sid, {
        sid: m.sid, by: m.by ?? cur?.by ?? '', seq: m.seq, at: now,
        stroke: { id: m.sid, tool: m.tool, kind: LIVE_KIND[m.tool], color: m.color, size: m.size, pts: all },
      });
      notify();
      return true;
    },
    /** 확정 획이 왔다 — 같은 sid 진행 중 획을 지운다. */
    end(sid: string): void {
      if (map.delete(sid)) notify();
    },
    /** 쪽·교안이 바뀜 */
    clear(): void {
      if (!map.size) return;
      map.clear();
      notify();
    },
    /** 오래 끊긴 진행 중 획 버리기(화면이 주기적으로 부른다 — 묶음이 더 오지 않아도 쌓이지 않게). 버린 게 있으면 알린다. */
    sweep(now = clock()): void {
      if (dropOld(now)) notify();
    },
    /** 지금 보일 진행 중 획(LIVE_STALE_MS 넘게 끊긴 것은 숨긴다). */
    visible(now = clock()): Stroke[] {
      dropOld(now);
      const out: Stroke[] = [];
      for (const v of map.values()) if (now - v.at <= LIVE_STALE_MS) out.push(v.stroke);
      return out;
    },
    /** 보이는 획 중 가장 먼저 숨겨질 때까지 남은 시간(ms). 없으면 null — 화면이 그때 다시 그린다. */
    nextHide(now = clock()): number | null {
      let best: number | null = null;
      for (const v of map.values()) {
        const left = v.at + LIVE_STALE_MS - now;
        if (left >= 0 && (best === null || left < best)) best = left;
      }
      return best;
    },
    subscribe(fn: () => void): () => void {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    get size(): number {
      return map.size;
    },
  };
}
export type LiveInk = ReturnType<typeof createLiveInk>;
