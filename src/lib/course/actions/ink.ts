// 과정 화면 스토어 · 판서(교안 위 필기) 실시간과 강사 쪽 동기.
// - 지금 쪽 판서(ink): 소켓 ink:join 응답(연결·다시 연결 때 — 끊긴 동안 놓친 획을 맞춘다)과 쪽이 바뀔 때 GET /api/courses/<id>/ink?page=.
//   쪽은 화면에서 1부터(page), 판서·소켓에서는 0부터(ink.page). 교안이 바뀌면(csSlide.id) 비우고 다시 받는다.
// - 쓰기(확정 획·지우기·전체 지우기)는 화면에 먼저 반영하고 소켓으로 보낸다. 서버가 거절하면 되돌리고 토스트.
// - 진행 중 획: 그리는 쪽은 캔버스 묶음을 createLiveSender 로 바꿔 휘발성 ink:live 로, 받는 쪽은 createLiveInk 에 모아 화면(InkLayer)이 rAF 로 그린다
//   (스토어 상태에 두지 않는다 — 초당 수십 번 바뀐다). 확정 획(strokeId = sid)이 오면 같은 진행 중 획을 지운다.
// - 강사 쪽: 공유 판서 작성자(inkCanWrite)가 쪽·공유를 바꾸면 slide:page 로 알리고, 서버가 기억해 늦게 온 사람의 ink:join 에 준다.
//   받은 쪽은 instructorPage(“강사가 보는 쪽으로 이동”)를 바꾼다. 학습자의 sharing 은 학습자 자신의 “강사 따라가기” 켬/끔(처음 켬)이고
//   강사 값으로 덮지 않는다 — 강사가 공유 중이고 학습자 따라가기가 켜져 있을 때만 그 쪽으로 옮긴다.
// - 지우개로 문지르면 지우기를 모아(60ms·최대 200개) ink:erase 한 번으로 보낸다(한도·토스트 폭주 방지).
// - 실행 취소/다시(쪽·층마다, inkHistory): 내가 한 일(add·erase·replace·clear)을 기록하고 같은 소켓 동작으로 되돌린다
//   (add 취소 = 그 획 지우기, erase·clear 취소 = 같은 id 로 다시 저장, replace = 둘 다). 되살리는 획이 많으면 간격을 두고 보낸다(초당 한도).
import { api } from '@/lib/api';
import { createLiveInk, createLiveSender, type LiveBatchIn, type LiveEvent, type LiveInk } from '@/lib/ink/live';
import { translateStroke, type Pt, type Stroke } from '@/lib/ink/strokes';
import type { ChatAck, InkClearEvent, InkEraseEvent, InkStrokeEvent, SlidePageEvent } from '@/lib/socket-client';
import type { CourseActions, CourseState, CourseStore } from '../store';
import type { StoreCtx } from './ctx';

export type InkLayerId = 'shared' | 'mine';
export interface InkItem {
  strokeId: string;
  stroke: Stroke;
}
/** 한 쪽의 판서: 공유(강사) + 내 개인 필기. deckFileId·page 가 지금 교안·쪽과 같을 때만 그린다. */
export interface InkView {
  deckFileId: string | null;
  /** 0부터 */
  page: number;
  shared: InkItem[];
  mine: InkItem[];
}

/** 실행 취소 한 단계 — 되돌릴 때 같은 strokeId 로 다시 저장한다 */
export type InkOp =
  | { op: 'add'; item: InkItem }
  | { op: 'erase'; items: InkItem[] }
  | { op: 'replace'; removed: InkItem[]; added: InkItem }
  | { op: 'clear'; items: InkItem[] };
export interface InkHistory {
  undo: InkOp[];
  redo: InkOp[];
}
/** 실행 취소 기록 열쇠: 교안·쪽(0부터)·층 */
export const inkHistKey = (v: Pick<InkView, 'deckFileId' | 'page'>, layer: InkLayerId): string => (v.deckFileId ?? '') + '|' + v.page + '|' + layer;
const HIST_MAX = 100;
const NO_HIST: InkHistory = { undo: [], redo: [] };
export const inkHistOf = (s: Pick<CourseState, 'ink' | 'inkHistory'>, layer: InkLayerId): InkHistory => s.inkHistory[inkHistKey(s.ink, layer)] ?? NO_HIST;

