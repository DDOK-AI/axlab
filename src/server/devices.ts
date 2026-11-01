import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { auditIf, type AuditBy } from './audit';
import { josa } from '@/lib/josa';
import { CourseError, requireCourseRole } from './courses';
import { getDb } from './db';
import { deviceSeats, devices, users, type DeviceIde } from './db/schema';
import { deviceLimiter, type DeviceLimiter } from './device-limiter';
import { isCourseStaff, seatCourse, seatFrame } from './seat-access';
import { getTunnelHub, type DeviceAuth } from './tunnel/hub';
import { CLOSE, type Seat } from './tunnel/protocol';

// 자리(device) 등록·페어링·착석. 교육생 PC 의 client 는 익명 "자리"로 등록해 device 토큰(터널용)을 받고,
// 사람은 /pair 에서 로그인해 페어링한 동안만 그 자리에 앉는다(착석). 착석 조회·실습 열기 권한(canOpenLab)은 ./seat-access.ts, 제한기는 ./device-limiter.ts.
//
// 보안
// - 등록(POST /api/devices/register)은 인증 없이 열려 있다(client 는 아직 아무 자격도 없다) → IP 당 빈도 제한,
//   (IP 를 모르면 전체 빈도 제한), IP 당 페어링 안 된 자리 수 제한, 한 번도 페어링하지 않은 자리는 1시간 뒤 지운다.
//   페어링 안 된 자리 총수가 한도에 닿으면 거부하지 않고 가장 오래된 것을 지운다(등록을 쏟아부어 교육장 등록을 막지 못하게).
// - 토큰(32B 랜덤)·페어 코드는 SHA-256 해시만 저장한다(엔트로피가 높아 느린 해시가 필요 없다). 해시로 찾은 뒤 상수 시간 비교.
// - 페어 코드: 헷갈리는 글자 없는 8자, 한 번 쓰면 끝, 10분. 틀린 코드는 사용자마다(주) + IP 마다(넉넉히 — NAT 교육장) 센다.
// - 강사·보조강사는 자기 과정에 앉은 자리를 폐기할 수 있다(revokeSeatAsStaff — 자리 대시보드 '자리 폐기'). 교육생은 다시 join·페어링해야 한다.
// - 착석이 바뀌면(페어링·로그아웃·과정 제외·자리 폐기) 허브로 client 에 알린다(seat 프레임) — client 가 IDE 를 바꾼다(Task 6).

export const DEVICE_IDES: readonly DeviceIde[] = ['jupyter', 'code-server', 'vscode'];

export const PAIR_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // I·L·O·0·1 없음
export const PAIR_CODE_LEN = 8;
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
export const UNPAIRED_TTL_MS = 60 * 60 * 1000;
export const MAX_UNPAIRED_DEVICES = 500;
// 회사 교육장은 NAT IP 하나 뒤에 반 전체(30~40명)가 있을 수 있다 — 다시 시도까지 감안해 IP 당 페어링 안 된 자리 60개(등록 빈도는 device-limiter.ts)
export const MAX_UNPAIRED_PER_IP = 60;

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32B base64url
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LEN = 20;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export const PAIR_FAILED = 'Invalid or expired pair code';

export type { DeviceAuth };
export {
  createDeviceLimiter,
  deviceLimiter,
  type DeviceLimiter,
  PAIR_FAIL_WINDOW_MS,
  PAIR_MAX_FAILS_PER_IP,
  PAIR_MAX_FAILS_PER_USER,
  REGISTER_MAX_PER_IP,
  REGISTER_MAX_UNKNOWN_IP,
  REGISTER_WINDOW_MS,
} from './device-limiter';
export { canOpenLab, closeLabStreamsForMember, courseSlugOf, currentSeat, isCourseStaff, isValidLabId, labObservation, seatCourse, userSlugOf, type LabAccess } from './seat-access';

// labId = deviceId(공개 식별자 — 토큰이 아니다)
export const labIdFor = (deviceId: string) => deviceId;

// client 가 브라우저로 여는 페어링 화면 경로(서버 주소 뒤에 붙인다)
export const pairPath = (code: string) => '/pair?code=' + encodeURIComponent(code);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

