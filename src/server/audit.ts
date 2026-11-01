// 감사 기록(누가·언제·무엇을) — 쓰기 전용 저장소. 고치거나 지우는 API 는 없고, 보관 기간(axlab.yaml audit.retention_days)이 지난 것만 pruneAudit 가 지운다.
// - recordAudit: 던지지 않는다(기록 실패가 본 기능을 막지 않게 — 실패는 로그로). summary·meta 는 redact 를 지난다.
// - listAudit: course 범위 = 그 과정의 강사만, server 범위 = 서버 관리자(users.isOwner)만. 아니면 403.
//   server 범위는 과정에 속하지 않는 일(courseId 없음 — 로그인·첫 설정·강사 가입 등)이다.
import { and, desc, eq, gte, isNull, lt, lte, or, type SQL } from 'drizzle-orm';
import { AUDIT_RETENTION_DEFAULT_DAYS, getSiteConfig } from './config';
import { CourseError, requireCourseRole } from './courses';
import { getDb } from './db';
import { auditEvents, courseMembers, users, type AuditActorKind } from './db/schema';
import { log, redact, redactId } from './log';
import { clientIp } from './peer';
import { kstStamp } from '@/lib/time';
import { AUDIT_KIND_LABEL, auditActionLabel, type AuditAction } from '@/lib/audit';
import type { Viewer } from './viewer';

// 동작 이름 목록은 화면과 함께 src/lib/audit.ts 에 있다(spec F7 목록 전부 + PIN 입장). roster.assistant_perms·chat.delete 는 예약 이름(기능이 아직 없음).
export type { AuditAction } from '@/lib/audit';

export interface AuditInput {
  actor: Viewer | 'system';
  ip?: string;
  courseId?: string;
  action: AuditAction;
  targetType: string;
  targetId?: string;
  summary: string;
  meta?: Record<string, unknown>;
}

/** 누가·어디서 — 상태를 바꾸는 도메인 함수가 마지막 인자로 받는다(라우트가 auditBy 로 만든다). 없으면 기록하지 않는다(서버 안 호출). */
export interface AuditBy {
  actor: Viewer;
  ip?: string;
}

export function auditBy(actor: Viewer, headers: Headers): AuditBy {
  return { actor, ip: clientIp(headers) };
}

/** by 가 있을 때만 기록한다 — 도메인 함수 안에서 같은 모양으로 부르려고 */
export function auditIf(by: AuditBy | undefined, e: Omit<AuditInput, 'actor' | 'ip'>): void {
  if (by) recordAudit({ ...e, actor: by.actor, ip: by.ip });
}

export interface AuditItem {
  id: string;
  at: number;
  actorUserId: string | null;
  actorLabel: string;
  actorKind: AuditActorKind;
  ip: string | null;
  courseId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  meta: Record<string, unknown> | null;
}

export const AUDIT_META_MAX_BYTES = 4096;
export const AUDIT_PAGE_SIZE = 50;
const SUMMARY_MAX = 500;
const LABEL_MAX = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

function actorKindOf(actor: Viewer, courseId?: string): AuditActorKind {
  if (actor.kind === 'anonymous') return 'anonymous';
  const db = getDb();
  if (courseId) {
    const m = db
      .select({ role: courseMembers.role })
      .from(courseMembers)
      .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, actor.userId)))
      .get();
    if (m) return m.role;
  }
  const u = db.select({ kind: users.accountKind }).from(users).where(eq(users.id, actor.userId)).get();
  // 로그인 실패처럼 아직 계정이 확인되지 않은 사람은 익명
  return u ? u.kind : 'anonymous';
}

// 식별자 칸은 짧은 값 모양(설정 코드) 가림을 하지 않는다(UUID 조각이 걸려 기록이 망가지지 않게) — redactId 는 분명한 토큰 모양만 가린다.
// 키 이름 규칙은 그대로(이 이름들은 비밀 키 이름이 아니다).
const ID_FIELDS = new Set(['targetId', 'courseId', 'userId', 'actorId']);

function packMeta(meta: Record<string, unknown> | undefined): string | null {
  if (!meta) return null;
  const ids: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (ID_FIELDS.has(k) && typeof v === 'string') ids[k] = redactId(v);
    else rest[k] = v;
  }
  const json = JSON.stringify({ ...(redact(rest) as Record<string, unknown>), ...ids });
  if (json === undefined) return null;
  const bytes = Buffer.byteLength(json);
  return bytes > AUDIT_META_MAX_BYTES ? JSON.stringify({ truncated: true, bytes }) : json;
}

