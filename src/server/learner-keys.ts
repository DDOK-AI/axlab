// OpenRouter 관리 키(과정마다 하나)와 학습자별 키 발급·한도·회수(spec F2).
// 권한: 관리 키 저장·확인·삭제, 발급·회수, "OpenAI 호환 이름" 켜기는 강사만. 목록(상태·사용량)은 강사·보조강사.
// 비밀값: 관리 키·학습자 키는 secrets.ts 로 암호화해 둔다. 응답·로그·감사에는 키를 넣지 않는다(마지막 4자리만 화면에).
// 학습자 키는 발급 때 OpenRouter 가 한 번 돌려준다 — 서버가 암호문으로 보관했다가 학습자 .env(learnerEnv)로만 내보낸다.
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { recordAudit, type AuditBy } from './audit';
import { notifyCourseChanged } from './course-frame';
import { CourseError, requireCourseRole } from './courses';
import { getDb } from './db';
import { courseEnv, courseKeys, courses, courseMembers, learnerKeys, users } from './db/schema';
import { log } from './log';
import { OpenRouterError, createKey, deleteKey, disableKey, getKey, openrouterBase, verifyManagementKey } from './openrouter';
import { open, seal } from './secrets';
import type { Viewer } from './viewer';

export const NO_MANAGEMENT_KEY = '관리 키를 먼저 저장해 주세요';
export const BAD_MANAGEMENT_KEY = 'OpenRouter 가 이 키를 받아 주지 않았어요. 관리 키(Provisioning key)가 맞는지 확인해 주세요';
export const UNREADABLE_MANAGEMENT_KEY = '저장된 관리 키를 읽을 수 없어요. 관리 키를 다시 저장해 주세요';
export const OPENROUTER_UNREACHABLE = 'OpenRouter 에 연결하지 못했어요. 잠시 후 다시 시도해 주세요';
export const OPENROUTER_FAILED = 'OpenRouter 가 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요';
export const ISSUE_BUSY = '이미 키를 발급하고 있어요. 끝난 뒤 다시 시도해 주세요';
export const REVOKE_PENDING_FIRST = '이전 키 회수가 끝나지 않았어요. 먼저 회수해 주세요';

export const LIMIT_MAX_USD = 1000;
const KEY_RE = /^[\x21-\x7e]{8,256}$/;
const USAGE_TTL_MS = 30_000;
const CONCURRENCY = 4;

type Opts = { ip?: string };
export type LearnerKeyState = 'none' | 'active' | 'exhausted' | 'revoked' | 'revoke_pending';

export interface LearnerKeyRow {
  userId: string;
  name: string;
  /** 발급된 적 없으면 '' */
  last4: string;
  limitUsd: number;
  usageUsd: number;
  state: LearnerKeyState;
  /** 명단에서 빠진 사람(회수 대기 또는 아직 살아 있는 키) — 강사가 다시 회수할 수 있게 목록 끝에 남긴다 */
  removed?: boolean;
}

export interface ManagementKeyState {
  hasKey: boolean;
  last4: string;
  savedAt: number | null;
  /** 저장돼 있지만 지금 비밀값으로 풀 수 없음 → 다시 저장 */
  unreadable: boolean;
}

// ── 관리 키 ──────────────────────────────────────────────────────────────────

const mgmtWhere = (courseId: string) => and(eq(courseKeys.courseId, courseId), eq(courseKeys.provider, 'openrouter'));
const mgmtRow = (courseId: string) => getDb().select().from(courseKeys).where(mgmtWhere(courseId)).get();

function requireCourse(courseId: string) {
  const c = getDb().select({ id: courses.id, name: courses.name, openaiCompat: courses.openaiCompat }).from(courses).where(eq(courses.id, courseId)).get();
  if (!c) throw new CourseError(404, 'Course not found');
  return c;
}

/** 저장된 관리 키(평문, 서버 안에서만). 없으면 409, 풀 수 없으면 409 */
function storedManagementKey(courseId: string): string {
  const r = mgmtRow(courseId);
  if (!r) throw new CourseError(409, NO_MANAGEMENT_KEY);
  const key = open(courseId, 'openrouter', 'management', r.keyEnc);
  if (key === null) throw new CourseError(409, UNREADABLE_MANAGEMENT_KEY);
  return key;
}

function checkKeyShape(key: unknown): string {
  if (typeof key !== 'string') throw new CourseError(400, 'Invalid key');
  const k = key.trim();
  if (!KEY_RE.test(k)) throw new CourseError(400, 'Invalid key');
  return k;
}

