import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { INK_MAX_POINTS, QUANT, type Stroke, type InkKind, type InkTool, type Pt } from '@/lib/ink/strokes';
import { isLiveTool, type LiveMsg } from '@/lib/ink/live';
import { auditIf, type AuditBy } from './audit';
import { CourseError } from './courses';
import { getDb } from './db';
import { annotations, courseMembers, courses } from './db/schema';
import { requireFeatureForRole } from './features';
import { createSlidingWindow } from './sliding-window';

// 교안 판서 저장·권한(HTTP 와 소켓이 같은 함수를 쓴다).
// - 공유 판서(ownerId null): 쓰기·지우기는 강사, 또는 교안 관리 권한(files)·공지 권한(notice) 보조강사만. 읽기는 소속 전원(학습자는 slides 기능이 켜져 있어야).
// - 개인 필기(ownerId = 본인): 본인만 쓰고·읽고·지운다. 강사도 남의 개인 필기는 읽지 못한다(조회 함수가 항상 viewer 로 거른다).
// - 획은 교안 파일 id(courses.slideFileId)에 묶는다 — 교안을 바꾸면 이전 판서는 조회되지 않는다.
// - 서버가 획 스키마를 검증한 새 객체만 저장한다(알 수 없는 키는 버린다).

export const INK_MAX_BYTES = 64 * 1024;
export const INK_MAX_TEXT = 500;
export const INK_MAX_PAGE = 9999;
/** 쪽·층(공유/개인)마다 저장할 수 있는 획 수 — 폭주로 DB·화면이 불어나는 것을 막는다. */
export const INK_MAX_STROKES_PER_LAYER = 2000;
/** 좌표 허용 오차(정규화) — 가장자리에서 시작한 획이 양자화로 살짝 넘는 것은 받는다. */
export const INK_EPS = 0.002;
/** 과정 안 총 저장량 상한(직렬화 바이트): 사람마다 개인 필기, 공유 판서 전체. 넘으면 413. */
export const INK_MAX_PERSONAL_BYTES = 20 * 1024 * 1024;
export const INK_MAX_SHARED_BYTES = 50 * 1024 * 1024;
const ASPECT_MIN = 0.2;
const ASPECT_MAX = 5;

export const INK_BAD = 'Invalid stroke';
export const NO_DECK = 'No slides';

const STORED_TOOLS: Record<string, InkKind> = { pen: 'path', hl: 'path', line: 'line', rect: 'rect', text: 'text' };
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const STROKE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const bad = (why: string): never => {
  throw new CourseError(400, `${INK_BAD}: ${why}`);
};
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * 획 한 개 검증. 통과한 값만 새 객체로 돌려준다(throw CourseError 400).
 * 좌표는 x = 쪽 폭, y = 쪽 높이(= 폭 × aspect)로 나눈 0..1(src/lib/ink/strokes.ts·운영 LMS 와 같다) — 쪽 모양(aspect)과 무관하다.
 * aspect(세로/가로)는 저장 요청마다 따로 꼭 받아 범위(0.2..5)만 검증한다(addStroke).
 */
export function validateStroke(raw: unknown): Stroke {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('not an object');
  const r = raw as Record<string, unknown>;
  const tool = r.tool;
  if (typeof tool !== 'string' || !Object.hasOwn(STORED_TOOLS, tool)) return bad('unknown tool');
  const kind = STORED_TOOLS[tool];
  if (r.kind !== kind) return bad('kind does not match tool');
  if (typeof r.color !== 'string' || !COLOR_RE.test(r.color)) return bad('bad color');
  if (!Array.isArray(r.pts)) return bad('pts');
  const n = r.pts.length;
  if (n > INK_MAX_POINTS) return bad('too many points');
  const want = kind === 'path' ? [1, INK_MAX_POINTS] : kind === 'text' ? [1, 1] : [2, 2];
  if (n < want[0] || n > want[1]) return bad('wrong point count');
  const ymax = 1 + INK_EPS;
  const pts: Pt[] = [];
  for (const p of r.pts) {
    if (!Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !isNum(p[1])) return bad('bad point');
    if (p[0] < -INK_EPS || p[0] > 1 + INK_EPS || p[1] < -INK_EPS || p[1] > ymax) return bad('point out of range');
    pts.push([p[0], p[1]]);
  }
  const out: Stroke = { tool: tool as InkTool, kind, color: r.color, pts };
  if (r.size !== undefined) {
    if (!isNum(r.size) || r.size < 0.1 || r.size > 10) return bad('size');
    out.size = r.size;
  }
  if (kind === 'text') {
    if (typeof r.text !== 'string' || r.text.length === 0 || r.text.length > INK_MAX_TEXT) return bad('text');
    out.text = r.text;
    if (r.fontSize !== undefined) {
      if (!isNum(r.fontSize) || r.fontSize < 6 || r.fontSize > 200) return bad('fontSize');
      out.fontSize = r.fontSize;
    }
  } else if (r.text !== undefined || r.fontSize !== undefined) {
    return bad('text on a non-text stroke');
  }
  if (Buffer.byteLength(JSON.stringify(out)) > INK_MAX_BYTES) return bad('too large');
  return out;
}

