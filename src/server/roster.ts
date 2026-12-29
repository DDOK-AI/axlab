import { fmtLastSeen } from '@/lib/time';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { APIError } from 'better-auth/api';
import { EMAIL_RE, MIN_PW } from '@/lib/course/data';
import type { Assist, PermKey, Student } from '@/lib/course/types';
import { PLACEHOLDER_EMAIL_DOMAIN, cleanDisplayName, createLearnerAccount, getAuth, isValidUsername, normalizeUsername } from './auth';
import { auditIf, type AuditBy } from './audit';
import { CourseError, type CourseRole } from './courses';
import { getDb } from './db';
import { closeLabStreamsForMember, endSeatsForUser } from './devices';
import { accounts, courseMembers, sessions, users } from './db/schema';
import { removeUserInk } from './ink';
import { revokeOnRemoval } from './learner-keys';
import { stopPodsForMember } from './runpod/pods';
import { disconnectUser, evictFromCourse } from './realtime';

// 명단: 강사가 등록하는 수강생(강사가 정한 비밀번호)·보조강사, CSV 일괄 등록, 비밀번호 초기화.
// - 로그인 아이디: 이메일이 있으면 이메일, 없으면 이름(username).
// - 이미 있는 아이디: 그 계정을 만든 과정(소유 과정, users.createdByCourseId)의 강사가 자기 다른 과정에 붙일 때만
//   소속을 붙인다(비밀번호는 바꾸지 않는다). 그 밖에는 409 — 다른 강사의 수강생·강사·보조강사 계정을 가져가지 못하게.
// - 비밀번호 초기화는 소유 과정의 강사·교육생 관리 보조강사만.
// - 비밀번호는 응답에서 방금 정한 값만 돌려준다 — 목록에는 없다.
// 권한 확인(requireRosterManager)은 라우트가 한다.

const PERM_KEYS: PermKey[] = ['quiz', 'files', 'students', 'notice'];
export const CSV_MAX_CHARS = 1_000_000;
export const CSV_MAX_ROWS = 2000;
export const CSV_HEADER = ['이름', '이메일'] as const;

type UserRow = typeof users.$inferSelect;

// ── 권한 ───────────────────────────────────────────────────────────────────

function memberOf(courseId: string, userId: string) {
  return getDb()
    .select()
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
}

// 명단을 다룰 수 있는 사람: instructor, perms 에 students 가 있는 assistant. 아니면 403.
export function requireRosterManager(courseId: string, userId: string): CourseRole {
  const m = memberOf(courseId, userId);
  if (m?.role === 'instructor') return 'instructor';
  if (m?.role === 'assistant' && (m.perms ?? []).includes('students')) return 'assistant';
  throw new CourseError(403, 'Forbidden');
}

// ── 입력 검증 ───────────────────────────────────────────────────────────────