export type InkActions = Pick<
  CourseActions,
  | 'joinInk' | 'loadInk' | 'inkCommit' | 'inkErase' | 'inkMove' | 'inkReplace' | 'inkClear' | 'inkUndo' | 'inkRedo'
  | 'inkLive' | 'inkLiveCancel' | 'liveInk'
  | 'applyInkStroke' | 'applyInkErase' | 'applyInkClear' | 'applyInkLive' | 'applySlidePage'
>;

/** 스토어 밖에 두는 판서 실행 상태(createCtx 가 만든다). */
export interface InkRuntime {
  live: LiveInk;
  sender: ReturnType<typeof createLiveSender>;
  /** ink:join 이 한 번이라도 성공했다 — 그 뒤로만 쪽이 바뀔 때 판서를 받는다(소켓 없는 화면·시험은 요청하지 않는다) */
  joined: boolean;
  /** 지금 교안에서 받은 마지막 강사 쪽 알림이 "공유 중"이었다 — 학습자가 따라가기를 켤 때 그때만 강사 쪽으로 간다 */
  instructorSharing: boolean;
}

// 획 id: 브라우저 crypto.randomUUID 는 보안 출처(https·localhost)에서만 있어 LAN http 에서는 쓰지 못한다
const newId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
export function createInkRuntime(): InkRuntime {
  return { live: createLiveInk(), sender: createLiveSender(newId), joined: false, instructorSharing: false };
}

export const deckOf = (s: Pick<CourseState, 'csSlide'>): string | null => (s.csSlide && !s.csSlide.processing ? s.csSlide.id ?? null : null);
const emptyView = (deckFileId: string | null, page: number): InkView => ({ deckFileId, page, shared: [], mine: [] });
export function inkState(s: Pick<CourseState, 'csSlide'>): Pick<CourseState, 'ink' | 'inkCanWrite' | 'inkHistory'> {
  return { ink: emptyView(deckOf(s), 0), inkCanWrite: false, inkHistory: {} };
}

// 보내는 획은 좌표를 1/10000 로 줄인다(양자화 1/4096 보다 촘촘 — 모양은 그대로, 직렬화 64KB 한도에 넉넉히).
// 쪽 밖(0..1 밖)으로 나간 점은 쪽 가장자리로 붙인다 — 서버(validateStroke)는 범위 밖 점이 하나라도 있으면 획 전체를 거절해,
// 펜을 쪽 바깥 여백까지 끌면 그린 획이 사라지고 '판서를 저장하지 못했어요' 만 남았다(2026-11-02 QA).
const round4 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
function wireStroke(st: Stroke): Stroke {
  const out: Stroke = { tool: st.tool, kind: st.kind, color: st.color, pts: st.pts.map((p): Pt => [round4(p[0]), round4(p[1])]) };
  if (st.size !== undefined) out.size = st.size;
  if (st.text !== undefined) out.text = st.text;
  if (st.fontSize !== undefined) out.fontSize = st.fontSize;
  return out;
}
function failText(r: ChatAck, what: 'save' | 'erase'): string {
  if (r.status === 0) return '연결이 끊겨 판서를 ' + (what === 'save' ? '저장하지' : '지우지') + ' 못했어요';
  if (r.status === 413) return '이 쪽에는 판서를 더 저장할 수 없어요';
  if (r.status === 429) return '판서를 너무 빠르게 보내고 있어요. 잠시 뒤에 다시 해 주세요';
  return what === 'save' ? '판서를 저장하지 못했어요' : '판서를 지우지 못했어요';
}
const NO_SOCKET: ChatAck = { error: 'Disconnected', status: 0 };
const ERASE_FLUSH_MS = 60;
// 되살릴 획이 이보다 많으면(전체 지우기 취소 등) 간격을 두고 하나씩 보낸다 — 초당 40 이벤트 한도 안(초당 약 20개)
const READD_BURST = 8;
const READD_GAP_MS = 50;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ERASE_BATCH_MAX = 200;
interface EraseQueue {
  deckFileId: string | null;
  page: number;
  items: { item: InkItem; at: number }[];
  t: ReturnType<typeof setTimeout>;
}
const upsert = (list: InkItem[], it: InkItem): InkItem[] =>
  list.some((x) => x.strokeId === it.strokeId) ? list.map((x) => (x.strokeId === it.strokeId ? it : x)) : list.concat([it]);