function validAspect(raw: unknown): number {
  if (!isNum(raw) || raw < ASPECT_MIN || raw > ASPECT_MAX) return bad('aspect');
  return raw;
}
const validPage = (raw: unknown): number => {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > INK_MAX_PAGE) return bad('page');
  return raw;
};
const validStrokeId = (raw: unknown): string => {
  if (typeof raw !== 'string' || !STROKE_ID_RE.test(raw)) return bad('stroke id');
  return raw;
};

// ── 권한 ───────────────────────────────────────────────────────────────────

function member(courseId: string, userId: string) {
  const m = getDb()
    .select({ role: courseMembers.role, perms: courseMembers.perms })
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
  if (!m) throw new CourseError(403, 'Forbidden');
  return m;
}

/** 공유 판서를 쓰고 지울 수 있는 역할: 강사, 또는 files·notice 권한 보조강사. */
export function canWriteSharedInk(m: { role: string; perms: readonly string[] | null }): boolean {
  if (m.role === 'instructor') return true;
  return m.role === 'assistant' && ((m.perms ?? []).includes('files') || (m.perms ?? []).includes('notice'));
}

/** 소속·기능 확인(학습자는 slides 가 꺼지면 403). 소켓이 공유 쓰기 권한을 따로 물을 때도 이걸 쓴다. */
export function inkAccess(courseId: string, userId: string): { canWriteShared: boolean } {
  const m = member(courseId, userId);
  requireFeatureForRole(courseId, m.role, 'slides');
  return { canWriteShared: canWriteSharedInk(m) };
}

/** 지금 교안 파일 id(없으면 null) — 소켓 방송에 붙여 받는 쪽이 다른 교안의 사건을 버리게 한다. */
export function currentDeck(courseId: string): string | null {
  return getDb().select({ id: courses.slideFileId }).from(courses).where(eq(courses.id, courseId)).get()?.id ?? null;
}

function requireDeck(courseId: string): string {
  const d = currentDeck(courseId);
  if (!d) throw new CourseError(404, NO_DECK);
  return d;
}

function layer(shared: boolean, userId: string) {
  return shared ? isNull(annotations.ownerId) : eq(annotations.ownerId, userId);
}

function writeAccess(courseId: string, userId: string, shared: boolean): void {
  const a = inkAccess(courseId, userId);
  if (shared && !a.canWriteShared) throw new CourseError(403, 'Forbidden');
}

// 같은 밀리초에 여러 획이 들어와도 그린 순서를 createdAt 만으로 정하려고 프로세스 안에서 단조 증가시킨다.
let lastAt = 0;
const nextAt = (): number => (lastAt = Math.max(Date.now(), lastAt + 1));

const usedBytes = (tx: Pick<ReturnType<typeof getDb>, 'select'>, where: ReturnType<typeof and>, exceptId?: string): number =>
  tx
    .select({ n: sql<number>`coalesce(sum(length(cast(${annotations.data} as blob))), 0)` })
    .from(annotations)
    .where(exceptId ? and(where, ne(annotations.id, exceptId)) : where)
    .get()?.n ?? 0;

// ── 쓰기 ───────────────────────────────────────────────────────────────────

export interface InkTarget {
  page: number;
  /** true = 강사 공유 판서, false = 내 개인 필기 */
  shared: boolean;
}