function randomFrom(alphabet: string, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[randomInt(alphabet.length)];
  return s;
}

// 착석이 바뀌면(끝·다른 사람) 그 자리에 열려 있던 브라우저 WS 를 모두 닫는다 — 이전 사람·이전 과정 강사의 화면이 계속 붙어 있지 않게.
// (HTTP 는 실습 프록시가 요청마다 canOpenLab 을 다시 보므로 바로 막힌다; 새로 열려면 새 티켓)
function notify(deviceId: string, seat: Seat | null): void {
  const hub = getTunnelHub();
  hub?.closeBrowserStreams(deviceId);
  hub?.sendSeat(deviceId, seat);
}

// ── 등록 ─────────────────────────────────────────────────────────────────

function cleanText(raw: unknown, max: number, fallback: string): string {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') throw new CourseError(400, 'Invalid device info');
  const s = raw.trim();
  if (s.length > max || CONTROL.test(s)) throw new CourseError(400, 'Invalid device info');
  return s || fallback;
}

export interface DeviceInfo {
  name?: unknown;
  hostname?: unknown;
  os?: unknown;
  ide?: unknown;
}

// 지운 자리의 터널이 열려 있으면 끊는다(지운 뒤에는 토큰도 무효 — 다시 붙어도 401)
function dropDevices(ids: string[]): number {
  const hub = getTunnelHub();
  for (const id of ids) {
    hub?.closeBrowserStreams(id);
    hub?.disconnect(id, CLOSE.revoked, 'expired');
  }
  return ids.length;
}

// 한 번도 페어링하지 않은 채 1시간 지난 자리를 지운다(등록할 때마다 — 기회적 정리)
export function sweepDevices(now = Date.now()): number {
  const gone = getDb()
    .delete(devices)
    .where(and(isNull(devices.pairedAt), lt(devices.createdAt, now - UNPAIRED_TTL_MS)))
    .returning({ id: devices.id })
    .all();
  return dropDevices(gone.map((d) => d.id));
}

// 페어링 안 된(폐기 안 된) 자리 수. ip 를 주면 그 IP 에서 등록한 것만
function countUnpaired(ip?: string): number {
  const r = getDb()
    .select({ n: sql<number>`count(*)` })
    .from(devices)
    .where(and(isNull(devices.pairedAt), isNull(devices.revokedAt), ip ? eq(devices.registeredIp, ip) : undefined))
    .get();
  return Number(r?.n ?? 0);
}

// 총수 한도: 넘치는 만큼 가장 오래된 미페어 자리를 지운다
function evictOldestUnpaired(keep: number): void {
  const over = countUnpaired() - keep;
  if (over <= 0) return;
  const old = getDb()
    .select({ id: devices.id })
    .from(devices)
    .where(and(isNull(devices.pairedAt), isNull(devices.revokedAt)))
    .orderBy(asc(devices.createdAt))
    .limit(over)
    .all()
    .map((d) => d.id);
  getDb().delete(devices).where(inArray(devices.id, old)).run();
  dropDevices(old);
}

const isUniqueViolation = (e: unknown) => e instanceof Error && /UNIQUE constraint failed/.test(e.message);

// 랜덤 id·해시가 (아주 드물게) 겹치면 한 번 더 뽑는다
function retryOnCollision<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    return fn();
  }
}

function newPairCode(): { code: string; hash: string } {
  const code = randomFrom(PAIR_CODE_ALPHABET, PAIR_CODE_LEN);
  return { code, hash: sha256('pair:' + code) };
}