/** OpenRouter 오류 → 화면에 보일 도메인 오류(키·응답 본문 없음) */
function toCourseError(e: unknown): CourseError {
  if (e instanceof CourseError) return e;
  if (e instanceof OpenRouterError) {
    if (e.kind === 'auth') return new CourseError(409, BAD_MANAGEMENT_KEY);
    return new CourseError(502, e.kind === 'unreachable' ? OPENROUTER_UNREACHABLE : OPENROUTER_FAILED);
  }
  throw e;
}

export function getManagementKeyState(viewer: Viewer, courseId: string): ManagementKeyState {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const r = mgmtRow(courseId);
  if (!r) return { hasKey: false, last4: '', savedAt: null, unreadable: false };
  return { hasKey: true, last4: r.last4, savedAt: r.savedAt, unreadable: open(courseId, 'openrouter', 'management', r.keyEnc) === null };
}

/** 키가 OpenRouter 에서 통하는지만 본다(저장하지 않음). key 를 주면 그 키, 없으면 저장된 키. */
export async function testManagementKey(viewer: Viewer, courseId: string, key?: unknown): Promise<{ ok: true }> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  requireCourse(courseId);
  const k = key === undefined ? storedManagementKey(courseId) : checkKeyShape(key);
  try {
    await verifyManagementKey(k);
  } catch (e) {
    throw e instanceof OpenRouterError && e.kind === 'auth' ? new CourseError(400, BAD_MANAGEMENT_KEY) : toCourseError(e);
  }
  return { ok: true };
}

/** OpenRouter 에 목록을 물어 확인한 뒤에만 저장한다 */
export async function saveManagementKey(viewer: Viewer, courseId: string, key: unknown, opts: Opts = {}): Promise<ManagementKeyState> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  requireCourse(courseId);
  const k = checkKeyShape(key);
  try {
    await verifyManagementKey(k);
  } catch (e) {
    throw e instanceof OpenRouterError && e.kind === 'auth' ? new CourseError(400, BAD_MANAGEMENT_KEY) : toCourseError(e);
  }
  const row = { courseId, provider: 'openrouter' as const, keyEnc: seal(courseId, 'openrouter', 'management', k), last4: k.slice(-4), savedAt: Date.now() };
  getDb().insert(courseKeys).values(row).onConflictDoUpdate({ target: [courseKeys.courseId, courseKeys.provider], set: row }).run();
  recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'keys.admin_save', targetType: 'course', targetId: courseId, summary: 'OpenRouter 관리 키를 저장했어요' });
  return getManagementKeyState(viewer, courseId);
}

/** 이미 발급한 학습자 키는 그대로 쓸 수 있다(새로 발급·회수만 못 함) */
export function removeManagementKey(viewer: Viewer, courseId: string, opts: Opts = {}): void {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  const r = getDb().delete(courseKeys).where(mgmtWhere(courseId)).run();
  if (r.changes) recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'keys.admin_delete', targetType: 'course', targetId: courseId, summary: 'OpenRouter 관리 키를 삭제했어요' });
}

// ── 학습자 목록 ──────────────────────────────────────────────────────────────

/** 학습자 = 이 과정의 learner 멤버(명단 계정 + 지금 앉아 있는 익명 입장자) */
function learners(courseId: string): { userId: string; name: string }[] {
  return getDb()
    .select({ userId: users.id, name: users.name })
    .from(courseMembers)
    .innerJoin(users, eq(users.id, courseMembers.userId))
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.role, 'learner')))
    .orderBy(users.createdAt)
    .all();
}

const keyRows = (courseId: string) => getDb().select().from(learnerKeys).where(eq(learnerKeys.courseId, courseId)).all();

interface Usage {
  at: number;
  usage: number;
  limit: number | null;
  disabled: boolean;
}
// 사용량 30초 캐시(단일 프로세스). 발급·회수하면 그 사람 칸을 비운다.
const usageCache = new Map<string, Usage>();
const ck = (courseId: string, userId: string) => `${courseId}\0${userId}`;

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