/** 획 추가. 같은 층·쪽에 같은 strokeId 가 있으면 바꾼다(텍스트 수정). 저장된(검증된) 획을 돌려준다. */
export function addStroke(
  courseId: string,
  userId: string,
  input: InkTarget & { strokeId: unknown; stroke: unknown; aspect: unknown },
): { deckFileId: string; strokeId: string; stroke: Stroke } {
  writeAccess(courseId, userId, input.shared);
  const page = validPage(input.page);
  const strokeId = validStrokeId(input.strokeId);
  validAspect(input.aspect);
  const stroke = validateStroke(input.stroke);
  const deckFileId = requireDeck(courseId);
  const db = getDb();
  const ownerKey = input.shared ? '' : userId;
  const size = Buffer.byteLength(JSON.stringify(stroke));
  const cap = input.shared ? INK_MAX_SHARED_BYTES : INK_MAX_PERSONAL_BYTES;
  db.transaction((tx) => {
    const where = and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId), eq(annotations.page, page), layer(input.shared, userId));
    const same = tx.select({ id: annotations.id }).from(annotations).where(and(where, eq(annotations.strokeId, strokeId))).get();
    if (!same) {
      const count = tx.select({ n: sql<number>`count(*)` }).from(annotations).where(where).get()?.n ?? 0;
      if (count >= INK_MAX_STROKES_PER_LAYER) throw new CourseError(413, 'Too many strokes on this page');
    }
    // 과정 전체 합계(현재 교안 기준 — 지난 교안 판서는 교체 때 지워진다)
    const total = usedBytes(tx, and(eq(annotations.courseId, courseId), input.shared ? isNull(annotations.ownerId) : eq(annotations.ownerId, userId))!, same?.id);
    if (total + size > cap) throw new CourseError(413, 'Too much ink saved');
    if (same) tx.update(annotations).set({ data: stroke }).where(eq(annotations.id, same.id)).run();
    else tx.insert(annotations).values({ courseId, deckFileId, page, strokeId, ownerId: input.shared ? null : userId, ownerKey, data: stroke, createdAt: nextAt() }).run();
  });
  return { deckFileId, strokeId, stroke };
}

/** 획 하나 지우기(본인 층 또는 공유 층). 지운 게 있으면 true. */
export function eraseStroke(courseId: string, userId: string, input: InkTarget & { strokeId: unknown }): boolean {
  writeAccess(courseId, userId, input.shared);
  const page = validPage(input.page);
  const strokeId = validStrokeId(input.strokeId);
  const deckFileId = currentDeck(courseId);
  if (!deckFileId) return false;
  const r = getDb()
    .delete(annotations)
    .where(and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId), eq(annotations.page, page), eq(annotations.strokeId, strokeId), layer(input.shared, userId)))
    .run();
  return r.changes > 0;
}

/** 한 번에 지울 수 있는 획 수(지우개로 문지르면 화면이 모아 보낸다). */
export const INK_MAX_ERASE_BATCH = 200;

/** 획 여러 개 지우기(지우개 묶음). 실제로 지운 id 만 돌려준다. 200개 넘으면 400. */
export function eraseStrokes(courseId: string, userId: string, input: InkTarget & { strokeIds: unknown }): string[] {
  writeAccess(courseId, userId, input.shared);
  const page = validPage(input.page);
  const raw = input.strokeIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > INK_MAX_ERASE_BATCH) return bad('stroke ids');
  const ids = [...new Set(raw.map(validStrokeId))];
  const deckFileId = currentDeck(courseId);
  if (!deckFileId) return [];
  const where = and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId), eq(annotations.page, page), inArray(annotations.strokeId, ids), layer(input.shared, userId));
  return getDb().transaction((tx) => {
    const found = tx.select({ id: annotations.strokeId }).from(annotations).where(where).all().map((r) => r.id);
    if (found.length) tx.delete(annotations).where(where).run();
    return found;
  });
}