function checkPassword(pw: unknown): string {
  if (typeof pw !== 'string' || pw.length < MIN_PW) throw new CourseError(400, `Password must be at least ${MIN_PW} characters`);
  if (pw.length > 128) throw new CourseError(400, 'Password is too long');
  return pw;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

// 이메일: 형식 + 자리표시 주소 금지. 빈 값이면 ''.
function cleanEmail(raw: unknown): string | null {
  const e = str(raw).toLowerCase();
  if (!e) return '';
  return EMAIL_RE.test(e) && e.length <= 254 && !e.endsWith(PLACEHOLDER_EMAIL_DOMAIN) ? e : null;
}

type LoginId = { email: string } | { username: string };

// 행 하나의 로그인 아이디. 실패 사유는 CSV 거부 사유 코드와 같다.
export type RowReason = 'empty' | 'email' | 'name' | 'dup' | 'member' | 'taken' | 'error';

// 이미 있는 아이디를 붙일 수 없을 때(409) — 클라이언트가 이 문구를 그대로 보여 준다
export const ID_TAKEN = '이미 다른 과정에서 쓰는 아이디예요';
// 이메일 없이 '@' 가 든 이름(예: CSV 열이 바뀐 경우) — 이메일은 이메일 칸에
export const NAME_HAS_AT = 'Name used as login id cannot contain @ — put the email in the email field';

function resolveLoginId(name: string, emailRaw: unknown): { id: LoginId; email: string } | { reason: RowReason } {
  const email = cleanEmail(emailRaw);
  if (email === null) return { reason: 'email' };
  if (name && !cleanDisplayName(name)) return { reason: 'name' };
  if (email) return { id: { email }, email };
  if (!name) return { reason: 'empty' };
  const username = normalizeUsername(name);
  // 로그인 화면은 '@' 가 든 아이디를 이메일 로그인으로 보낸다 — '@' 가 든 이름 아이디로는 로그인할 수 없다
  if (!isValidUsername(username) || username.includes('@')) return { reason: 'name' };
  return { id: { username }, email: '' };
}

function findAccount(id: LoginId): UserRow | undefined {
  const where = 'email' in id ? eq(users.email, id.email) : eq(users.username, id.username);
  const u = getDb().select().from(users).where(where).get();
  return u && !u.isAnonymous ? u : undefined;
}

const loginKey = (id: LoginId) => ('email' in id ? 'e:' + id.email : 'u:' + id.username);

// ── 목록 ───────────────────────────────────────────────────────────────────


// 최근 접속: 오늘 HH:MM · 어제 HH:MM · MM.DD HH:MM (KST 기준 — src/lib/time.ts)
export function fmtLast(at: Date, now: Date = new Date()): string {
  return fmtLastSeen(at.getTime(), now.getTime());
}

// 세션이 남아 있으면 '활성'(최근 접속 = 마지막 세션 갱신), 없으면 '로그인 전'.
// 로그아웃·비밀번호 초기화로 세션이 지워지면 다시 '로그인 전'이 된다.
function lastSeen(userIds: string[]): Map<string, Date> {
  const out = new Map<string, Date>();
  if (!userIds.length) return out;
  const rows = getDb()
    .select({ userId: sessions.userId, at: sql<number>`max(${sessions.updatedAt})` })
    .from(sessions)
    .where(inArray(sessions.userId, userIds))
    .groupBy(sessions.userId)
    .all();
  for (const r of rows) out.set(r.userId, new Date(Number(r.at)));
  return out;
}

// 자리표시 이메일(이름 계정·PIN 익명)은 화면에 내보내지 않는다.
function isPlaceholderEmail(email: string): boolean {
  return email.endsWith(PLACEHOLDER_EMAIL_DOMAIN);
}

function toStudent(u: UserRow, seen: Date | undefined, now: Date): Student {
  const anon = !!u.isAnonymous;
  return {
    id: u.id,
    name: u.name,
    email: anon || isPlaceholderEmail(u.email) ? '' : u.email,
    method: anon ? 'pin' : 'account',
    status: seen ? '활성' : '로그인 전',
    last: seen ? fmtLast(seen, now) : '–',
  };
}

function toAssist(u: UserRow, perms: PermKey[] | null): Assist {
  return { id: u.id, name: u.name, email: isPlaceholderEmail(u.email) ? '' : u.email, perms: PERM_KEYS.filter((k) => (perms ?? []).includes(k)) };
}

export function listMembers(courseId: string, now: Date = new Date()): { students: Student[]; assists: Assist[] } {
  const rows = getDb()
    .select({ user: users, role: courseMembers.role, perms: courseMembers.perms })
    .from(courseMembers)
    .innerJoin(users, eq(users.id, courseMembers.userId))
    .where(eq(courseMembers.courseId, courseId))
    .orderBy(users.createdAt)
    .all();
  const seen = lastSeen(rows.filter((r) => r.role === 'learner').map((r) => r.user.id));
  return {
    students: rows.filter((r) => r.role === 'learner').map((r) => toStudent(r.user, seen.get(r.user.id), now)),
    assists: rows.filter((r) => r.role === 'assistant').map((r) => toAssist(r.user, r.perms)),
  };
}

function canManageRoster(courseId: string, userId: string): boolean {
  try {
    requireRosterManager(courseId, userId);
    return true;
  } catch {
    return false;
  }
}

// 과정 화면 첫 값: 명단을 다룰 수 있는 사람에게만 명단을 준다.
export function rosterForViewer(courseId: string, userId: string): { students: Student[]; assists: Assist[] } | null {
  return canManageRoster(courseId, userId) ? listMembers(courseId) : null;
}

function studentById(userId: string): Student {
  const u = getDb().select().from(users).where(eq(users.id, userId)).get();
  if (!u) throw new CourseError(404, 'User not found');
  return toStudent(u, lastSeen([userId]).get(userId), new Date());
}

// ── 소유 ───────────────────────────────────────────────────────────────────

function isStaffAnywhere(userId: string): boolean {
  return !!getDb()
    .select({ role: courseMembers.role })
    .from(courseMembers)
    .where(and(eq(courseMembers.userId, userId), inArray(courseMembers.role, ['instructor', 'assistant'])))
    .get();
}

// 외부 로그인으로만 생긴 계정: 소유 과정 없음 + 비밀번호(credential) 계정 없음 + 공급자가 확인한 이메일(emailVerified).
// 이메일을 확인하지 않는 공급자로 누군가 남의 이메일을 미리 등록해 두는 일을 막으려고 확인된 이메일만 붙인다.
// 비밀번호 칸이 없으니 이 계정의 비밀번호는 만들지도 바꾸지도 않는다.
function isVerifiedExternalAccount(u: UserRow): boolean {
  if (u.isAnonymous || u.createdByCourseId || !u.emailVerified) return false;
  const cred = getDb()
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.userId, u.id), eq(accounts.providerId, 'credential')))
    .get();
  return !cred;
}