export async function listLearnerKeys(viewer: Viewer, courseId: string, opts: { now?: number } = {}): Promise<LearnerKeyRow[]> {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  requireCourse(courseId);
  const now = opts.now ?? Date.now();
  const byUser = new Map(keyRows(courseId).map((r) => [r.userId, r]));
  const stale = [...byUser.values()].filter((r) => r.state === 'active' && now - (usageCache.get(ck(courseId, r.userId))?.at ?? -Infinity) >= USAGE_TTL_MS);
  if (stale.length) {
    const mk = mgmtRow(courseId) ? open(courseId, 'openrouter', 'management', mgmtRow(courseId)!.keyEnc) : null;
    // 관리 키가 없거나 OpenRouter 가 안 되면 마지막으로 안 값(없으면 0)을 보여 준다 — 목록 자체는 실패시키지 않는다
    if (mk !== null) {
      await pool(stale, CONCURRENCY, async (r) => {
        const k = ck(courseId, r.userId);
        try {
          usageCache.set(k, { at: now, ...(await getKey(mk, r.hash)) });
        } catch {
          // 실패도 30초 캐시(OpenRouter 가 안 될 때 목록마다 다시 묻지 않게) — 이전 값 유지
          usageCache.set(k, { ...(usageCache.get(k) ?? { usage: 0, limit: null, disabled: false }), at: now });
        }
      });
    }
  }
  const roster = learners(courseId);
  const inRoster = new Set(roster.map((l) => l.userId));
  // 명단에서 빠진 사람의 키 중 아직 끝나지 않은 것(회수 대기·살아 있음) — 회수 단추를 누를 수 있게 남긴다
  const orphans = [...byUser.values()].filter((r) => !inRoster.has(r.userId) && (r.state === 'revoke_pending' || r.state === 'active'));
  const orphanRows: LearnerKeyRow[] = orphans.map((r) => {
    const name = getDb().select({ name: users.name }).from(users).where(eq(users.id, r.userId)).get()?.name ?? '';
    return { userId: r.userId, name: name || '이름 없음', last4: r.last4, limitUsd: r.limitUsd, usageUsd: 0, state: r.state, removed: true };
  });
  return roster.map(({ userId, name }) => {
    const r = byUser.get(userId);
    if (!r) return { userId, name, last4: '', limitUsd: 0, usageUsd: 0, state: 'none' as const };
    const u = r.state === 'active' ? usageCache.get(ck(courseId, userId)) : undefined;
    const usageUsd = Math.round((u?.usage ?? 0) * 10000) / 10000;
    let state: LearnerKeyState = r.state;
    if (state === 'active' && u) {
      if (u.disabled) {
        // OpenRouter 쪽에서 꺼진 키 — 우리 상태도 맞춰 두어야 재발급이 건너뛰어지지 않는다
        getDb().update(learnerKeys).set({ state: 'revoked' }).where(and(eq(learnerKeys.courseId, courseId), eq(learnerKeys.userId, userId))).run();
        state = 'revoked';
      }
      else if (usageUsd >= (u.limit ?? r.limitUsd)) state = 'exhausted';
    }
    return { userId, name, last4: r.last4, limitUsd: r.limitUsd, usageUsd, state };
  }).concat(orphanRows);
}

// ── 발급·회수 ────────────────────────────────────────────────────────────────

const h8 = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 8);
/** OpenRouter 쪽 키 이름 — 과정·사람 이름은 밖으로 보내지 않는다(id 해시 앞 8자리만) */
export const learnerKeyName = (courseId: string, userId: string) => `axlab-${h8(courseId)}-${h8(userId)}`;

export interface IssueResult {
  issued: string[];
  /** 이미 쓸 수 있는 키가 있어 건너뜀 */
  skipped: string[];
  failed: { userId: string; error: string }[];
}

const issuing = new Set<string>();