/** 한 쪽의 한 층을 모두 지운다. 공유 판서를 실제로 지웠을 때만 감사 기록 `ink.clear_page`(획마다는 남기지 않는다). 지운 개수를 돌려준다. */
export function clearPage(courseId: string, userId: string, input: InkTarget, by: AuditBy): number {
  writeAccess(courseId, userId, input.shared);
  const page = validPage(input.page);
  const deckFileId = currentDeck(courseId);
  if (!deckFileId) return 0;
  const n = getDb()
    .delete(annotations)
    .where(and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId), eq(annotations.page, page), layer(input.shared, userId)))
    .run().changes;
  if (input.shared && n > 0) {
    auditIf(by, { courseId, action: 'ink.clear_page', targetType: 'slide', targetId: deckFileId, summary: `교안 ${page + 1}쪽 판서를 지웠어요`, meta: { page, strokes: n } });
  }
  return n;
}

// ── 읽기 ───────────────────────────────────────────────────────────────────

export interface InkStroke {
  strokeId: string;
  stroke: Stroke;
}

export interface InkPage {
  deckFileId: string | null;
  page: number;
  shared: InkStroke[];
  mine: InkStroke[];
}

/** 한 쪽의 공유 판서 + 보는 사람 자신의 개인 필기. 다른 사람의 개인 필기는 누구에게도(강사 포함) 돌려주지 않는다. */
export function listPage(courseId: string, userId: string, pageRaw: unknown): InkPage {
  inkAccess(courseId, userId);
  const page = validPage(pageRaw);
  const deckFileId = currentDeck(courseId);
  if (!deckFileId) return { deckFileId: null, page, shared: [], mine: [] };
  const rows = getDb()
    .select({ strokeId: annotations.strokeId, ownerId: annotations.ownerId, data: annotations.data })
    .from(annotations)
    .where(and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId), eq(annotations.page, page), or(isNull(annotations.ownerId), eq(annotations.ownerId, userId))))
    .orderBy(asc(annotations.createdAt))
    .all();
  const out: InkPage = { deckFileId, page, shared: [], mine: [] };
  for (const r of rows) {
    const item = { strokeId: r.strokeId, stroke: r.data as Stroke };
    if (r.ownerId === null) out.shared.push(item);
    else if (r.ownerId === userId) out.mine.push(item);
  }
  return out;
}

export interface ReplayEvent {
  strokeId: string;
  stroke: Stroke;
  /** 이 쪽 첫 획의 저장 시각 기준 지난 ms(실제 간격 그대로 — 긴 빈 구간 압축은 화면이 한다) */
  offsetMs: number;
}
export interface InkReplay {
  deckFileId: string | null;
  page: number;
  events: ReplayEvent[];
}

/**
 * 한 쪽의 공유 판서를 저장 순서(createdAt)대로 — 다시보기용. 학습자·강사 모두 공유 판서만 받는다(개인 필기는 넣지 않는다).
 * 소속·기능(학습자는 slides 켜짐) 확인은 listPage 와 같다.
 */
export function listReplay(courseId: string, userId: string, pageRaw: unknown): InkReplay {
  inkAccess(courseId, userId);
  const page = validPage(pageRaw);
  const deckFileId = currentDeck(courseId);
  if (!deckFileId) return { deckFileId: null, page, events: [] };
  const rows = getDb()
    .select({ strokeId: annotations.strokeId, data: annotations.data, createdAt: annotations.createdAt })
    .from(annotations)
    .where(and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId), eq(annotations.page, page), isNull(annotations.ownerId)))
    // createdAt 이 같으면 strokeId 로 — 순서가 nextAt 단조 증가에만 기대지 않게
    .orderBy(asc(annotations.createdAt), asc(annotations.strokeId))
    // 쪽·층당 획 수 상한이 INK_MAX_STROKES_PER_LAYER 라 응답도 그 안이다(방어용 한도)
    .limit(INK_MAX_STROKES_PER_LAYER)
    .all();
  const t0 = rows.length ? Number(rows[0].createdAt) : 0;
  return { deckFileId, page, events: rows.map((r) => ({ strokeId: r.strokeId, stroke: r.data as Stroke, offsetMs: Number(r.createdAt) - t0 })) };
}

export const INK_LOSS_CONFIRM = 'Annotations would be deleted; confirmInkLoss required';

export interface InkLoss {
  /** 공유 판서 획 수 */
  sharedStrokes: number;
  /** 교육생 개인 필기 획 수(합) */
  personalStrokes: number;
  /** 개인 필기가 있는 사람 수 — 내용은 세지도 읽지도 않고 개수만 */
  personalPeople: number;
}

