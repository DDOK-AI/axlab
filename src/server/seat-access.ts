import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { recordAudit, type AuditBy } from './audit';
import { getCourseForViewer, isStaffRole } from './courses';
import { getDb } from './db';
import { deviceSeats, devices, users } from './db/schema';
import { getTunnelHub } from './tunnel/hub';
import type { Seat } from './tunnel/protocol';

// 착석 조회·실습 열기 권한 — 자리(devices.ts)의 착석을 읽기만 한다. 실습 프록시·티켓·명단이 쓰고, 공개 이름은 devices.ts 도 다시 내보낸다.

const LAB_ID_RE = /^[a-z0-9-]{8,64}$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export type LabAccess = 'owner' | 'staff';

// labId 는 실습 경로·쿠키 경로·(LAN)포트 표에 그대로 들어간다 — 이 형식만 받는다
export function isValidLabId(v: unknown): v is string {
  return typeof v === 'string' && LAB_ID_RE.test(v);
}

// client 작업 폴더 이름(~/axlab/<courseSlug>/<userSlug>/) — 이름(한글 가능)이 아니라 id 에서 만든다.
// 대소문자를 가리지 않는 파일 시스템(Windows·macOS)에서도 겹치지 않게 소문자 hex 만.
export const userSlugOf = (userId: string) => 'u-' + sha256('user:' + userId).slice(0, 16);
export const courseSlugOf = (courseId: string) => 'c-' + sha256('course:' + courseId).slice(0, 16);

export function seatFrame(userId: string, courseId: string): Seat {
  return { userId, courseId, userSlug: userSlugOf(userId), courseSlug: courseSlugOf(courseId) };
}

/** 자리의 지금 착석(허브가 client 연결 직후 보낸다). 없거나 폐기된 자리면 null. */
export function currentSeat(deviceId: string): Seat | null {
  const s = getDb()
    .select({ userId: deviceSeats.userId, courseId: deviceSeats.courseId })
    .from(deviceSeats)
    .innerJoin(devices, eq(devices.id, deviceSeats.deviceId))
    .where(and(eq(deviceSeats.deviceId, deviceId), isNull(deviceSeats.endedAt), isNull(devices.revokedAt)))
    .get();
  return s ? seatFrame(s.userId, s.courseId) : null;
}

// ── 실습 열기 권한 ─────────────────────────────────────────────────────────

/**
 * 실습(labId)을 열 수 있는가: 'owner' = 그 자리에 지금 앉은 사람, 'staff' = 그 착석 과정의 instructor·assistant(보기·편집).
 * 착석이 없거나, 자리가 폐기됐거나, 그 밖의 사람이면 null. 실습 프록시가 매 요청 다시 부른다(Task 4).
 */
export function canOpenLab(viewerUserId: string, labId: string): LabAccess | null {
  if (!isValidLabId(labId) || !viewerUserId) return null;
  const s = getDb()
    .select({ userId: deviceSeats.userId, courseId: deviceSeats.courseId })
    .from(deviceSeats)
    .innerJoin(devices, eq(devices.id, deviceSeats.deviceId))
    .where(and(eq(deviceSeats.deviceId, labId), isNull(deviceSeats.endedAt), isNull(devices.revokedAt)))
    .get();
  if (!s) return null;
  if (s.userId === viewerUserId) return 'owner';
  const v = getCourseForViewer(s.courseId, viewerUserId);
  return v && isStaffRole(v.role) ? 'staff' : null;
}

/**
 * 강사의 자리 폐기 권한: viewer 가 그 과정의 instructor·assistant 인가(canOpenLab 'staff'·자리 대시보드 canViewSeats 와 같은 규칙).
 * 자리(labId)가 지금 그 과정으로 앉은 자리인지는 seatCourse 로 따로 본다(없으면 404 — 다른 과정 자리를 고를 수 없게).
 */
export function isCourseStaff(courseId: unknown, viewerUserId: string): boolean {
  if (typeof courseId !== 'string' || !courseId || !viewerUserId) return false;
  const v = getCourseForViewer(courseId, viewerUserId);
  return !!v && isStaffRole(v.role);
}