/** userIds: 학습자 id 목록 또는 'all'(아직 키가 없거나 회수된 모두). 이미 쓰는 키가 있는 사람은 건너뛴다 */
export async function issueLearnerKeys(viewer: Viewer, courseId: string, userIds: string[] | 'all', limitUsd: unknown, opts: Opts = {}): Promise<IssueResult> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  requireCourse(courseId);
  if (typeof limitUsd !== 'number' || !Number.isFinite(limitUsd) || limitUsd <= 0 || limitUsd > LIMIT_MAX_USD) throw new CourseError(400, 'Invalid limit');
  const roster = new Map(learners(courseId).map((l) => [l.userId, l.name]));
  let targets: string[];
  if (userIds === 'all') targets = [...roster.keys()];
  else {
    if (!Array.isArray(userIds) || userIds.length > 5000 || userIds.some((u) => typeof u !== 'string')) throw new CourseError(400, 'Invalid users');
    targets = [...new Set(userIds)];
    if (targets.some((u) => !roster.has(u))) throw new CourseError(404, 'User not found');
  }
  const mk = storedManagementKey(courseId);
  if (issuing.has(courseId)) throw new CourseError(409, ISSUE_BUSY);
  issuing.add(courseId);
  const result: IssueResult = { issued: [], skipped: [], failed: [] };
  try {
    const existing = new Map(keyRows(courseId).map((r) => [r.userId, r]));
    const todo: string[] = [];
    for (const u of targets) {
      const st = existing.get(u)?.state;
      // 회수 대기인 옛 키가 있으면 새로 발급하지 않는다 — 덮어쓰면 옛 키를 다시 회수할 길이 없어진다
      if (st === 'revoke_pending') result.failed.push({ userId: u, error: REVOKE_PENDING_FIRST });
      else (st === 'active' ? result.skipped : todo).push(u);
    }
    let authFailed = false;
    await pool(todo, CONCURRENCY, async (userId) => {
      if (authFailed) {
        result.failed.push({ userId, error: BAD_MANAGEMENT_KEY });
        return;
      }
      let made: { hash: string; key: string } | null = null;
      try {
        made = await createKey(mk, learnerKeyName(courseId, userId), limitUsd);
        const row = { courseId, userId, keyEnc: seal(courseId, 'learner', userId, made.key), hash: made.hash, last4: made.key.slice(-4), limitUsd, state: 'active' as const, issuedAt: Date.now() };
        getDb().insert(learnerKeys).values(row).onConflictDoUpdate({ target: [learnerKeys.courseId, learnerKeys.userId], set: row }).run();
        usageCache.delete(ck(courseId, userId));
        result.issued.push(userId);
      } catch (e) {
        // 키는 만들어졌는데 저장에 실패하면 고아 키가 남지 않게 지운다
        if (made) await deleteKey(mk, made.hash).catch(() => undefined);
        if (e instanceof OpenRouterError && e.kind === 'auth') authFailed = true;
        let msg: string;
        try {
          msg = toCourseError(e).message;
        } catch {
          log.error('learner key issue failed', { courseId, userId, err: e });
          msg = OPENROUTER_FAILED;
        }
        result.failed.push({ userId, error: msg });
      }
    });
  } finally {
    issuing.delete(courseId);
  }
  if (result.issued.length) {
    recordAudit({
      actor: viewer, ip: opts.ip, courseId, action: 'keys.learner_issue', targetType: 'course', targetId: courseId,
      summary: `학습자 키를 발급했어요 (${result.issued.length}명, 1인 한도 $${limitUsd})`,
      meta: { userIds: result.issued, limitUsd, failed: result.failed.length },
    });
    notifyCourseChanged(courseId);
  }
  return result;
}

/** OpenRouter 에서 키를 끈다: 먼저 비활성(PATCH), 안 되면 삭제(DELETE — 이미 없으면(404) 끈 것과 같다). 둘 다 안 되면 OpenRouterError */
async function disableAtOpenRouter(mk: string, hash: string): Promise<void> {
  try {
    await disableKey(mk, hash);
  } catch (e) {
    if (e instanceof OpenRouterError && e.kind === 'auth') throw e;
    await deleteKey(mk, hash).catch((err) => {
      if (!(err instanceof OpenRouterError && err.status === 404)) throw err;
    });
  }
}

const setKeyState = (courseId: string, userId: string, state: 'revoked' | 'revoke_pending') =>
  getDb().update(learnerKeys).set({ state }).where(and(eq(learnerKeys.courseId, courseId), eq(learnerKeys.userId, userId))).run();

/** 먼저 비활성(PATCH)으로, 안 되면 삭제(DELETE)로. 둘 다 안 되면 그대로 두고 오류. 회수 대기(명단에서 빠짐) 키의 다시 회수도 이것. */
export async function revokeLearnerKey(viewer: Viewer, courseId: string, userId: string, opts: Opts = {}): Promise<void> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  requireCourse(courseId);
  const r = getDb().select().from(learnerKeys).where(and(eq(learnerKeys.courseId, courseId), eq(learnerKeys.userId, userId))).get();
  if (!r || (r.state !== 'active' && r.state !== 'revoke_pending')) throw new CourseError(404, 'Key not found');
  const mk = storedManagementKey(courseId);
  try {
    await disableAtOpenRouter(mk, r.hash);
  } catch (e) {
    throw toCourseError(e);
  }
  setKeyState(courseId, userId, 'revoked');
  usageCache.delete(ck(courseId, userId));
  recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'keys.learner_revoke', targetType: 'user', targetId: userId, summary: '학습자 키를 회수했어요' });
  notifyCourseChanged(courseId);
}

/**
 * 과정에서 빠진 사람의 키를 회수한다(roster.removeMember 가 부름 — 명단 계정·익명 입장자 모두 그 길 하나). 최선 노력:
 * 먼저 우리 쪽을 '회수 대기'로 바꿔 .env 로 더 나가지 않게 하고(동기), OpenRouter 끄기를 시도해 되면 '회수됨'.
 * 관리 키가 없거나 OpenRouter 가 받지 않으면 '회수 대기'로 남아 키 목록에서 강사가 다시 회수할 수 있다. 감사는 결과마다 한 줄.
 * 돌려주는 Promise 는 시험용(부르는 쪽은 기다리지 않는다) — 거부하지 않는다.
 */