/** 이 교안 파일의 판서 양(교안을 바꾸거나 지우면 사라질 것). 개인 필기는 합계만 — 내용·누구의 것인지는 내보내지 않는다. */
export function inkLossCounts(courseId: string, deckFileId: string): InkLoss {
  const r = getDb()
    .select({
      shared: sql<number>`coalesce(sum(case when ${annotations.ownerId} is null then 1 else 0 end), 0)`,
      personal: sql<number>`coalesce(sum(case when ${annotations.ownerId} is null then 0 else 1 end), 0)`,
      people: sql<number>`count(distinct ${annotations.ownerId})`,
    })
    .from(annotations)
    .where(and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, deckFileId)))
    .get();
  return { sharedStrokes: Number(r?.shared ?? 0), personalStrokes: Number(r?.personal ?? 0), personalPeople: Number(r?.people ?? 0) };
}

export const hasInkLoss = (l: InkLoss) => l.sharedStrokes + l.personalStrokes > 0;

/** 판서가 있는데 확인(confirmInkLoss)이 없으면 409 + 개수. 판서가 없으면 null, 있고 확인했으면 개수를 돌려준다(감사용). */
export function requireInkLossConfirmed(courseId: string, deckFileId: string, confirmed: boolean): InkLoss | null {
  const l = inkLossCounts(courseId, deckFileId);
  if (!hasInkLoss(l)) return null;
  if (!confirmed) throw new CourseError(409, INK_LOSS_CONFIRM, { inkLoss: l });
  return l;
}

/** 지금 교안의 판서 양(교안이 없으면 null) — 교안 바꾸기·지우기 확인 창용. */
export function currentDeckInkLoss(courseId: string): InkLoss | null {
  const d = currentDeck(courseId);
  return d ? inkLossCounts(courseId, d) : null;
}

/** 사람이 과정에서 빠질 때: 그 사람의 개인 필기를 지운다(공유 판서는 남긴다). */
export function removeUserInk(courseId: string, userId: string): number {
  return getDb().delete(annotations).where(and(eq(annotations.courseId, courseId), eq(annotations.ownerId, userId))).run().changes;
}

// ── 실시간(소켓 — src/server/socket.ts) ─────────────────────────────────────

/** 사람마다(모든 탭 합쳐) 1초 창 한도 — 응답 있는 판서 이벤트(ink:join·stroke·erase·clear·slide:page)와 진행 중 묶음(ink:live)은 따로 센다.
 *  넘친 이벤트는 버린다(막힌 시도는 세지 않는다). 묶음은 40ms 간격(초당 25)이라 30 이면 여유가 있다. */
export const INK_RATE_MAX = 40;
export const INK_LIVE_RATE_MAX = 30;
export const INK_RATE_WINDOW_MS = 1000;

export function createInkLimiter(clock: () => number = Date.now, max = INK_RATE_MAX, windowMs = INK_RATE_WINDOW_MS) {
  const hits = createSlidingWindow(windowMs, clock);
  return {
    take(userId: string): boolean {
      const now = clock();
      if (hits.recent(userId, now).length >= max) return false;
      hits.push(userId, now);
      return true;
    },
    prune(): void {
      hits.prune();
    },
  };
}
export type InkLimiter = ReturnType<typeof createInkLimiter>;

// 진행 중 묶음의 좌표 범위(양자화 정수). 확정 획과 같다: x·y 모두 0..1 (+ 작은 허용 오차).
const LIVE_MIN = -Math.ceil(INK_EPS * QUANT);
const LIVE_MAX = Math.ceil((1 + INK_EPS) * QUANT);
const LIVE_MAX_SEQ = 1e9;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/**
 * 진행 중 묶음 검증(저장하지 않는다). 통과한 값만 새 객체로(알 수 없는 키는 버린다). throw CourseError 400.
 * 직렬화 64KB·획당 점 5,000(start + 묶음 점 수)·좌표 범위·도구 화이트리스트(pen·hl·line·rect)·도형은 2점 전체 교체.
 */