export function registerDevice(
  info: DeviceInfo,
  opts: { ip?: string; now?: number; limiter?: DeviceLimiter } = {},
): { deviceId: string; labId: string; token: string; pairCode: string } {
  const now = opts.now ?? Date.now();
  const ide = info.ide ?? 'jupyter';
  if (typeof ide !== 'string' || !DEVICE_IDES.includes(ide as DeviceIde)) throw new CourseError(400, 'Invalid ide');
  const hostname = cleanText(info.hostname, 253, '');
  const name = cleanText(info.name, 40, hostname.slice(0, 40) || '이름 없는 자리');
  const os = cleanText(info.os, 40, '');

  const ip = opts.ip ?? 'local';
  if (!(opts.limiter ?? deviceLimiter).register(ip)) throw new CourseError(429, 'Too many registrations');
  sweepDevices(now);
  if (ip !== 'local' && countUnpaired(ip) >= MAX_UNPAIRED_PER_IP) throw new CourseError(429, 'Too many unpaired devices');
  evictOldestUnpaired(MAX_UNPAIRED_DEVICES - 1);

  return retryOnCollision(() => {
    const deviceId = randomFrom(ID_ALPHABET, ID_LEN);
    const token = randomBytes(32).toString('base64url');
    const pair = newPairCode();
    getDb()
      .insert(devices)
      .values({
        id: deviceId,
        name,
        hostname,
        os,
        ide: ide as DeviceIde,
        tokenHash: sha256(token),
        pairCodeHash: pair.hash,
        pairCodeExpiresAt: now + PAIR_CODE_TTL_MS,
        registeredIp: ip === 'local' ? null : ip,
        createdAt: now,
      })
      .run();
    return { deviceId, labId: labIdFor(deviceId), token, pairCode: pair.code };
  });
}

// 새 페어 코드(이전 코드는 무효) — 다음 사람이 이 자리에 앉을 때 client 가 받아 /pair 를 연다.
// ide: client 가 지금 띄우는 IDE(다시 join 할 때 `--ide` 로 바꿀 수 있다) — 주면 자리 IDE 도 바꾼다(대시보드·실습 칸 이름). 형식 밖 400.
export function issuePairCode(deviceId: string, now = Date.now(), ide?: unknown): string {
  if (ide !== undefined && (typeof ide !== 'string' || !DEVICE_IDES.includes(ide as DeviceIde))) throw new CourseError(400, 'Invalid ide');
  return retryOnCollision(() => {
    const pair = newPairCode();
    const r = getDb()
      .update(devices)
      .set({ pairCodeHash: pair.hash, pairCodeExpiresAt: now + PAIR_CODE_TTL_MS, ...(ide !== undefined ? { ide: ide as DeviceIde } : {}) })
      .where(and(eq(devices.id, deviceId), isNull(devices.revokedAt)))
      .run();
    if (!r.changes) throw new CourseError(404, 'Unknown device');
    return pair.code;
  });
}

// ── 토큰 ─────────────────────────────────────────────────────────────────

type DeviceRow = typeof devices.$inferSelect;

function deviceByToken(token: unknown, now: number): DeviceRow | null {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  const hash = sha256(token);
  const d = getDb().select().from(devices).where(eq(devices.tokenHash, hash)).get();
  if (!d || !sameHash(d.tokenHash, hash)) return null;
  if (d.revokedAt !== null) return null;
  if (d.pairedAt === null && d.createdAt < now - UNPAIRED_TTL_MS) return null;
  return d;
}

/** device 토큰 → device(터널 인증·client API). 폐기·만료·모르는 토큰은 null. 마지막 접속 시각을 남긴다. */
export async function verifyToken(token: string, now = Date.now()): Promise<DeviceAuth | null> {
  const d = deviceByToken(token, now);
  if (!d) return null;
  getDb().update(devices).set({ lastSeenAt: now }).where(eq(devices.id, d.id)).run();
  return { deviceId: d.id };
}

/** client API 라우트: Authorization: Bearer <device 토큰> → device. 없으면 null(401). */
export function deviceFromRequest(req: Request, now = Date.now()): DeviceAuth | null {
  const h = req.headers.get('authorization');
  if (!h?.startsWith('Bearer ')) return null;
  const d = deviceByToken(h.slice(7).trim(), now);
  return d ? { deviceId: d.id } : null;
}

// ── 페어링·착석 ────────────────────────────────────────────────────────────

function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.replace(/[\s-]/g, '').toUpperCase();
  if (c.length !== PAIR_CODE_LEN) return null;
  for (const ch of c) if (!PAIR_CODE_ALPHABET.includes(ch)) return null;
  return c;
}