export function revokeOnRemoval(courseId: string, userId: string, by?: AuditBy): Promise<void> {
  const r = getDb().select().from(learnerKeys).where(and(eq(learnerKeys.courseId, courseId), eq(learnerKeys.userId, userId))).get();
  if (!r || r.state !== 'active') return Promise.resolve();
  setKeyState(courseId, userId, 'revoke_pending');
  usageCache.delete(ck(courseId, userId));
  const audit = (ok: boolean) =>
    recordAudit({
      actor: by?.actor ?? 'system', ip: by?.ip, courseId, action: 'keys.learner_revoke', targetType: 'user', targetId: userId,
      summary: ok ? '명단에서 빠져 학습자 키를 회수했어요' : '명단에서 빠진 학습자 키를 회수하지 못했어요 — 키 목록에서 다시 회수해 주세요',
      meta: { reason: 'removed', pending: !ok },
    });
  return (async () => {
    try {
      const mgmt = mgmtRow(courseId);
      const mk = mgmt ? open(courseId, 'openrouter', 'management', mgmt.keyEnc) : null;
      if (mk === null) throw new Error('no management key');
      await disableAtOpenRouter(mk, r.hash);
      const cur = getDb().select({ state: learnerKeys.state, hash: learnerKeys.hash }).from(learnerKeys).where(and(eq(learnerKeys.courseId, courseId), eq(learnerKeys.userId, userId))).get();
      if (cur?.state === 'revoke_pending' && cur.hash === r.hash) setKeyState(courseId, userId, 'revoked');
      audit(true);
    } catch (e) {
      log.warn('learner key revoke on removal failed — left pending', { courseId, userId, err: e instanceof OpenRouterError ? e.kind : e instanceof Error ? e.message : 'error' });
      audit(false);
    }
  })();
}

/** 그 학습자의 .env 에 들어갈 값(서버 안에서만, 권한 확인 없음 — course 프레임 조립용). 쓸 수 있는 키가 없으면 빈 객체 */
export function learnerEnv(courseId: string, userId: string): Record<string, string> {
  const r = getDb().select().from(learnerKeys).where(and(eq(learnerKeys.courseId, courseId), eq(learnerKeys.userId, userId))).get();
  if (!r || r.state !== 'active') return {};
  const key = open(courseId, 'learner', userId, r.keyEnc);
  if (key === null) return {};
  const env: Record<string, string> = { OPENROUTER_API_KEY: key };
  if (getDb().select({ c: courses.openaiCompat }).from(courses).where(eq(courses.id, courseId)).get()?.c) {
    env.OPENAI_API_KEY = key;
    env.OPENAI_BASE_URL = openrouterBase();
  }
  return env;
}

// ── "OpenAI 호환 이름도 넣기" ─────────────────────────────────────────────────

/** 켜면 OPENAI_* 가 예약 이름이 된다 — 이미 저장된 OPENAI_* 환경 변수가 있으면 켜지 않고 이름을 알려 준다 */
export function setOpenaiCompat(viewer: Viewer, courseId: string, on: unknown, opts: Opts = {}): { openaiCompat: boolean } {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (typeof on !== 'boolean') throw new CourseError(400, 'Expected boolean');
  const cur = requireCourse(courseId);
  if (cur.openaiCompat === on) return { openaiCompat: on };
  if (on) {
    const names = getDb().select({ name: courseEnv.name }).from(courseEnv).where(eq(courseEnv.courseId, courseId)).all().map((r) => r.name).filter((n) => n.startsWith('OPENAI_'));
    if (names.length) throw new CourseError(409, `환경 변수 ${names.join(', ')} 이(가) 이미 있어서 켤 수 없어요. 환경 변수에서 지운 뒤 다시 켜 주세요`);
  }
  getDb().update(courses).set({ openaiCompat: on }).where(eq(courses.id, courseId)).run();
  recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'course.settings', targetType: 'course', targetId: courseId, summary: `OpenAI 호환 이름을 ${on ? '켰어요' : '껐어요'}`, meta: { changed: ['openaiCompat'], openaiCompat: on } });
  notifyCourseChanged(courseId);
  return { openaiCompat: on };
}

export function getOpenaiCompat(courseId: string): boolean {
  return requireCourse(courseId).openaiCompat;
}