// 수강생 계정(강사·보조강사·PIN 계정이 아님)을 다른 과정에 붙일 수 있는 경우:
// (1) 명단에서 만든 계정이고 그 소유 과정의 강사가 actor 일 때, (2) 확인된 이메일의 외부 로그인 전용 계정일 때.
function canAttachAsLearner(u: UserRow, actorId: string): boolean {
  if (u.accountKind !== 'learner' || u.isAnonymous || isStaffAnywhere(u.id)) return false;
  if (isVerifiedExternalAccount(u)) return true;
  return !!u.createdByCourseId && memberOf(u.createdByCourseId, actorId)?.role === 'instructor';
}

// ── 계정 만들기 ─────────────────────────────────────────────────────────────

// Better Auth 오류 → 400/409
async function createAccount(input: { id: LoginId; name: string; password: string; courseId: string }): Promise<string> {
  try {
    const u = await createLearnerAccount({
      ...('email' in input.id ? { email: input.id.email } : { username: input.id.username }),
      name: input.name,
      password: input.password,
      createdByCourseId: input.courseId,
    });
    return u.id;
  } catch (e) {
    if (e instanceof APIError) {
      const exists = /exist|taken|already/i.test(e.message);
      throw new CourseError(exists ? 409 : 400, exists ? 'Account already exists' : 'Could not create account');
    }
    throw e;
  }
}

// ── 수강생 ─────────────────────────────────────────────────────────────────

export interface AddResult {
  student: Student;
  /** 이미 있던 계정이면 true — 비밀번호는 바뀌지 않았고 student.pw 도 없다 */
  existing: boolean;
}

// actorId: 등록하는 사람(강사 또는 교육생 관리 보조강사) — 이미 있는 아이디를 붙일 수 있는지 판단한다.
export async function addLearner(courseId: string, input: { name?: unknown; email?: unknown; password: unknown }, actorId: string, by?: AuditBy): Promise<AddResult> {
  const password = checkPassword(input.password);
  const name = str(input.name);
  const r = resolveLoginId(name, input.email);
  if ('reason' in r) {
    throw new CourseError(400, r.reason === 'email' ? 'Invalid email'
      : r.reason === 'empty' ? 'Name or email is required'
      : name.includes('@') ? NAME_HAS_AT
      : 'Invalid name');
  }

  const found = findAccount(r.id);
  if (found && memberOf(courseId, found.id)) throw new CourseError(409, 'Already a member');
  if (found && !canAttachAsLearner(found, actorId)) throw new CourseError(409, ID_TAKEN);
  const userId = found ? found.id : await createAccount({ id: r.id, name: name || r.email, password, courseId });
  getDb().insert(courseMembers).values({ courseId, userId, role: 'learner' }).run();
  const student = studentById(userId);
  auditIf(by, { courseId, action: 'roster.add', targetType: 'user', targetId: userId, summary: `교육생 ${student.name} 님을 명단에 넣었어요`, meta: { role: 'learner', existing: !!found } });
  return found ? { student, existing: true } : { student: { ...student, pw: password }, existing: false };
}

// ── CSV ────────────────────────────────────────────────────────────────────

export interface CsvRow {
  /** 파일의 행 번호(헤더 = 1) */
  row: number;
  name: string;
  email: string;
}