export function inkActions(ctx: StoreCtx): InkActions {
  const { set, get, opts, props, sock, ink, courseUrl } = ctx;
  const courseId = opts.courseId || '';
  const isStaff = props.viewerRole === 'staff';
  const send = (event: Parameters<NonNullable<StoreCtx['sock']['client']>['send']>[0], body: Record<string, unknown>): Promise<ChatAck> =>
    sock.client ? sock.client.send(event, { courseId, ...body }) : Promise.resolve(NO_SOCKET);
  // 지금 보고 있는 쪽의 그 층만 바꾼다(그 사이 쪽이 바뀌었으면 아무것도 안 한다)
  const editLayer = (deckFileId: string | null, page: number, layer: InkLayerId, fn: (l: InkItem[]) => InkItem[]) => {
    const v = get().ink;
    if (v.page !== page || v.deckFileId !== deckFileId) return;
    set({ ink: Object.assign({}, v, { [layer]: fn(v[layer]) }) });
  };
  // 층마다 모아 둔 지우기
  const eraseQ: Partial<Record<InkLayerId, EraseQueue>> = {};
  const flushErase = (layer: InkLayerId) => {
    const q = eraseQ[layer];
    if (!q) return;
    delete eraseQ[layer];
    clearTimeout(q.t);
    const strokeIds = q.items.map((x) => x.item.strokeId);
    void send('ink:erase', { page: q.page, shared: layer === 'shared', strokeIds }).then((r) => {
      if (r.ok) return;
      // 거절: 지운 순서의 반대로 지운 자리에 되돌린다(이미 다시 생긴 획은 건너뛴다)
      editLayer(q.deckFileId, q.page, layer, (l) => {
        const out = l.slice();
        for (const { item, at } of q.items.slice().reverse()) {
          if (!out.some((x) => x.strokeId === item.strokeId)) out.splice(Math.min(at, out.length), 0, item);
        }
        return out;
      });
      get().showToast(failText(r, 'erase'));
    });
  };

  // 획 하나 저장(화면 먼저). strokeId 를 주면 그 id 로(실행 취소로 되살리기), 아니면 새 id(공유 판서는 진행 중 획 sid).
  const commitRaw = (stroke: Stroke, layer: InkLayerId, aspect: number, id?: string): InkItem => {
    const shared = layer === 'shared';
    const strokeId = id ?? (shared ? ink.sender.take() : newId());
    const { deckFileId, page } = get().ink;
    const wire = wireStroke(stroke);
    editLayer(deckFileId, page, layer, (l) => upsert(l, { strokeId, stroke: wire }));
    dropQueuedErase(layer, strokeId);
    void send('ink:stroke', { page, shared, strokeId, stroke: wire, aspect }).then((r) => {
      if (r.ok) {
        // 저장된 모양으로 바꾼다 — 응답 전에 지웠으면(지우개·옮기기) 되살리지 않는다
        editLayer(deckFileId, page, layer, (l) => l.map((x) => (x.strokeId === strokeId ? { strokeId, stroke: (r.stroke as Stroke) ?? x.stroke } : x)));
        return;
      }
      editLayer(deckFileId, page, layer, (l) => l.filter((x) => x.strokeId !== strokeId));
      get().showToast(failText(r, 'save'));
    });
    return { strokeId, stroke: wire };
  };
  // 지운 획(없으면 null) — 보내기는 모아서(flushErase)
  const eraseRaw = (strokeId: string, layer: InkLayerId): InkItem | null => {
    const { deckFileId, page } = get().ink;
    const list = get().ink[layer];
    const at = list.findIndex((x) => x.strokeId === strokeId);
    if (at < 0) return null;
    const item = list[at];
    editLayer(deckFileId, page, layer, (l) => l.filter((x) => x.strokeId !== strokeId));
    const q = eraseQ[layer];
    if (q && (q.page !== page || q.deckFileId !== deckFileId)) flushErase(layer);
    const cur = eraseQ[layer] ?? (eraseQ[layer] = { deckFileId, page, items: [], t: setTimeout(() => flushErase(layer), ERASE_FLUSH_MS) });
    cur.items.push({ item, at });
    if (cur.items.length >= ERASE_BATCH_MAX) flushErase(layer);
    return item;
  };
  // 같은 id 를 다시 저장하기 전에, 아직 보내지 않은 그 id 의 지우기를 뺀다 — 모아 둔 ink:erase 가 다시 저장한 획 뒤에 도착해
  // 서버에서만 지우는 일(빠른 실행 취소·다시 실행)을 막는다. 이미 보낸 지우기는 같은 소켓이라 순서대로 처리된다.
  const dropQueuedErase = (layer: InkLayerId, strokeId: string) => {
    const q = eraseQ[layer];
    if (!q) return;
    q.items = q.items.filter((x) => x.item.strokeId !== strokeId);
    if (!q.items.length) { clearTimeout(q.t); delete eraseQ[layer]; }
  };
  // 지금 쪽 그 층 전부 지우기 — 지운 획들
  const clearRaw = (layer: InkLayerId): InkItem[] => {
    const { deckFileId, page } = get().ink;
    const before = get().ink[layer];
    if (!before.length) return [];
    // 아직 보내지 않은 지우기는 먼저 보낸다(전체 지우기 뒤에 도착해 헛돌지 않게)
    flushErase(layer);
    editLayer(deckFileId, page, layer, () => []);
    void send('ink:clear', { page, shared: layer === 'shared' }).then((r) => {
      if (r.ok) return;
      editLayer(deckFileId, page, layer, (l) => before.concat(l.filter((x) => !before.some((b) => b.strokeId === x.strokeId))));
      get().showToast(failText(r, 'erase'));
    });
    return before;
  };
  // 지운 획들을 같은 id 로 되살린다 — 하나면 바로, 많으면 하나씩 간격을 두고(거절된 획만 화면에서 빼고 토스트 한 번)
  const readd = (items: InkItem[], layer: InkLayerId, aspect: number) => {
    if (!items.length) return;
    if (items.length === 1) { commitRaw(items[0].stroke, layer, aspect, items[0].strokeId); return; }
    const shared = layer === 'shared';
    const { deckFileId, page } = get().ink;
    editLayer(deckFileId, page, layer, (l) => items.reduce(upsert, l));
    for (const it of items) dropQueuedErase(layer, it.strokeId);
    const gap = items.length > READD_BURST ? READD_GAP_MS : 0;
    void (async () => {
      let failed: ChatAck | null = null;
      for (let i = 0; i < items.length; i++) {
        if (i && gap) await sleep(gap);
        const it = items[i];
        // 기다리는 사이 다시 지웠으면(지우개·실행 취소) 보내지 않는다 — 보내면 서버에만 되살아난다
        const v = get().ink;
        if (v.deckFileId === deckFileId && v.page === page && !v[layer].some((x) => x.strokeId === it.strokeId)) continue;
        dropQueuedErase(layer, it.strokeId);
        const r = await send('ink:stroke', { page, shared, strokeId: it.strokeId, stroke: wireStroke(it.stroke), aspect });
        if (r.ok) continue;
        editLayer(deckFileId, page, layer, (l) => l.filter((x) => x.strokeId !== it.strokeId));
        failed = failed ?? r;
      }
      if (failed) get().showToast(failText(failed, 'save'));
    })();
  };
  const setHist = (key: string, h: InkHistory) => set({ inkHistory: Object.assign({}, get().inkHistory, { [key]: h }) });
  // 새로 한 일 — 그 쪽·층의 실행 취소 끝에 붙이고 다시 실행은 비운다
  const record = (layer: InkLayerId, op: InkOp) => {
    const key = inkHistKey(get().ink, layer);
    const h = get().inkHistory[key] ?? NO_HIST;
    setHist(key, { undo: h.undo.concat([op]).slice(-HIST_MAX), redo: [] });
  };

  return {
    joinInk: async () => {
      if (!sock.client || !courseId) return;
      const r = await send('ink:join', { page: get().page - 1 });
      if (!r.ok) return;
      ink.joined = true;
      const v = r.ink as InkView | null;
      const cur = get();
      const patch: Partial<CourseState> = { inkCanWrite: !!r.canWriteShared };
      const same = !!v && v.page === cur.page - 1;
      if (v && same) patch.ink = { deckFileId: v.deckFileId, page: v.page, shared: v.shared, mine: v.mine };
      set(patch);
      // 응답을 기다리는 사이 쪽이 바뀌었으면(그때는 joined 전이라 받지 않았다) 지금 쪽을 받는다
      if (!same) void get().loadInk();
      const sp = r.slide as Omit<SlidePageEvent, 'courseId'> | null;
      if (sp) get().applySlidePage(Object.assign({ courseId }, sp));
    },

    loadInk: async () => {
      if (!courseId) return;
      const page = get().page - 1;
      const r = await api<InkView>('GET', courseUrl + '/ink?page=' + page);
      // 실패(교안 기능 꺼짐·연결 끊김)는 조용히 빈 판서로 둔다 — 쪽을 넘길 때마다 토스트가 뜨지 않게
      if (!r.ok || !r.data || get().page - 1 !== page) return;
      const d = r.data;
      set({ ink: { deckFileId: d.deckFileId, page: d.page, shared: d.shared, mine: d.mine } });
    },

    inkCommit: (stroke, layer, aspect) => {
      const item = commitRaw(stroke, layer, aspect);
      record(layer, { op: 'add', item });
      return item.strokeId;
    },

    inkErase: (strokeId, layer) => {
      const item = eraseRaw(strokeId, layer);
      if (item) record(layer, { op: 'erase', items: [item] });
    },

    // 텍스트 옮기기 = 옛 획 지우기 + 옮긴 획을 새 id 로 확정(캔버스가 새 id 로 선택을 이어 간다). 실행 취소 한 번에 되돌린다.
    inkMove: (strokeId, dx, dy, layer, aspect) => {
      const item = get().ink[layer].find((x) => x.strokeId === strokeId);
      if (!item) return undefined;
      return get().inkReplace(strokeId, translateStroke(item.stroke, dx, dy), layer, aspect);
    },

    // 텍스트 고치기·옮기기 = 옛 획을 지우고 새 획(새 id)을 저장 — 실행 취소 한 단계(replace)
    inkReplace: (strokeId, stroke, layer, aspect) => {
      const removed = eraseRaw(strokeId, layer);
      if (!removed) return undefined;
      const added = commitRaw(stroke, layer, aspect);
      record(layer, { op: 'replace', removed: [removed], added });
      return added.strokeId;
    },

    inkClear: (layer) => {
      const items = clearRaw(layer);
      if (items.length) record(layer, { op: 'clear', items });
    },

    inkUndo: (layer, aspect) => {
      const key = inkHistKey(get().ink, layer);
      const h = get().inkHistory[key];
      const op = h?.undo[h.undo.length - 1];
      if (!h || !op) return false;
      if (op.op === 'add') eraseRaw(op.item.strokeId, layer);
      else if (op.op === 'replace') { eraseRaw(op.added.strokeId, layer); readd(op.removed, layer, aspect); }
      else readd(op.items, layer, aspect);
      setHist(key, { undo: h.undo.slice(0, -1), redo: h.redo.concat([op]) });
      return true;
    },

    inkRedo: (layer, aspect) => {
      const key = inkHistKey(get().ink, layer);
      const h = get().inkHistory[key];
      let op = h?.redo[h.redo.length - 1];
      if (!h || !op) return false;
      if (op.op === 'add') readd([op.item], layer, aspect);
      else if (op.op === 'replace') { for (const r of op.removed) eraseRaw(r.strokeId, layer); readd([op.added], layer, aspect); }
      else if (op.op === 'erase') { for (const it of op.items) eraseRaw(it.strokeId, layer); }
      else op = { op: 'clear', items: clearRaw(layer) }; // 그 사이 생긴 획까지 지금 쪽 전부
      setHist(key, { undo: h.undo.concat([op]), redo: h.redo.slice(0, -1) });
      return true;
    },

    inkLive: (b: LiveBatchIn) => {
      if (!sock.client || !get().inkCanWrite) return;
      const m = ink.sender.batch(get().ink.page, b);
      if (m) sock.client.live(Object.assign({ courseId }, m));
    },

    inkLiveCancel: () => {
      const sid = ink.sender.cancel();
      if (sid && sock.client) sock.client.live({ courseId, page: get().ink.page, sid, cancel: true });
    },

    liveInk: () => ink.live,

    applyInkStroke: (e: InkStrokeEvent) => {
      if (e.courseId !== courseId) return;
      if (e.shared) ink.live.end(e.strokeId);
      editLayer(e.deckFileId, e.page, e.shared ? 'shared' : 'mine', (l) => upsert(l, { strokeId: e.strokeId, stroke: e.stroke }));
    },
    applyInkErase: (e: InkEraseEvent) => {
      if (e.courseId !== courseId || !Array.isArray(e.strokeIds)) return;
      const gone = new Set(e.strokeIds);
      editLayer(e.deckFileId, e.page, e.shared ? 'shared' : 'mine', (l) => l.filter((x) => !gone.has(x.strokeId)));
    },
    applyInkClear: (e: InkClearEvent) => {
      if (e.courseId !== courseId) return;
      editLayer(e.deckFileId, e.page, e.shared ? 'shared' : 'mine', () => []);
    },
    applyInkLive: (e: LiveEvent) => {
      const v = get().ink;
      if (e.courseId !== courseId || e.page !== v.page || e.deckFileId !== v.deckFileId) return;
      ink.live.apply(e);
    },

    applySlidePage: (e: SlidePageEvent) => {
      if (e.courseId !== courseId) return;
      const st = get();
      const deck = deckOf(st);
      if (deck && e.deckFileId !== deck) return;
      ink.instructorSharing = e.sharing === true;
      const p = e.page + 1;
      const patch: Partial<CourseState> = { instructorPage: p };
      // 학습자: 강사가 공유 중이고 내 따라가기(sharing)가 켜져 있을 때만 그 쪽으로(쪽 수를 알면 그 안으로). 내 sharing 은 덮지 않는다.
      if (!isStaff && e.sharing && st.sharing) {
        patch.page = st.csSlide?.pages ? Math.min(Math.max(1, p), st.csSlide.pages) : Math.max(1, p);
      }
      set(patch);
    },
  };
}