/** 자리의 열린 착석 과정(폐기되지 않은 자리만). 없으면 null. */
export function seatCourse(labId: string): string | null {
  if (!isValidLabId(labId)) return null;
  const s = getDb()
    .select({ courseId: deviceSeats.courseId })
    .from(deviceSeats)
    .innerJoin(devices, eq(devices.id, deviceSeats.deviceId))
    .where(and(eq(deviceSeats.deviceId, labId), isNull(deviceSeats.endedAt), isNull(devices.revokedAt)))
    .get();
  return s?.courseId ?? null;
}

/** 과정에서 빠진 사람(강사·보조강사 포함): 그 과정 착석 자리에 그 사람이 열어 둔 브라우저 WS 를 닫는다. */
export function closeLabStreamsForMember(courseId: string, userId: string): void {
  const hub = getTunnelHub();
  if (!hub) return;
  const seated = getDb()
    .select({ deviceId: deviceSeats.deviceId })
    .from(deviceSeats)
    .where(and(eq(deviceSeats.courseId, courseId), isNull(deviceSeats.endedAt)))
    .all();
  for (const { deviceId } of seated) hub.closeBrowserStreams(deviceId, userId);
}

/**
 * 강사가 실습을 볼 때 교육생에게 알릴 내용: 지금 앉은 사람(알림 받을 사람)과 보는 사람 이름.
 * 착석이 없으면 null. 실습 프록시가 보는 사람마다 30초에 한 번만 부른다.
 */
export function labObservation(labId: string, viewerUserId: string): { ownerUserId: string; viewerName: string } | null {
  const seat = currentSeat(labId);
  if (!seat) return null;
  const v = getDb().select({ name: users.name }).from(users).where(eq(users.id, viewerUserId)).get();
  return { ownerUserId: seat.userId, viewerName: v?.name ?? '' };
}

// ── 강사·보조강사가 교육생 실습 칸을 연 기록(감사 lab.staff_open) ──────────────

/** 같은 사람이 같은 자리(같은 착석)를 이 시간 안에 다시 열면 기록을 더하지 않는다 */
export const STAFF_OPEN_DEDUPE_MS = 10 * 60 * 1000;
const gs = globalThis as unknown as { __axlabStaffOpens?: Map<string, number> };
const staffOpens = (gs.__axlabStaffOpens ??= new Map<string, number>());

/**
 * staff 가 자리(labId)의 실습 칸을 여는 순간(실습 티켓을 받을 때 — 실습 열기의 유일한 입구)에 부른다.
 * 대상 = 지금 앉은 교육생(targetId = 그 사람 id — "내 실습 칸을 연 기록"이 이것으로 찾는다). 자기 자리·착석 없음은 기록하지 않는다.
 * 같은 (연 사람, 자리, 앉은 사람)은 STAFF_OPEN_DEDUPE_MS 에 한 번(메모리 — 단일 프로세스). 기록했으면 true.
 */
export function recordStaffLabOpen(by: AuditBy, labId: string, now: number = Date.now()): boolean {
  const seat = currentSeat(labId);
  if (!seat || seat.userId === by.actor.userId) return false;
  const key = by.actor.userId + '|' + labId + '|' + seat.userId;
  const last = staffOpens.get(key);
  if (last !== undefined && now - last < STAFF_OPEN_DEDUPE_MS) return false;
  if (staffOpens.size > 1000) for (const [k, t] of staffOpens) if (now - t >= STAFF_OPEN_DEDUPE_MS) staffOpens.delete(k);
  staffOpens.set(key, now);
  const owner = getDb().select({ name: users.name }).from(users).where(eq(users.id, seat.userId)).get();
  recordAudit({
    actor: by.actor,
    ip: by.ip,
    courseId: seat.courseId,
    action: 'lab.staff_open',
    targetType: 'user',
    targetId: seat.userId,
    summary: `${owner?.name ?? ''} 님의 실습 칸을 열었어요`,
    meta: { labId },
  });
  return true;
}

/** 테스트용: 묶음 기억을 비운다 */
export function resetStaffLabOpens(): void {
  staffOpens.clear();
}