function deviceByCode(raw: unknown, now: number): DeviceRow | null {
  const code = normalizeCode(raw);
  if (!code) return null;
  const hash = sha256('pair:' + code);
  const d = getDb().select().from(devices).where(eq(devices.pairCodeHash, hash)).get();
  if (!d || !d.pairCodeHash || !sameHash(d.pairCodeHash, hash)) return null;
  if (d.revokedAt !== null || (d.pairCodeExpiresAt ?? 0) <= now) return null;
  if (d.pairedAt === null && d.createdAt < now - UNPAIRED_TTL_MS) return null;
  return d;
}

export interface PairPreview {
  name: string;
  hostname: string;
  os: string;
  /** 이 사람이 지금 다른 자리에 앉아 있다(페어링하면 그 착석이 끝난다) — 어느 자리인지는 알려 주지 않는다 */
  seatedElsewhere: boolean;
}

/** /pair 화면: 코드로 자리를 보여 준다(코드를 쓰지는 않는다). 틀린 코드는 그 사용자 실패로만 센다(IP 칸은 페어링 요청만). 막혔으면 429. */
export function previewPairCode(code: unknown, userId: string, opts: { ip?: string; now?: number; limiter?: DeviceLimiter } = {}): PairPreview | null {
  const limiter = opts.limiter ?? deviceLimiter;
  const ip = opts.ip ?? 'local';
  if (limiter.pairBlocked(ip, userId)) throw new CourseError(429, 'Too many attempts');
  const d = deviceByCode(code, opts.now ?? Date.now());
  if (!d) {
    limiter.pairFail(ip, userId, false);
    return null;
  }
  const other = getDb()
    .select({ deviceId: deviceSeats.deviceId })
    .from(deviceSeats)
    .where(and(eq(deviceSeats.userId, userId), isNull(deviceSeats.endedAt)))
    .get();
  return { name: d.name, hostname: d.hostname, os: d.os, seatedElsewhere: !!other && other.deviceId !== d.id };
}

/**
 * 페어링: 코드의 자리에 userId 를 courseId(소속 과정) 로 앉힌다. 코드는 한 번 쓰면 끝.
 * 그 자리의 열린 착석과, 이 사람이 다른 자리에 앉아 있던 착석(한 사람 한 자리)을 끝낸다.
 * 틀린·만료·쓴 코드 404(같은 문구), 소속 아님 403, 시도 초과 429.
 */
export function pairSeat(
  code: unknown,
  userId: string,
  courseId: unknown,
  opts: { ip?: string; now?: number; limiter?: DeviceLimiter; by?: AuditBy } = {},
): { deviceId: string; labId: string; seat: Seat } {
  const limiter = opts.limiter ?? deviceLimiter;
  const ip = opts.ip ?? 'local';
  const now = opts.now ?? Date.now();
  if (limiter.pairBlocked(ip, userId)) throw new CourseError(429, 'Too many attempts');
  const d = deviceByCode(code, now);
  if (!d) {
    limiter.pairFail(ip, userId);
    throw new CourseError(404, PAIR_FAILED);
  }
  if (typeof courseId !== 'string' || !courseId) throw new CourseError(400, 'Invalid course');
  requireCourseRole(courseId, userId, ['instructor', 'assistant', 'learner']);

  const db = getDb();
  const moved: string[] = [];
  db.transaction((tx) => {
    // 코드를 쓴다(조건부 — 같은 코드로 동시에 두 번 페어링되지 않게)
    const used = tx
      .update(devices)
      .set({ pairCodeHash: null, pairCodeExpiresAt: null, pairedAt: d.pairedAt ?? now })
      .where(and(eq(devices.id, d.id), eq(devices.pairCodeHash, d.pairCodeHash!)))
      .run();
    if (!used.changes) throw new CourseError(404, PAIR_FAILED);
    tx.update(deviceSeats)
      .set({ endedAt: now })
      .where(and(eq(deviceSeats.deviceId, d.id), isNull(deviceSeats.endedAt)))
      .run();
    // 한 사람 한 자리: 이 사람이 앉아 있던 다른 자리
    for (const s of tx
      .update(deviceSeats)
      .set({ endedAt: now })
      .where(and(eq(deviceSeats.userId, userId), isNull(deviceSeats.endedAt)))
      .returning({ deviceId: deviceSeats.deviceId })
      .all()) {
      moved.push(s.deviceId);
    }
    tx.insert(deviceSeats).values({ deviceId: d.id, userId, courseId, startedAt: now }).run();
  });
  const seat = seatFrame(userId, courseId);
  for (const other of moved) if (other !== d.id) notify(other, null);
  notify(d.id, seat);
  auditIf(opts.by, { courseId, action: 'seat.sit', targetType: 'seat', targetId: labIdFor(d.id), summary: `자리 "${d.name}"에 앉았어요` });
  return { deviceId: d.id, labId: labIdFor(d.id), seat };
}

