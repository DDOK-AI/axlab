import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { buildNewCourse, type CourseListItem } from '@/lib/courses/data';
import type { FeatureId, Features, Ide } from '@/lib/course/types';
import type { LabBackend } from '@/lib/runpod';
import { cleanDisplayName } from './auth';
import { auditIf, type AuditBy } from './audit';
import { notifyCourseChanged } from './course-frame';
import { josa } from '@/lib/josa';
import { getDb } from './db';
import { channels, courseMembers, courses, users, type MemberRole } from './db/schema';
import { createSlidingWindow } from './sliding-window';

// 과정·소속·PIN 입장. 권한은 여기서 정한다(클라이언트가 보낸 역할은 쓰지 않는다).

export type CourseRole = MemberRole;

// 클라이언트로 보내도 되는 과정 모양 — 입장 비밀번호(해시 포함)는 없다.
export interface Course {
  id: string;
  name: string;
  /** 'YYYY-MM-DD' */
  startDate: string;
  endDate: string;
  /** learner 에게는 null 로 보낸다(courseForRole) */
  pin: string | null;
  pinEnabled: boolean;
  accountEnabled: boolean;
  hasEntryPassword: boolean;
  features: Features;
  ide: Ide;
  /** 실습 방식 — 'client'(교육생 PC) | 'runpod'. 바꾸기는 runpod/settings.ts setLabBackend */
  labBackend: LabBackend;
}

export type { CourseListItem };

export class CourseError extends Error {
  constructor(public status: 400 | 403 | 404 | 409 | 413 | 429 | 502, message: string, public extra?: Record<string, unknown>) {
    super(message);
    this.name = 'CourseError';
  }
}

const FEATURE_IDS: FeatureId[] = ['slides', 'practice', 'quiz', 'files', 'chat'];
const ALL_ON: Features = { slides: true, practice: true, quiz: true, files: true, chat: true };

// 저장된 기능 JSON → 아는 기능만(없으면 켜짐). 옛 과정의 `tutor` 같은 지금 없는 키는 버린다(읽기·응답·다시 저장 모두).
export function normalizeFeatures(raw: unknown): Features {
  const out: Features = { ...ALL_ON };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    for (const id of FEATURE_IDS) if (typeof r[id] === 'boolean') out[id] = r[id] as boolean;
  }
  return out;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PIN_RE = /^\d{6}$/;
const ENTRY_PW_RE = /^\d{4}$/;
const NAME_MAX = 40;
const IDE_LABEL: Record<Ide, string> = { jupyter: 'Jupyter', vscode: 'VS Code' };

type Row = typeof courses.$inferSelect;

function toCourse(r: Row): Course {
  return {
    id: r.id,
    name: r.name,
    startDate: r.startDate,
    endDate: r.endDate,
    pin: r.pin,
    pinEnabled: r.pinEnabled,
    accountEnabled: r.accountEnabled,
    hasEntryPassword: !!r.entryPasswordHash,
    features: normalizeFeatures(r.features),
    ide: r.ide === 'vscode' ? 'vscode' : 'jupyter',
    labBackend: r.labBackend === 'runpod' ? 'runpod' : 'client',
  };
}

// learner 는 PIN 을 볼 필요가 없다.
export function courseForRole(c: Course, role: CourseRole): Course {
  return role === 'learner' ? { ...c, pin: null } : c;
}

export const isStaffRole = (r: CourseRole) => r === 'instructor' || r === 'assistant';

// ── 입력 검증 ───────────────────────────────────────────────────────────────

function cleanName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(s)) throw new CourseError(400, 'Invalid course name');
  return s;
}

function cleanDate(raw: unknown): string {
  if (typeof raw !== 'string' || !DATE_RE.test(raw) || Number.isNaN(Date.parse(raw + 'T00:00:00Z'))) throw new CourseError(400, 'Invalid date');
  return raw;
}

function checkRange(start: string, end: string) {
  if (end < start) throw new CourseError(400, 'End date is before start date');
}

// 'Jupyter' | 'VS Code'(과정 만들기 폼) 또는 'jupyter' | 'vscode'
function cleanIde(raw: unknown): Ide {
  if (raw === 'jupyter' || raw === 'Jupyter') return 'jupyter';
  if (raw === 'vscode' || raw === 'VS Code') return 'vscode';
  throw new CourseError(400, 'Invalid ide');
}