export function validateLive(raw: unknown): LiveMsg {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('not an object');
  if (Buffer.byteLength(JSON.stringify(raw)) > INK_MAX_BYTES) return bad('too large');
  const r = raw as Record<string, unknown>;
  const page = validPage(r.page);
  const sid = validStrokeId(r.sid);
  if (r.cancel === true) return { page, sid, cancel: true };
  if (!isInt(r.seq) || r.seq < 0 || r.seq > LIVE_MAX_SEQ) return bad('seq');
  if (!isInt(r.start) || r.start < 0 || r.start >= INK_MAX_POINTS) return bad('start');
  if (!isLiveTool(r.tool)) return bad('unknown tool');
  if (typeof r.color !== 'string' || !COLOR_RE.test(r.color)) return bad('bad color');
  if (!isNum(r.size) || r.size < 0.1 || r.size > 10) return bad('size');
  const d = r.d;
  if (!Array.isArray(d) || d.length < 2 || d.length % 2) return bad('points');
  const n = d.length / 2;
  if (r.start + n > INK_MAX_POINTS) return bad('too many points');
  if ((r.tool === 'line' || r.tool === 'rect') && (n !== 2 || r.start !== 0)) return bad('wrong point count');
  // 첫 점은 절대 좌표, 나머지는 차 — 풀어 가며 범위를 본다
  let x = 0, y = 0;
  for (let i = 0; i < d.length; i += 2) {
    const dx = d[i], dy = d[i + 1];
    if (!isInt(dx) || !isInt(dy)) return bad('bad point');
    x += dx; y += dy;
    if (x < LIVE_MIN || x > LIVE_MAX || y < LIVE_MIN || y > LIVE_MAX) return bad('point out of range');
  }
  return { page, sid, seq: r.seq, start: r.start, tool: r.tool, color: r.color, size: r.size, d: d.slice() as number[] };
}

/** 진행 중 묶음을 보낼 수 있는지: 공유 판서 작성자만(학습자는 늘 false). */
export function canSendLive(courseId: string, userId: string): boolean {
  return inkAccess(courseId, userId).canWriteShared;
}

// 강사의 지금 쪽(과정마다, 메모리 — 단일 프로세스). 교안이 바뀌면 무시한다(deckFileId 로 구분). 서버를 다시 켜면 비어 있다
// (그 뒤 늦게 온 사람은 강사가 다음에 쪽을 바꿀 때 받는다 — docs/okf/architecture.md).
// Next 번들과 server.ts 가 이 모듈을 따로 읽어도 같은 표를 보도록 globalThis 에 둔다(docs/okf/architecture.md).
export interface SlidePage {
  deckFileId: string;
  /** 0부터 */
  page: number;
  /** 학습자가 따라오게 공유 중 */
  sharing: boolean;
}
const gp = globalThis as unknown as { __axlabSlidePages?: Map<string, SlidePage> };
const slidePages = (gp.__axlabSlidePages ??= new Map<string, SlidePage>());

/** 쪽 알리기(slide:page): 공유 판서 작성자(강사·files/notice 보조강사)만. 기억한 값을 돌려준다. */
export function setSlidePage(courseId: string, userId: string, input: { page: unknown; sharing: unknown }): SlidePage {
  writeAccess(courseId, userId, true);
  const page = validPage(input.page);
  if (typeof input.sharing !== 'boolean') return bad('sharing');
  const v: SlidePage = { deckFileId: requireDeck(courseId), page, sharing: input.sharing };
  slidePages.set(courseId, v);
  return v;
}

/** 기억한 강사 쪽(지금 교안 것만). 없으면 null. */
export function getSlidePage(courseId: string): SlidePage | null {
  const v = slidePages.get(courseId);
  if (!v) return null;
  if (v.deckFileId !== currentDeck(courseId)) {
    slidePages.delete(courseId);
    return null;
  }
  return v;
}

/** 판서 방에 들어가기(ink:join): 소속·기능 확인 + 공유 쓰기 권한 + 강사 쪽 + (page 를 주면) 그 쪽 판서. 다시 연결됐을 때 놓친 획을 맞추는 데도 쓴다. */
export function joinInk(courseId: string, userId: string, page?: unknown): { canWriteShared: boolean; deckFileId: string | null; slide: SlidePage | null; ink: InkPage | null } {
  const { canWriteShared } = inkAccess(courseId, userId);
  return { canWriteShared, deckFileId: currentDeck(courseId), slide: getSlidePage(courseId), ink: page === undefined ? null : listPage(courseId, userId, page) };
}