/**
 * 쪽·교안·공유가 바뀔 때(스토어 구독 — createCourseStore): 진행 중 획·판서를 비우고 새 쪽 판서를 받는다.
 * 공유 판서 작성자는 쪽·공유 바뀜을 slide:page 로 알린다(학습자는 알리지 않는다).
 */
export function onInkStateChange(ctx: StoreCtx, s: CourseStore, prev: CourseStore): void {
  const deck = deckOf(s);
  if (s.page !== prev.page || deck !== deckOf(prev)) {
    ctx.ink.live.clear();
    if (deck !== deckOf(prev)) {
      // 교안이 바뀌면 옛 교안의 강사 쪽·실행 취소 기록은 쓸모없다(기록은 이 교안 것만 — 쪽·층마다 최대 HIST_MAX 단계)
      ctx.ink.instructorSharing = false;
      ctx.set({ ink: emptyView(deck, s.page - 1), inkHistory: {} });
    } else {
      ctx.set({ ink: emptyView(deck, s.page - 1) });
    }
    if (ctx.ink.joined) void s.loadInk();
  }
  const announce = s.page !== prev.page || s.sharing !== prev.sharing || deck !== deckOf(prev);
  if (announce && deck && s.inkCanWrite && ctx.props.viewerRole === 'staff' && ctx.sock.client && ctx.opts.courseId) {
    void ctx.sock.client.send('slide:page', { courseId: ctx.opts.courseId, page: s.page - 1, sharing: s.sharing });
  }
}