export function recordAudit(e: AuditInput): void {
  try {
    const sys = e.actor === 'system';
    const actor = e.actor === 'system' ? null : e.actor;
    const label = (sys ? '시스템' : (redact(actor!.name) as string)).slice(0, LABEL_MAX);
    getDb()
      .insert(auditEvents)
      .values({
        at: Date.now(),
        actorUserId: actor?.userId || null,
        actorLabel: label,
        actorKind: actor ? actorKindOf(actor, e.courseId) : 'system',
        ip: e.ip ? e.ip.slice(0, 64) : null,
        courseId: e.courseId ?? null,
        action: e.action.slice(0, 64),
        targetType: e.targetType.slice(0, 64),
        targetId: e.targetId ? redactId(e.targetId).slice(0, 128) : null,
        summary: (redact(e.summary) as string).slice(0, SUMMARY_MAX),
        meta: packMeta(e.meta),
      })
      .run();
  } catch (err) {
    log.error('audit write failed', { action: e.action, err });
  }
}

export function isServerOwner(userId: string): boolean {
  const u = getDb().select({ owner: users.isOwner }).from(users).where(eq(users.id, userId)).get();
  return !!u?.owner;
}

export interface AuditQuery {
  courseId?: string;
  scope: 'course' | 'server';
  from?: number;
  to?: number;
  action?: string;
  actorId?: string;
  cursor?: string;
}

function parseCursor(c: string | undefined): { at: number; id: string } | null {
  if (!c) return null;
  const i = c.indexOf(':');
  const at = Number(c.slice(0, i));
  if (i < 1 || !Number.isFinite(at) || i === c.length - 1) throw new CourseError(400, 'Invalid cursor');
  return { at, id: c.slice(i + 1) };
}

// 권한 확인 + 필터 조건(커서 제외). course = 그 과정 강사, server = 서버 관리자. 아니면 403.
function accessConds(viewer: Viewer, q: Omit<AuditQuery, 'cursor'>): SQL[] {
  const conds: SQL[] = [];
  if (q.scope === 'server') {
    if (viewer.kind !== 'account' || !isServerOwner(viewer.userId)) throw new CourseError(403, 'Forbidden');
    conds.push(isNull(auditEvents.courseId));
  } else {
    if (!q.courseId) throw new CourseError(400, 'courseId required');
    requireCourseRole(q.courseId, viewer.userId, ['instructor']);
    conds.push(eq(auditEvents.courseId, q.courseId));
  }
  if (q.from !== undefined) conds.push(gte(auditEvents.at, q.from));
  if (q.to !== undefined) conds.push(lte(auditEvents.at, q.to));
  if (q.action) conds.push(eq(auditEvents.action, q.action));
  if (q.actorId) conds.push(eq(auditEvents.actorUserId, q.actorId));
  return conds;
}

const toItem = (r: typeof auditEvents.$inferSelect): AuditItem => ({ ...r, meta: r.meta ? (JSON.parse(r.meta) as Record<string, unknown>) : null });

export function listAudit(viewer: Viewer, q: AuditQuery): { items: AuditItem[]; next: string | null } {
  const conds = accessConds(viewer, q);
  const cur = parseCursor(q.cursor);
  // 최신순(at, id 내림차순) — 커서 이전 것만
  if (cur) conds.push(or(lt(auditEvents.at, cur.at), and(eq(auditEvents.at, cur.at), lt(auditEvents.id, cur.id)))!);

  const rows = getDb()
    .select()
    .from(auditEvents)
    .where(and(...conds))
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .limit(AUDIT_PAGE_SIZE + 1)
    .all();
  const page = rows.slice(0, AUDIT_PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: page.map(toItem),
    next: rows.length > AUDIT_PAGE_SIZE && last ? `${last.at}:${last.id}` : null,
  };
}

// ── 교육생: 내 실습 칸을 연 기록 ───────────────────────────────────────────

export interface LabOpenItem {
  at: number;
  /** 연 사람 이름(그때의 이름) */
  by: string;
  courseId: string | null;
}

export const LAB_OPENS_LIMIT = 50;