/** 그 사람의 열린 착석을 끝낸다(로그아웃 → 전부, 과정 제외 → 그 과정만). 자리마다 client 에 착석 해제를 알린다. */
export function endSeatsForUser(userId: string, opts: { courseId?: string; now?: number } = {}): string[] {
  const where = opts.courseId
    ? and(eq(deviceSeats.userId, userId), eq(deviceSeats.courseId, opts.courseId), isNull(deviceSeats.endedAt))
    : and(eq(deviceSeats.userId, userId), isNull(deviceSeats.endedAt));
  const ended = getDb()
    .update(deviceSeats)
    .set({ endedAt: opts.now ?? Date.now() })
    .where(where)
    .returning({ deviceId: deviceSeats.deviceId })
    .all()
    .map((r) => r.deviceId);
  for (const d of ended) notify(d, null);
  return ended;
}

/** 자리 폐기: 토큰·페어 코드를 못 쓰게 하고, 착석을 끝내고, 열린 터널을 끊는다. */
export function revokeDevice(deviceId: string, now = Date.now()): void {
  const db = getDb();
  db.transaction((tx) => {
    tx.update(devices)
      .set({ revokedAt: now, pairCodeHash: null, pairCodeExpiresAt: null })
      .where(and(eq(devices.id, deviceId), isNull(devices.revokedAt)))
      .run();
    tx.update(deviceSeats)
      .set({ endedAt: now })
      .where(and(eq(deviceSeats.deviceId, deviceId), isNull(deviceSeats.endedAt)))
      .run();
  });
  const hub = getTunnelHub();
  hub?.closeBrowserStreams(deviceId);
  hub?.sendSeat(deviceId, null);
  hub?.disconnect(deviceId, CLOSE.revoked, 'revoked');
}

/**
 * 강사의 자리 폐기(자리 대시보드): 그 과정의 instructor·assistant 가 그 과정으로 앉은 자리를 폐기한다 — revokeDevice 와 같다
 * (토큰 무효 → client 터널은 4001 revoked 로 닫히고 다시 붙지 않음, 착석 끝 → seat feed 가 seats:update removed·lab:mine 을 보낸다).
 * 스태프가 아니면 403, 그 과정에 지금 앉은 자리가 아니면(형식 밖·끝난 착석·다른 과정·이미 폐기) 404.
 */
export function revokeSeatAsStaff(courseId: unknown, labId: unknown, viewerUserId: string, now = Date.now(), by?: AuditBy): void {
  if (!isCourseStaff(courseId, viewerUserId)) throw new CourseError(403, 'Forbidden');
  if (typeof labId !== 'string' || seatCourse(labId) !== courseId) throw new CourseError(404, 'Seat not found');
  // 폐기 전에 누가 앉아 있었는지(기록용)
  const seated = by
    ? getDb()
        .select({ userId: deviceSeats.userId, name: users.name, device: devices.name })
        .from(deviceSeats)
        .innerJoin(devices, eq(devices.id, deviceSeats.deviceId))
        .innerJoin(users, eq(users.id, deviceSeats.userId))
        .where(and(eq(deviceSeats.deviceId, labId), isNull(deviceSeats.endedAt)))
        .get()
    : undefined;
  revokeDevice(labId, now);
  auditIf(by, { courseId: courseId as string, action: 'seat.discard', targetType: 'seat', targetId: labId, summary: `자리 "${seated?.device ?? labId}"${josa(seated?.device ?? labId, '을/를')} 폐기했어요${seated ? ` (${seated.name} 님)` : ''}`, meta: seated ? { seatedUserId: seated.userId } : undefined });
}