// RFC 4180 정도: 쉼표 구분, 큰따옴표 필드("" = "), CRLF/LF, UTF-8 BOM. 헤더는 `이름,이메일`.
export function parseRosterCsv(text: unknown): CsvRow[] {
  if (typeof text !== 'string') throw new CourseError(400, 'CSV text is required');
  if (text.length > CSV_MAX_CHARS) throw new CourseError(400, 'CSV is too large');
  const src = text.replace(/^﻿/, '');
  const records: string[][] = [];
  let field = '';
  let rec: string[] = [];
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      rec.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      rec.push(field);
      records.push(rec);
      rec = [];
      field = '';
    } else field += ch;
  }
  if (quoted) throw new CourseError(400, 'Unclosed quote in CSV');
  if (field !== '' || rec.length) {
    rec.push(field);
    records.push(rec);
  }
  const header = (records[0] ?? []).map((h) => h.trim());
  if (header.length < 2 || header[0] !== CSV_HEADER[0] || header[1] !== CSV_HEADER[1]) {
    throw new CourseError(400, 'CSV header must be 이름,이메일');
  }
  const out: CsvRow[] = [];
  records.slice(1).forEach((r, i) => {
    // 완전히 빈 줄은 건너뛴다(행 번호는 유지)
    if (r.length === 1 && r[0].trim() === '') return;
    out.push({ row: i + 2, name: (r[0] ?? '').trim(), email: (r[1] ?? '').trim() });
  });
  if (out.length > CSV_MAX_ROWS) throw new CourseError(400, 'Too many rows');
  return out;
}

export interface ImportRow extends CsvRow {
  ok: boolean;
  reason?: RowReason;
}

// CSV 확인용 사전 조회: 행에 나온 아이디의 계정·이 과정 소속·어디서든 스태프·비밀번호 계정·actor 가 강사인 과정을
// 몇 문장으로 한꺼번에 읽는다(행마다 findAccount·memberOf·canAttachAsLearner 를 부르던 것과 같은 판정).
function importLookup(courseId: string, ids: LoginId[], actorId: string) {
  const db = getDb();
  const emails = [...new Set(ids.flatMap((id) => ('email' in id ? [id.email] : [])))];
  const usernames = [...new Set(ids.flatMap((id) => ('username' in id ? [id.username] : [])))];
  const byKey = new Map<string, UserRow>();
  for (const part of chunks(emails)) for (const u of db.select().from(users).where(inArray(users.email, part)).all()) byKey.set('e:' + u.email, u);
  for (const part of chunks(usernames)) {
    for (const u of db.select().from(users).where(inArray(users.username, part)).all()) if (u.username !== null) byKey.set('u:' + u.username, u);
  }
  const found = [...new Set([...byKey.values()].filter((u) => !u.isAnonymous).map((u) => u.id))];
  const inCourse = new Set<string>();
  const staff = new Set<string>();
  const cred = new Set<string>();
  for (const part of chunks(found)) {
    for (const m of db.select({ userId: courseMembers.userId, courseId: courseMembers.courseId, role: courseMembers.role }).from(courseMembers).where(inArray(courseMembers.userId, part)).all()) {
      if (m.courseId === courseId) inCourse.add(m.userId);
      if (m.role === 'instructor' || m.role === 'assistant') staff.add(m.userId);
    }
    for (const a of db.select({ userId: accounts.userId }).from(accounts).where(and(inArray(accounts.userId, part), eq(accounts.providerId, 'credential'))).all()) cred.add(a.userId);
  }
  const actorTeaches = new Set(
    db
      .select({ courseId: courseMembers.courseId })
      .from(courseMembers)
      .where(and(eq(courseMembers.userId, actorId), eq(courseMembers.role, 'instructor')))
      .all()
      .map((r) => r.courseId),
  );
  return {
    // findAccount 와 같다: 익명 계정은 없는 것으로
    find(id: LoginId): UserRow | undefined {
      const u = byKey.get(loginKey(id));
      return u && !u.isAnonymous ? u : undefined;
    },
    isMember: (u: UserRow) => inCourse.has(u.id),
    // canAttachAsLearner 와 같다
    canAttach(u: UserRow): boolean {
      if (u.accountKind !== 'learner' || u.isAnonymous || staff.has(u.id)) return false;
      if (!u.isAnonymous && !u.createdByCourseId && u.emailVerified && !cred.has(u.id)) return true;
      return !!u.createdByCourseId && actorTeaches.has(u.createdByCourseId);
    },
  };
}