/** 내 자리(targetId = 나)에 대한 lab.staff_open 만, 최신순. courseId 를 주면 그 과정만. 연 사람의 IP·meta 는 보내지 않는다. */
export function listMyLabOpens(viewer: Viewer, opts: { courseId?: string } = {}): LabOpenItem[] {
  if (!viewer.userId) return [];
  const conds: SQL[] = [eq(auditEvents.action, 'lab.staff_open'), eq(auditEvents.targetId, viewer.userId)];
  if (opts.courseId) conds.push(eq(auditEvents.courseId, opts.courseId));
  return getDb()
    .select({ at: auditEvents.at, by: auditEvents.actorLabel, courseId: auditEvents.courseId })
    .from(auditEvents)
    .where(and(...conds))
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .limit(LAB_OPENS_LIMIT)
    .all();
}

// ── CSV 내보내기 ───────────────────────────────────────────────────────────

export const AUDIT_CSV_HEADER = ['시각(KST)', '사람', '구분', 'IP', '동작', '대상 종류', '대상', '내용'] as const;
export const AUDIT_CSV_MAX_ROWS = 20_000;

// 스프레드시트 수식 주입 방지: = + - @ (그리고 탭·CR)로 시작하면 앞에 ' 를 붙인다. 따옴표·쉼표·줄바꿈이 있으면 큰따옴표로 감싼다.
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export const AUDIT_CSV_TRUNCATED = `… ${AUDIT_CSV_MAX_ROWS.toLocaleString('en-US')}줄까지만 내보냈어요. 기간을 좁혀 다시 내보내 주세요`;

/** UTF-8 BOM(엑셀이 한글을 바로 읽게) + 머리글 + 행(+ 잘렸으면 마지막에 안내 한 줄). 줄 끝 CRLF. */
export function auditCsv(items: AuditItem[], opts: { truncated?: boolean } = {}): string {
  const lines = [AUDIT_CSV_HEADER.map(csvCell).join(',')];
  for (const r of items) {
    lines.push([kstStamp(r.at), r.actorLabel, AUDIT_KIND_LABEL[r.actorKind] ?? r.actorKind, r.ip ?? '', auditActionLabel(r.action), r.targetType, r.targetId ?? '', r.summary].map(csvCell).join(','));
  }
  if (opts.truncated) lines.push(csvCell(AUDIT_CSV_TRUNCATED));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/** 필터에 맞는 기록(최신순, max 까지 — 권한은 한 번만 본다). 더 있으면 truncated. */
export function collectAudit(viewer: Viewer, q: Omit<AuditQuery, 'cursor'>, max: number = AUDIT_CSV_MAX_ROWS): { items: AuditItem[]; truncated: boolean } {
  const conds = accessConds(viewer, q);
  const rows = getDb()
    .select()
    .from(auditEvents)
    .where(and(...conds))
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .limit(max + 1)
    .all();
  return { items: rows.slice(0, max).map(toItem), truncated: rows.length > max };
}

/** 조회 질의(URL 검색 매개변수) → AuditQuery 의 필터 부분. 형식이 틀린 값은 400. */
export function auditQueryFrom(sp: URLSearchParams): Pick<AuditQuery, 'from' | 'to' | 'action' | 'actorId' | 'cursor'> {
  const num = (k: string) => {
    const v = sp.get(k);
    if (v === null || v === '') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new CourseError(400, 'Invalid ' + k);
    return n;
  };
  const str = (k: string, max: number) => {
    const v = sp.get(k)?.trim();
    if (!v) return undefined;
    if (v.length > max) throw new CourseError(400, 'Invalid ' + k);
    return v;
  };
  return { from: num('from'), to: num('to'), action: str('action', 64), actorId: str('actorId', 128), cursor: str('cursor', 200) };
}

function retentionDays(): number {
  try {
    return getSiteConfig().audit?.retentionDays ?? AUDIT_RETENTION_DEFAULT_DAYS;
  } catch {
    return AUDIT_RETENTION_DEFAULT_DAYS;
  }
}

/** 보관 기간이 지난 기록만 지운다. 지운 개수. */
export function pruneAudit(now: number | Date = Date.now(), days: number = retentionDays()): number {
  if (!Number.isFinite(days) || days < 1) throw new RangeError('retention days must be a finite number >= 1');
  const t = typeof now === 'number' ? now : now.getTime();
  const r = getDb()
    .delete(auditEvents)
    .where(lt(auditEvents.at, t - days * DAY_MS))
    .run();
  return r.changes;
}

/** 시작할 때 한 번, 그 뒤 하루에 한 번. 돌려주는 함수로 멈춘다. */
export function startAuditPruning(): () => void {
  const run = () => {
    try {
      const n = pruneAudit();
      if (n) log.info('audit pruned', { removed: n });
    } catch (err) {
      log.error('audit prune failed', { err });
    }
  };
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