// ── 입장 비밀번호 해시 (scrypt, 값마다 salt) ───────────────────────────────
// 비동기 scrypt(libuv 스레드 풀) — 이벤트 루프를 막지 않는다. 저장 형식은 그대로: scrypt$<salt hex>$<hash hex>.

const scryptAsync = (pw: string, salt: Buffer, keylen: number) =>
  new Promise<Buffer>((resolve, reject) => scrypt(pw, salt, keylen, (err, key) => (err ? reject(err) : resolve(key))));

export async function hashEntryPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

// 없는 PIN·꺼진 PIN 에도 scrypt 한 번을 돌려 응답 시간으로 PIN 존재 여부를 알 수 없게 한다(2026-11-08 보안 점검 — 없는 PIN 은 즉시 403 이었다)
let dummyEntryHash: Promise<string> | undefined;
const dummyHash = () => (dummyEntryHash ??= hashEntryPassword('axlab-dummy-' + randomBytes(8).toString('hex')));

export async function verifyEntryPassword(pw: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [kind, saltHex, hashHex] = stored.split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const got = await scryptAsync(pw, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(got, expected);
}

// ── 목록·조회 ──────────────────────────────────────────────────────────────

function roleOf(courseId: string, userId: string): CourseRole | null {
  const m = getDb()
    .select({ role: courseMembers.role })
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
  return m?.role ?? null;
}

export function listCourses(userId: string, now: Date = new Date()): CourseListItem[] {
  return listItems(userId, now);
}

// 목록 항목 하나(과정 만들기 응답) — 목록과 같은 모양·같은 계산, 그 과정만 읽는다. 소속이 아니면 undefined.
export function courseListItem(userId: string, courseId: string, now: Date = new Date()): CourseListItem | undefined {
  return listItems(userId, now, courseId)[0];
}

function listItems(userId: string, now: Date, onlyCourseId?: string): CourseListItem[] {
  const db = getDb();
  const rows = db
    .select({ course: courses, role: courseMembers.role })
    .from(courseMembers)
    .innerJoin(courses, eq(courses.id, courseMembers.courseId))
    .where(onlyCourseId === undefined ? eq(courseMembers.userId, userId) : and(eq(courseMembers.userId, userId), eq(courseMembers.courseId, onlyCourseId)))
    .orderBy(desc(courses.createdAt))
    .all();
  if (!rows.length) return [];
  const ids = rows.map((r) => r.course.id);
  // 담당 강사 이름(과정마다 첫 instructor)·학습자 수
  const teachers = new Map<string, string>();
  for (const t of db
    .select({ courseId: courseMembers.courseId, name: users.name })
    .from(courseMembers)
    .innerJoin(users, eq(users.id, courseMembers.userId))
    .where(and(inArray(courseMembers.courseId, ids), eq(courseMembers.role, 'instructor')))
    .all()) {
    if (!teachers.has(t.courseId)) teachers.set(t.courseId, t.name);
  }
  const counts = new Map<string, number>();
  for (const c of db
    .select({ courseId: courseMembers.courseId, n: sql<number>`count(*)` })
    .from(courseMembers)
    .where(and(inArray(courseMembers.courseId, ids), eq(courseMembers.role, 'learner')))
    .groupBy(courseMembers.courseId)
    .all()) {
    counts.set(c.courseId, Number(c.n));
  }
  return rows.map(({ course: r, role }) => ({
    ...buildNewCourse({ title: r.name, start: r.startDate, end: r.endDate, ide: IDE_LABEL[toCourse(r).ide] }, r.id, teachers.get(r.id) ?? '', now),
    role,
    learners: counts.get(r.id) ?? 0,
  }));
}

export function getCourseForViewer(courseId: string, userId: string): { course: Course; role: CourseRole } | null {
  const role = roleOf(courseId, userId);
  if (!role) return null;
  const r = getDb().select().from(courses).where(eq(courses.id, courseId)).get();
  return r ? { course: toCourse(r), role } : null;
}

// 소속·역할 확인. 소속이 아니거나 허용 역할이 아니면 403.
export function requireCourseRole(courseId: string, userId: string, allowed: CourseRole[]): CourseRole {
  const role = roleOf(courseId, userId);
  if (!role || !allowed.includes(role)) throw new CourseError(403, 'Forbidden');
  return role;
}

// ── 만들기 ─────────────────────────────────────────────────────────────────

export function canCreateCourse(userId: string): boolean {
  const u = getDb()
    .select({ kind: users.accountKind, anon: users.isAnonymous })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  return !!u && !u.anon && u.kind === 'instructor';
}

export function createCourse(userId: string, input: { name: unknown; startDate: unknown; endDate: unknown; ide?: unknown; pin?: unknown }, by?: AuditBy): Course {
  // 과정은 강사 계정만 만든다(수강생 계정·PIN 익명은 안 됨)
  if (!canCreateCourse(userId)) throw new CourseError(403, 'Only instructors can create courses');
  const name = cleanName(input.name);
  const startDate = cleanDate(input.startDate);
  const endDate = cleanDate(input.endDate);
  checkRange(startDate, endDate);
  const ide = input.ide === undefined ? 'jupyter' : cleanIde(input.ide);
  // PIN: 보내지 않았거나 빈 칸이면 무작위로, 보냈으면 그 6자리로(이미 쓰는 번호면 409)
  const wanted = input.pin === undefined || input.pin === null || input.pin === '' ? null : input.pin;
  if (wanted !== null && (typeof wanted !== 'string' || !PIN_RE.test(wanted))) throw new CourseError(400, 'PIN must be 6 digits');
  const db = getDb();
  const row = db.transaction((tx) => {
    // 이 트랜잭션은 동기라 검사와 저장 사이에 다른 과정이 끼어들 수 없다(그래도 unique 인덱스가 마지막 방어선)
    if (wanted !== null && pinTaken(wanted, '')) throw new CourseError(409, 'PIN is already in use');
    const pin = wanted ?? freshPin('');
    // 원본 입장 설정의 기본값: 계정 로그인·PIN 입장 둘 다 켜짐(입장 비밀번호는 강사가 과정 설정에서 정한다)
    const r = tx
      .insert(courses)
      .values({ name, startDate, endDate, pin, pinEnabled: true, accountEnabled: true, features: ALL_ON, ide })
      .returning()
      .get();
    tx.insert(courseMembers).values({ courseId: r.id, userId, role: 'instructor' }).run();
    tx.insert(channels)
      .values([
        { courseId: r.id, name: '공지사항', posting: 'staff' },
        { courseId: r.id, name: '질문-답변', posting: 'all' },
        { courseId: r.id, name: '자유', posting: 'all' },
      ])
      .run();
    return r;
  });
  auditIf(by, { courseId: row.id, action: 'course.create', targetType: 'course', targetId: row.id, summary: `과정 "${name}"${josa(name, '을/를')} 만들었어요` });
  return toCourse(row);
}

// ── 고치기 ─────────────────────────────────────────────────────────────────

export const ENTRY_PASSWORD_REQUIRED = 'Entry password required';

export interface CoursePatch {
  basic?: { name?: unknown; startDate?: unknown; endDate?: unknown };
  entry?: { pin?: unknown; password?: unknown; pinEnabled?: unknown; accountEnabled?: unknown; regenPin?: unknown };
  features?: unknown;
  ide?: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new CourseError(400, 'Expected boolean');
  return v;
};

function isUniqueViolation(e: unknown): boolean {
  for (let x: unknown = e; x; x = (x as { cause?: unknown }).cause) {
    const code = (x as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT_UNIQUE')) return true;
  }
  return false;
}

function pinTaken(pin: string, exceptCourseId: string): boolean {
  const r = getDb().select({ id: courses.id }).from(courses).where(eq(courses.pin, pin)).get();
  return !!r && r.id !== exceptCourseId;
}

function freshPin(courseId: string): string {
  for (let i = 0; i < 50; i++) {
    const p = String(randomInt(100000, 1000000));
    if (!pinTaken(p, courseId)) return p;
  }
  throw new CourseError(409, 'Could not find a free PIN');
}

// 권한 확인은 부르는 쪽(requireCourseRole)에서 한다.
// 입장 비밀번호 해시(비동기)는 먼저 만들어 두고, 읽기·검사·저장은 예전처럼 한 번에(중간에 await 없이) 한다 —
// 해시는 형식이 맞는 비밀번호일 때만 만들고 던지지 않으므로 오류의 순서·문구는 그대로다.
// by(누가·어디서)가 있으면 감사 기록: PIN 바뀜 → course.pin_reissue, 입장 비밀번호 바뀜 → course.entry_password,
// 그 밖에 실제로 값이 바뀐 칸 → course.settings(바뀐 칸 이름만 — 값은 남기지 않는다), 실습 IDE 바뀜 → course.practice_saved(meta { ide }).
export async function updateCourse(courseId: string, patch: CoursePatch, by?: AuditBy): Promise<Course> {
  const pw = isObj(patch) && isObj(patch.entry) ? patch.entry.password : undefined;
  const pwHash = typeof pw === 'string' && ENTRY_PW_RE.test(pw) ? await hashEntryPassword(pw) : null;
  return applyCoursePatch(courseId, patch, pwHash, by);
}

// 저장 전(cur)과 바꿀 값(set)을 비교해 실제로 바뀐 칸 이름. 기능은 하나씩('features.chat').
function changedFields(cur: Row, set: Partial<typeof courses.$inferInsert>): string[] {
  const out: string[] = [];
  // ide 는 실습 설정 — course.practice_saved 로 따로 남긴다(auditCoursePatch)
  const label: Partial<Record<keyof Row, string>> = { name: 'basic.name', startDate: 'basic.startDate', endDate: 'basic.endDate', pinEnabled: 'entry.pinEnabled', accountEnabled: 'entry.accountEnabled' };
  for (const [k, name] of Object.entries(label) as [keyof Row, string][]) {
    if (k in set && set[k as keyof typeof set] !== cur[k]) out.push(name);
  }
  if (set.features) {
    const before: Features = normalizeFeatures(cur.features);
    for (const id of FEATURE_IDS) if (set.features[id] !== before[id]) out.push('features.' + id);
  }
  return out;
}

function auditCoursePatch(by: AuditBy | undefined, cur: Row, set: Partial<typeof courses.$inferInsert>): void {
  if (!by) return;
  const base = { courseId: cur.id, targetType: 'course', targetId: cur.id } as const;
  if (set.pin !== undefined && set.pin !== cur.pin) auditIf(by, { ...base, action: 'course.pin_reissue', summary: 'PIN 을 새로 정했어요' });
  if (set.entryPasswordHash !== undefined) auditIf(by, { ...base, action: 'course.entry_password', summary: '입장 비밀번호를 바꿨어요' });
  const changed = changedFields(cur, set);
  if (changed.length) auditIf(by, { ...base, action: 'course.settings', summary: `과정 설정을 바꿨어요 (${changed.length}개 항목)`, meta: { changed } });
  if (set.ide && set.ide !== cur.ide) auditIf(by, { ...base, action: 'course.practice_saved', summary: `실습 IDE를 ${IDE_LABEL[set.ide]}(으)로 바꿨어요`, meta: { ide: set.ide } });
}

function applyCoursePatch(courseId: string, patch: CoursePatch, pwHash: string | null, by?: AuditBy): Course {
  const db = getDb();
  const cur = db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!cur) throw new CourseError(404, 'Course not found');
  if (!isObj(patch)) throw new CourseError(400, 'Invalid body');
  const set: Partial<typeof courses.$inferInsert> = {};

  if (patch.basic !== undefined) {
    if (!isObj(patch.basic)) throw new CourseError(400, 'Invalid basic');
    const b = patch.basic;
    if (b.name !== undefined) set.name = cleanName(b.name);
    if (b.startDate !== undefined) set.startDate = cleanDate(b.startDate);
    if (b.endDate !== undefined) set.endDate = cleanDate(b.endDate);
    checkRange(set.startDate ?? cur.startDate, set.endDate ?? cur.endDate);
  }

  if (patch.entry !== undefined) {
    if (!isObj(patch.entry)) throw new CourseError(400, 'Invalid entry');
    const e = patch.entry;
    if (e.regenPin === true) set.pin = freshPin(courseId);
    else if (e.pin !== undefined) {
      if (typeof e.pin !== 'string' || !PIN_RE.test(e.pin)) throw new CourseError(400, 'PIN must be 6 digits');
      if (pinTaken(e.pin, courseId)) throw new CourseError(409, 'PIN is already in use');
      set.pin = e.pin;
    }
    if (e.password !== undefined) {
      if (typeof e.password !== 'string' || !ENTRY_PW_RE.test(e.password)) throw new CourseError(400, 'Entry password must be 4 digits');
      set.entryPasswordHash = pwHash!;
    }
    // PIN 만 있고 입장 비밀번호가 없으면 아무도 들어올 수 없다 — PIN 을 정하려면 비밀번호가 먼저(또는 같이) 있어야 한다
    if (set.pin !== undefined && !set.entryPasswordHash && !cur.entryPasswordHash) {
      throw new CourseError(400, ENTRY_PASSWORD_REQUIRED);
    }
    if (e.pinEnabled !== undefined) set.pinEnabled = bool(e.pinEnabled);
    if (e.accountEnabled !== undefined) set.accountEnabled = bool(e.accountEnabled);
    if (!(set.pinEnabled ?? cur.pinEnabled) && !(set.accountEnabled ?? cur.accountEnabled)) {
      throw new CourseError(400, 'At least one entry method must stay on');
    }
  }

  if (patch.features !== undefined) {
    if (!isObj(patch.features)) throw new CourseError(400, 'Invalid features');
    const next: Features = normalizeFeatures(cur.features);
    for (const [k, v] of Object.entries(patch.features)) {
      if (!FEATURE_IDS.includes(k as FeatureId)) throw new CourseError(400, 'Unknown feature');
      next[k as FeatureId] = bool(v);
    }
    if (!FEATURE_IDS.some((k) => next[k])) throw new CourseError(400, 'At least one feature must stay on');
    set.features = next;
  }

  if (patch.ide !== undefined) set.ide = cleanIde(patch.ide);

  if (!Object.keys(set).length) return toCourse(cur);
  try {
    const r = db.update(courses).set(set).where(eq(courses.id, courseId)).returning().get();
    auditCoursePatch(by, cur, set);
    // course 프레임이 달라지는 변경(실습 IDE·실습 기능 켜기/끄기 — 꺼지면 practice·materials 가 null)이면 그 과정에 앉은 자리에 다시 알린다
    // (실습 설정 저장과 같은 길 — practice.ts). 다른 기능은 프레임에 들어가지 않는다.
    const practiceWas = cur.features?.practice !== false;
    const practiceToggled = !!set.features && set.features.practice !== practiceWas;
    if ((set.ide !== undefined && set.ide !== cur.ide) || practiceToggled) notifyCourseChanged(courseId);
    return toCourse(r);
  } catch (e) {
    // 검사와 저장 사이에 다른 과정이 같은 PIN 을 가져간 경우
    if (isUniqueViolation(e)) throw new CourseError(409, 'PIN is already in use');
    throw e;
  }
}

// ── PIN 입장 ───────────────────────────────────────────────────────────────

// 입장 시도 제한(메모리 — 단일 프로세스). 실패(없는 PIN·꺼진 PIN·틀린 비밀번호)만 센다. 창은 모두 10분.
// - 같은 PIN·같은 IP: 10회 실패면 막는다. IP 를 모를 때('local')는 이 한도를 쓰지 않는다(교육장 전체가 한 IP 로 묶이지 않게).
// - 한 PIN(IP 무관): 50회 실패면 그 PIN 의 입장을 10분 잠근다.
// - 한 사용자(PIN 무관): 20회 실패면 막는다 — 한 세션이 PIN 공간을 훑지 못하게.
// - 한 IP(PIN 무관, IP 를 알 때만): 30회 실패면 막는다.
export const JOIN_WINDOW_MS = 10 * 60 * 1000;
export const JOIN_MAX_FAILS = 10;
export const JOIN_MAX_FAILS_PER_PIN = 50;
export const JOIN_PIN_LOCK_MS = 10 * 60 * 1000;
// PIN 하나가 계속 막히는 일이 반복되면(PIN 은 투영 화면에 보인다 — 4자리 입장 비밀번호 무차별 대입) 잠금을 단계적으로 늘린다. 24시간 조용하면 처음부터.
export const JOIN_PIN_LOCK_STEPS_MS = [JOIN_PIN_LOCK_MS, 30 * 60 * 1000, 2 * 60 * 60 * 1000];
export const JOIN_PIN_LOCK_RESET_MS = 24 * 60 * 60 * 1000;
export const JOIN_MAX_FAILS_PER_USER = 20;
export const JOIN_MAX_FAILS_PER_IP = 30;

export function createJoinLimiter(clock: () => number = Date.now) {
  let now = clock;
  const pinLockedUntil = new Map<string, number>();
  const pinLocks = new Map<string, { n: number; last: number }>(); // PIN 별 연속 잠금 횟수
  // setClock 으로 바꾼 시계도 쓰도록 now() 를 거쳐 읽는다. 전체 정리 때 지난 PIN 잠금도 지운다.
  const fails = createSlidingWindow(JOIN_WINDOW_MS, () => now(), {
    onPrune: (t) => {
      for (const [pin, until] of pinLockedUntil) if (t >= until) pinLockedUntil.delete(pin);
      for (const [pin, rec] of pinLocks) if (t - rec.last >= JOIN_PIN_LOCK_RESET_MS) pinLocks.delete(pin);
    },
  });
  const known = (ip: string) => ip !== 'local';
  const pinIpKey = (pin: string, ip: string) => 'pinip|' + pin + '|' + ip;
  const pinKey = (pin: string) => 'pin|' + pin;
  const userKey = (userId: string) => 'user|' + userId;
  const ipKey = (ip: string) => 'ip|' + ip;
  return {
    blocked: (pin: string, ip: string, userId: string) => {
      const until = pinLockedUntil.get(pin);
      if (until !== undefined) {
        if (now() < until) return true;
        pinLockedUntil.delete(pin);
      }
      if (fails.recent(userKey(userId)).length >= JOIN_MAX_FAILS_PER_USER) return true;
      if (!known(ip)) return false;
      return fails.recent(pinIpKey(pin, ip)).length >= JOIN_MAX_FAILS || fails.recent(ipKey(ip)).length >= JOIN_MAX_FAILS_PER_IP;
    },
    fail: (pin: string, ip: string, userId: string) => {
      fails.push(userKey(userId));
      if (known(ip)) {
        fails.push(pinIpKey(pin, ip));
        fails.push(ipKey(ip));
      }
      if (fails.push(pinKey(pin)) >= JOIN_MAX_FAILS_PER_PIN) {
        const t = now();
        const rec = pinLocks.get(pin);
        const n = rec && t - rec.last < JOIN_PIN_LOCK_RESET_MS ? rec.n + 1 : 1;
        pinLocks.set(pin, { n, last: t });
        pinLockedUntil.set(pin, t + JOIN_PIN_LOCK_STEPS_MS[Math.min(n, JOIN_PIN_LOCK_STEPS_MS.length) - 1]);
        fails.delete(pinKey(pin));
      }
    },
    reset: () => {
      fails.clear();
      pinLockedUntil.clear();
      pinLocks.clear();
    },
    setClock: (c: () => number) => {
      now = c;
    },
    /** 기록이 남은 키 수·PIN 잠금 수(테스트·관찰용) */
    size: () => ({ keys: fails.size, locks: pinLockedUntil.size }),
  };
}
export type JoinLimiter = ReturnType<typeof createJoinLimiter>;

const g = globalThis as unknown as { __axlabJoinLimiterV3?: JoinLimiter };
export const joinLimiter: JoinLimiter = (g.__axlabJoinLimiterV3 ??= createJoinLimiter());

// 요청 IP — src/server/peer.ts 로 옮겼다(Better Auth 빈도 제한도 같은 값을 쓴다).
export { clientIp } from './peer';

export const JOIN_FAILED = 'Wrong PIN or entry password';

// PIN 입장 실패 감사(auth.pin_failed)는 IP 하나당 1분에 한 줄까지 — 추측 공격이 기록을 채우지 않게(메모리 — 단일 프로세스)
export const PIN_FAIL_AUDIT_MS = 60_000;
const gpf = globalThis as unknown as { __axlabPinFailAudit?: Map<string, number> };
const pinFailAudit = (gpf.__axlabPinFailAudit ??= new Map<string, number>());
function auditPinFailed(by: AuditBy | undefined, ip: string, courseId: string | undefined): void {
  if (!by) return;
  const now = Date.now();
  const last = pinFailAudit.get(ip);
  if (last !== undefined && now - last < PIN_FAIL_AUDIT_MS) return;
  if (pinFailAudit.size > 1000) for (const [k, t] of pinFailAudit) if (now - t >= PIN_FAIL_AUDIT_MS) pinFailAudit.delete(k);
  pinFailAudit.set(ip, now);
  // 입력한 PIN·비밀번호는 남기지 않는다
  auditIf(by, { courseId, action: 'auth.pin_failed', targetType: 'course', targetId: courseId, summary: courseId ? 'PIN 입장에 실패했어요(입장 비밀번호 틀림 또는 PIN 입장 꺼짐)' : '없는 PIN 으로 입장에 실패했어요' });
}
/** 테스트용: PIN 실패 감사 묶음을 비운다 */
export function resetPinFailAudit(): void {
  pinFailAudit.clear();
}

// 비밀번호 확인이 비동기라, 제한 확인 → 확인 → 실패 기록이 다른 요청과 섞이지 않게 한 줄로 세운다(단일 프로세스).
// 예전(동기 scrypt)에는 이벤트 루프가 이 구간을 한 번에 돌렸다 — 같은 순서·같은 한도를 지킨다.
const gj = globalThis as unknown as { __axlabJoinLock?: Promise<unknown> };
function serializedJoin<T>(fn: () => Promise<T>): Promise<T> {
  const prev = gj.__axlabJoinLock ?? Promise.resolve();
  const run = prev.then(fn, fn);
  gj.__axlabJoinLock = run.catch(() => {});
  return run;
}

export async function joinByPin(
  userId: string,
  pin: unknown,
  password: unknown,
  nick: unknown,
  opts: { ip?: string; limiter?: JoinLimiter; by?: AuditBy } = {},
): Promise<{ courseId: string }> {
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw new CourseError(400, 'PIN must be 6 digits');
  const limiter = opts.limiter ?? joinLimiter;
  const ip = opts.ip ?? 'local';
  return serializedJoin(async () => {
    if (limiter.blocked(pin, ip, userId)) throw new CourseError(429, 'Too many attempts');

    const db = getDb();
    const c = db.select().from(courses).where(eq(courses.pin, pin)).get();
    // 없는 PIN·꺼진 PIN·틀린 비밀번호는 같은 403·같은 문구 — 어떤 PIN 이 있는지 알려 주지 않는다
    const pw = typeof password === 'string' ? password : '';
    const ok = c && c.pinEnabled && c.entryPasswordHash ? await verifyEntryPassword(pw, c.entryPasswordHash) : (await verifyEntryPassword(pw, await dummyHash()), false);
    if (!c || !c.pinEnabled || typeof password !== 'string' || !ok) {
      limiter.fail(pin, ip, userId);
      auditPinFailed(opts.by, ip, c?.id);
      throw new CourseError(403, JOIN_FAILED);
    }

    const u = db.select({ anon: users.isAnonymous }).from(users).where(eq(users.id, userId)).get();
    if (!u) throw new CourseError(403, 'Unknown user');
    // 표시 이름은 PIN 익명 사용자만 닉네임으로 정한다(계정 사용자 이름은 그대로)
    const name = u.anon ? cleanDisplayName(nick) : null;
    if (u.anon && nick !== undefined && nick !== '' && !name) throw new CourseError(400, 'Invalid nickname');

    db.transaction((tx) => {
      if (name) tx.update(users).set({ name, updatedAt: new Date() }).where(eq(users.id, userId)).run();
      // 이미 소속이면 역할을 바꾸지 않는다
      tx.insert(courseMembers).values({ courseId: c.id, userId, role: 'learner' }).onConflictDoNothing().run();
    });
    // 이름은 방금 정한 닉네임(없으면 지금 이름)
    if (opts.by) {
      const actor = { ...opts.by.actor, name: name ?? opts.by.actor.name };
      auditIf({ ...opts.by, actor }, { courseId: c.id, action: 'auth.pin_join', targetType: 'course', targetId: c.id, summary: 'PIN 으로 입장했어요' });
    }
    return { courseId: c.id };
  });
}