// SQLite 변수 수 상한 아래로 나눠 묻는다
function chunks<T>(xs: T[], n = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// 행마다 등록 가능 여부. 파일 안에서 같은 로그인 아이디가 다시 나오면 뒤 행은 'dup'.
export function checkImportRows(courseId: string, rows: Array<{ row?: number; name: unknown; email: unknown }>, actorId: string): ImportRow[] {
  const resolved = rows.map((raw, i) => {
    const row: CsvRow = { row: raw.row ?? i + 2, name: str(raw.name), email: str(raw.email) };
    return { row, r: resolveLoginId(row.name, row.email) };
  });
  const look = importLookup(
    courseId,
    resolved.flatMap(({ r }) => ('id' in r ? [r.id] : [])),
    actorId,
  );
  const seen = new Set<string>();
  return resolved.map(({ row, r }) => {
    if ('reason' in r) return { ...row, ok: false, reason: r.reason };
    const key = loginKey(r.id);
    if (seen.has(key)) return { ...row, ok: false, reason: 'dup' };
    seen.add(key);
    const found = look.find(r.id);
    if (found && look.isMember(found)) return { ...row, ok: false, reason: 'member' };
    if (found && !look.canAttach(found)) return { ...row, ok: false, reason: 'taken' };
    return { ...row, ok: true };
  });
}

// 같은 비밀번호로 일괄 등록. 등록 가능한 행만 넣고, 나머지는 사유와 함께 돌려준다.
export async function importLearners(
  courseId: string,
  rows: Array<{ row?: number; name: unknown; email: unknown }>,
  password: unknown,
  actorId: string,
  by?: AuditBy,
): Promise<{ rows: ImportRow[]; added: Student[] }> {
  const pw = checkPassword(password);
  const checked = checkImportRows(courseId, rows, actorId);
  const added: Student[] = [];
  for (const r of checked) {
    if (!r.ok) continue;
    try {
      added.push((await addLearner(courseId, { name: r.name, email: r.email, password: pw }, actorId, by)).student);
    } catch (e) {
      if (!(e instanceof CourseError)) throw e;
      r.ok = false;
      r.reason = e.status === 409 ? (e.message === ID_TAKEN ? 'taken' : 'member') : 'error';
    }
  }
  return { rows: checked, added };
}

// ── 비밀번호 초기화 ─────────────────────────────────────────────────────────

// 이 과정 learner 인 수강생 계정만. 강사 계정이거나 어느 과정에서든 강사·보조강사인 계정은 403.
// 그리고 actor 가 그 계정의 소유 과정(createdByCourseId)에서 강사이거나 교육생 관리 보조강사여야 한다 —
// 이 과정 소속이라는 것만으로는 안 된다(다른 강사의 수강생 계정을 가로채지 못하게).
export async function resetLearnerPassword(courseId: string, userId: string, password: unknown, actorId: string, by?: AuditBy): Promise<Student> {
  const pw = checkPassword(password);
  const m = memberOf(courseId, userId);
  if (!m) throw new CourseError(404, 'Not a member');
  if (m.role !== 'learner') throw new CourseError(403, 'Only learners can be reset here');
  const u = getDb().select().from(users).where(eq(users.id, userId)).get();
  if (!u) throw new CourseError(404, 'User not found');
  if (u.isAnonymous) throw new CourseError(400, 'PIN users have no password');
  if (u.accountKind !== 'learner' || isStaffAnywhere(userId)) throw new CourseError(403, 'This account cannot be reset here');
  if (!u.createdByCourseId || !canManageRoster(u.createdByCourseId, actorId)) throw new CourseError(403, 'Only the owning course can reset this account');

  const ctx = await getAuth().$context;
  const hash = await ctx.password.hash(pw);
  if (await ctx.internalAdapter.findCredentialAccount(userId)) await ctx.internalAdapter.updatePassword(userId, hash);
  else await ctx.internalAdapter.createAccount({ userId, providerId: 'credential', accountId: userId, password: hash });
  // 옛 비밀번호로 열린 세션도 끊는다(열려 있는 소켓 포함)
  await ctx.internalAdapter.deleteUserSessions(userId);
  disconnectUser(userId);
  // 옛 비밀번호로 앉아 있던 자리 착석도 끝낸다(로그아웃과 같게)
  endSeatsForUser(userId);
  auditIf(by, { courseId, action: 'auth.password_reset', targetType: 'user', targetId: userId, summary: `${u.name} 님의 비밀번호를 초기화했어요` });
  return { ...studentById(userId), pw };
}

// ── 내보내기 ───────────────────────────────────────────────────────────────

// 강사는 내보낼 수 없다. 보조강사는 instructor 만 내보낸다. 기록(제출 등)은 남는다.
export function removeMember(courseId: string, userId: string, actorRole: CourseRole, by?: AuditBy): void {
  const m = memberOf(courseId, userId);
  if (!m) throw new CourseError(404, 'Not a member');
  if (m.role === 'instructor') throw new CourseError(403, 'Instructors cannot be removed');
  if (m.role === 'assistant' && actorRole !== 'instructor') throw new CourseError(403, 'Only instructors can remove assistants');
  getDb()
    .delete(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .run();
  // 그 사람의 교안 개인 필기도 지운다(공유 판서는 남김)
  removeUserInk(courseId, userId);
  // 학습자 OpenRouter 키 자동 회수(최선 노력 — 실패하면 키 목록에 '회수 대기'로 남는다). 바로 .env 로 더 나가지 않게 상태부터 바꾼다
  void revokeOnRemoval(courseId, userId, by);
  // RunPod 파드도 끈다(파드에는 인증이 없어 주소만 알면 계속 쓸 수 있다 — 기다리지 않음, 실패하면 정리기가 다시)
  void stopPodsForMember(courseId, userId, by?.actor ?? 'system');
  // 열려 있는 소켓도 과정·채널 방에서 뺀다(더는 메시지를 받지 않게)
  evictFromCourse(courseId, userId);
  // 그 과정으로 앉아 있던 자리 착석도 끝낸다(실습 접근 즉시 차단·client 에 알림)
  endSeatsForUser(userId, { courseId });
  // 강사·보조강사였다면 그 과정 교육생 자리에 열어 둔 실습 WS 도 닫는다(HTTP 는 요청마다 권한을 다시 본다)
  closeLabStreamsForMember(courseId, userId);
  if (by) {
    const name = getDb().select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? '';
    const who = m.role === 'assistant' ? '보조강사' : '교육생';
    auditIf(by, { courseId, action: 'roster.remove', targetType: 'user', targetId: userId, summary: `${who} ${name} 님을 명단에서 뺐어요`, meta: { role: m.role } });
  }
}

// ── 보조강사 ───────────────────────────────────────────────────────────────

// 로그인 아이디 = 이메일. 새 계정이면 강사가 정한 비밀번호(초대 메일 없음 — OSS 에는 메일 서버가 없다),
// 이미 있는 계정이면 비밀번호는 그대로 두고 소속만 붙인다. 부르는 쪽이 instructor 인지 확인한다.
// actorId: 추가하는 강사. 이미 있는 수강생 계정(learner)은 그 소유 과정의 강사가 actor 일 때만 붙인다 —
// 아니면 다른 강사의 수강생을 동의 없이 보조강사로 만들어(어디서든 staff) 그 강사의 초기화·붙이기를 막을 수 있다.
// 강사 계정(instructor)은 그 사람 자신의 계정이므로 붙일 수 있다(비밀번호는 바꾸지 않는다).
export async function addAssistant(
  courseId: string,
  input: { name?: unknown; email?: unknown; perms?: unknown; password?: unknown },
  actorId: string,
  by?: AuditBy,
): Promise<{ assist: Assist; existing: boolean }> {
  const name = cleanDisplayName(input.name);
  if (!name) throw new CourseError(400, 'Invalid name');
  const email = cleanEmail(input.email);
  if (!email) throw new CourseError(400, 'Invalid email');
  if (!Array.isArray(input.perms) || input.perms.some((p) => !PERM_KEYS.includes(p as PermKey))) throw new CourseError(400, 'Invalid perms');
  const perms = PERM_KEYS.filter((k) => (input.perms as unknown[]).includes(k));

  const found = findAccount({ email });
  if (found && memberOf(courseId, found.id)) throw new CourseError(409, 'Already a member');
  if (
    found &&
    found.accountKind !== 'instructor' &&
    !isVerifiedExternalAccount(found) &&
    !(found.createdByCourseId && memberOf(found.createdByCourseId, actorId)?.role === 'instructor')
  ) {
    throw new CourseError(409, ID_TAKEN);
  }
  // 이미 있는 계정(그 사람 자신의 계정)은 소속·권한만 붙이고 비밀번호는 절대 바꾸지 않는다 — 비밀번호 칸은 새 계정에만
  const userId = found ? found.id : await createAccount({ id: { email }, name, password: checkPassword(input.password), courseId });
  getDb().insert(courseMembers).values({ courseId, userId, role: 'assistant', perms }).run();
  const u = getDb().select().from(users).where(eq(users.id, userId)).get()!;
  auditIf(by, { courseId, action: 'roster.add', targetType: 'user', targetId: userId, summary: `보조강사 ${u.name} 님을 넣었어요`, meta: { role: 'assistant', perms, existing: !!found } });
  return { assist: toAssist(u, perms), existing: !!found };
}
