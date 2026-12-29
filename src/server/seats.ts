import { and, asc, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { SEAT_ENV_FALLBACK, SEAT_PRACTICE_ERROR_MAX, SEAT_PRACTICE_STATES, type LabMineEvent, type MyLab, type SeatDto, type SeatIde, type SeatPracticeState, type SeatStats, type SeatUpdate } from '@/lib/seats';
import { CourseError, getCourseForViewer } from './courses';
import { getDb } from './db';
import { deviceSeats, devices, users } from './db/schema';
import { getLabProxy } from './lab-proxy';
import { emitToRoom, emitToUser } from './realtime';
import { getTunnelHub, type TunnelHub } from './tunnel/hub';
import { isCourseStaff } from './seat-access';
import { log } from './log';

// 강사 자리 대시보드·학습 화면 실습 칸의 서버 쪽.
// - 누가 자리 목록을 보는가: 그 과정의 instructor·assistant(canOpenLab 의 'staff' 와 같은 규칙). HTTP(GET /api/courses/<id>/seats)·
//   소켓(seats:watch → seats:<courseId> 방)·SSR 이 모두 canViewSeats 하나로 정한다. 학습자는 403, 방에 들어가지 못해 seats:update 를 받지 않는다.
// - 자원 보고(stats)는 터널 허브가 메모리로만 넘긴다 — 여기서 알려진 숫자 필드만 걸러 자리마다 마지막 값 하나를 둔다(globalThis: Next 번들과 server.ts 가 같은 값).
// - 실시간: 허브의 착석·연결·자원 변화 → 바뀐 자리 하나만(델타) seats:<courseId> 방으로. 자리마다 SEAT_EMIT_MS(1초)에 한 번으로 묶는다.
//   앉은 사람에게는 lab:mine(내 착석·연결·실습 출처가 바뀔 때만)을 user:<id> 로.

export const SEAT_EMIT_MS = 1000;
export const seatsRoom = (courseId: string) => 'seats:' + courseId;

const IDE_STATUS_RE = /^[a-z_-]{1,24}$/;
const MAX_GPUS = 8;
const MAX_MB = 1e9;
const MAX_COUNT = 1e6;

type StatsEntry = { stats: SeatStats; at: number };
const g = globalThis as unknown as { __axlabSeatStats?: Map<string, StatsEntry> };
const statsCache = (g.__axlabSeatStats ??= new Map());

const num = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : undefined);

/** client 가 보낸 자원 보고(믿을 수 없는 값) → 화면에 보낼 값. 알려진 필드만, 범위 밖 숫자는 버린다. */
export function sanitizeStats(raw: Record<string, unknown>): SeatStats {
  const out: SeatStats = {};
  const put = <K extends keyof SeatStats>(k: K, v: SeatStats[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  put('cpu', num(raw.cpu, 100));
  put('memPct', num(raw.memPct, 100));
  put('memUsedMb', num(raw.memUsedMb, MAX_MB));
  put('memTotalMb', num(raw.memTotalMb, MAX_MB));
  put('diskPct', num(raw.diskPct, 100));
  put('diskFreeMb', num(raw.diskFreeMb, MAX_MB));
  if (Array.isArray(raw.gpu)) {
    const gpus: NonNullable<SeatStats['gpu']> = [];
    for (const x of raw.gpu.slice(0, MAX_GPUS)) {
      if (!x || typeof x !== 'object') continue;
      const o = x as Record<string, unknown>;
      const util = num(o.util, 100);
      if (util === undefined) continue;
      const gpu: NonNullable<SeatStats['gpu']>[number] = { util };
      const used = num(o.memUsedMb, MAX_MB);
      const total = num(o.memTotalMb, MAX_MB);
      if (used !== undefined) gpu.memUsedMb = used;
      if (total !== undefined) gpu.memTotalMb = total;
      gpus.push(gpu);
    }
    if (gpus.length) out.gpu = gpus;
  }
  if (typeof raw.ide === 'string' && IDE_STATUS_RE.test(raw.ide)) out.ide = raw.ide;
  const practice = cleanPractice(raw.practice);
  if (practice) out.practice = practice;
  const materials = cleanMaterials(raw.materials);
  if (materials) out.materials = materials;
  // env: 알려진 파일 이름 하나만(client 문구를 그대로 쓰지 않는다)
  const env = raw.env;
  if (env && typeof env === 'object' && !Array.isArray(env) && (env as Record<string, unknown>).file === SEAT_ENV_FALLBACK) out.env = { file: SEAT_ENV_FALLBACK };
  return out;
}

/** practice: 알려진 상태만, 오류 한 줄(failed)·경고 한 줄(ready — IDE 연결 못 함)은 제어 문자를 공백으로·200자까지(화면은 글자로만 그린다) */
function cleanPractice(v: unknown): SeatStats['practice'] | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.state !== 'string' || !(SEAT_PRACTICE_STATES as readonly string[]).includes(o.state)) return undefined;
  const out: NonNullable<SeatStats['practice']> = { state: o.state as SeatPracticeState };
  if (o.state === 'failed' && typeof o.error === 'string') {
    const error = oneLine(o.error);
    if (error) out.error = error;
  }
  if (o.state === 'ready' && typeof o.warning === 'string') {
    const warning = oneLine(o.warning);
    if (warning) out.warning = warning;
  }
  return out;
}

/** client 문구 한 줄: 제어 문자 → 공백, 앞뒤 공백 제거, 코드 포인트 200개까지(서로게이트 쌍을 자르지 않게) */
function oneLine(s: string): string {
  return Array.from(s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim()).slice(0, SEAT_PRACTICE_ERROR_MAX).join('');
}

/** materials: version 필수(정수 0 이상), 건너뜀·실패 수는 없으면 0 */
function cleanMaterials(v: unknown): SeatStats['materials'] | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const version = num(o.version, MAX_MB);
  if (version === undefined) return undefined;
  return { version, skipped: num(o.skipped, MAX_COUNT) ?? 0, failed: num(o.failed, MAX_COUNT) ?? 0 };
}

/** 허브의 자원 보고를 기록한다(seat feed 가 부른다) */
export function recordStats(deviceId: string, raw: Record<string, unknown>, now = Date.now()): void {
  statsCache.set(deviceId, { stats: sanitizeStats(raw), at: now });
}

/** 자원 기록이 있는가(테스트·진단) */
export function hasSeatStats(deviceId: string): boolean {
  return statsCache.has(deviceId);
}

/** 테스트: 자원 기록 비우기 */
export function clearSeatStats(): void {
  statsCache.clear();
}

// ── 권한 ─────────────────────────────────────────────────────────────────

/** 자리 목록을 볼 수 있는가 — 그 과정의 instructor·assistant(canOpenLab 'staff'·자리 폐기와 같은 규칙, seat-access.ts isCourseStaff) */
export function canViewSeats(courseId: unknown, userId: string): boolean {
  return isCourseStaff(courseId, userId);
}

/** 볼 수 없으면 403 */
export function requireSeatsViewer(courseId: unknown, userId: string): string {
  if (!canViewSeats(courseId, userId)) throw new CourseError(403, 'Forbidden');
  return courseId as string;
}

// ── 조회 ─────────────────────────────────────────────────────────────────

type SeatRow = {
  labId: string;
  name: string;
  hostname: string;
  os: string;
  ide: SeatIde;
  lastSeenAt: number | null;
  userId: string;
  userName: string | null;
  courseId: string;
};

const isOnline = (labId: string) => getTunnelHub()?.isOnline(labId) ?? false;

const labOrigin = (labId: string) => getLabProxy()?.labOrigin(labId) ?? null;

function toDto(r: SeatRow, online: (labId: string) => boolean, origin: (labId: string) => string | null = labOrigin): SeatDto {
  const s = statsCache.get(r.labId);
  const last = Math.max(r.lastSeenAt ?? 0, s?.at ?? 0);
  return {
    labId: r.labId,
    name: r.name,
    hostname: r.hostname,
    os: r.os,
    ide: r.ide,
    userId: r.userId,
    userName: r.userName ?? '',
    online: online(r.labId),
    origin: origin(r.labId),
    stats: s?.stats ?? null,
    lastSignalAt: last || null,
  };
}

function openSeats() {
  return getDb()
    .select({
      labId: devices.id,
      name: devices.name,
      hostname: devices.hostname,
      os: devices.os,
      ide: devices.ide,
      lastSeenAt: devices.lastSeenAt,
      userId: deviceSeats.userId,
      userName: users.name,
      courseId: deviceSeats.courseId,
    })
    .from(deviceSeats)
    .innerJoin(devices, eq(devices.id, deviceSeats.deviceId))
    .leftJoin(users, eq(users.id, deviceSeats.userId));
}

/** 과정에 지금 앉은 자리 목록(자리 이름 순). 강사·보조강사만(아니면 403). */
export function listCourseSeats(courseId: unknown, viewerUserId: string, online: (labId: string) => boolean = isOnline): SeatDto[] {
  const id = requireSeatsViewer(courseId, viewerUserId);
  return openSeats()
    .where(and(eq(deviceSeats.courseId, id), isNull(deviceSeats.endedAt), isNull(devices.revokedAt)))
    .orderBy(asc(devices.name), asc(devices.id))
    .all()
    .map((r) => toDto(r, online));
}

function seatRow(deviceId: string): SeatRow | undefined {
  return openSeats()
    .where(and(eq(deviceSeats.deviceId, deviceId), isNull(deviceSeats.endedAt), isNull(devices.revokedAt)))
    .get();
}

// 막 끝난 착석(자리의 가장 최근 ended 착석) — 서버가 다시 켜진 뒤 처음 보는 자리의 이전 사람·과정
function lastEndedSeat(deviceId: string): { userId: string; courseId: string } | undefined {
  return getDb()
    .select({ userId: deviceSeats.userId, courseId: deviceSeats.courseId })
    .from(deviceSeats)
    .where(and(eq(deviceSeats.deviceId, deviceId), isNotNull(deviceSeats.endedAt)))
    .orderBy(desc(deviceSeats.endedAt))
    .get();
}


/** 이 사람이 이 과정으로 지금 앉은 자리(학습 화면 실습 칸). 없으면 null. 소속이 아니면 403. */
export function myLab(courseId: unknown, userId: string, online: (labId: string) => boolean = isOnline): MyLab | null {
  if (typeof courseId !== 'string' || !getCourseForViewer(courseId, userId)) throw new CourseError(403, 'Forbidden');
  const s = getDb()
    .select({ labId: deviceSeats.deviceId, ide: devices.ide })
    .from(deviceSeats)
    .innerJoin(devices, eq(devices.id, deviceSeats.deviceId))
    .where(and(eq(deviceSeats.userId, userId), eq(deviceSeats.courseId, courseId), isNull(deviceSeats.endedAt), isNull(devices.revokedAt)))
    .get();
  return s ? { labId: s.labId, online: online(s.labId), origin: labOrigin(s.labId), ide: s.ide } : null;
}

// ── 실시간(seat feed) ───────────────────────────────────────────────────────

export interface SeatFeedOptions {
  hub: Pick<TunnelHub, 'onStats' | 'onPresence' | 'onSeat' | 'isOnline'>;
  /** 실습 출처 변화(LAN 포트 열림·닫힘) — 앉은 사람의 lab:mine origin 을 맞춘다 */
  labs?: { onOriginChange(cb: (labId: string) => void): () => void };
  /** 자리마다 내보내는 최소 간격(기본 1초) */
  throttleMs?: number;
  now?: () => number;
  /** 실습 출처(기본 실습 프록시의 labOrigin) — 바뀌면 앉은 사람에게 lab:mine */
  origin?: (labId: string) => string | null;
}

/**
 * 허브의 착석·연결·자원 변화를 구독해 자리 하나씩 내보낸다(델타).
 * - 강사·보조강사: seats:<courseId> 방에 seats:update {courseId, seat} / 과정에서 빠진 자리 {courseId, removed}
 * - 앉은 사람: lab:mine {courseId, labId, seated, online, origin} — 바뀔 때만
 * 같은 틱의 변화(연결 교체 = 떨어짐→붙음, 착석 → 실습 포트 열기)는 다음 틱에 한 번으로 묶고, 자리마다 throttleMs 에 한 번.
 */
export function startSeatFeed(opts: SeatFeedOptions): { close(): void; tracked(): number } {
  const throttle = opts.throttleMs ?? SEAT_EMIT_MS;
  const now = opts.now ?? Date.now;
  const origin = opts.origin ?? labOrigin;
  const online = (id: string) => opts.hub.isOnline(id);
  const lastEmit = new Map<string, number>();
  const timers = new Map<string, NodeJS.Timeout>();
  const seatChanged = new Set<string>();
  // 마지막으로 알린 자리의 과정·사람 / 앉은 사람에게 마지막으로 보낸 lab:mine
  const placed = new Map<string, { courseId: string; userId: string }>();
  const mineSent = new Map<string, string>();

  const fire = (deviceId: string) => {
    timers.delete(deviceId);
    const changed = seatChanged.delete(deviceId);
    lastEmit.set(deviceId, now());
    try {
      const row = seatRow(deviceId);
      const prev = placed.get(deviceId) ?? (changed ? lastEndedSeat(deviceId) : undefined);
      if (prev && (!row || prev.courseId !== row.courseId)) {
        emitToRoom(seatsRoom(prev.courseId), 'seats:update', { courseId: prev.courseId, removed: deviceId } satisfies SeatUpdate);
      }
      if (prev && (!row || prev.userId !== row.userId || prev.courseId !== row.courseId)) {
        const ev: LabMineEvent = { courseId: prev.courseId, labId: deviceId, seated: false, online: false, origin: null };
        emitToUser(prev.userId, 'lab:mine', ev);
      }
      if (!row) {
        // 끝난 자리(착석 끝·폐기·삭제): 자원 기록도 지운다 — 다시 앉으면 client 가 새로 보고한다
        statsCache.delete(deviceId);
        placed.delete(deviceId);
        mineSent.delete(deviceId);
        lastEmit.delete(deviceId);
        return;
      }
      placed.set(deviceId, { courseId: row.courseId, userId: row.userId });
      emitToRoom(seatsRoom(row.courseId), 'seats:update', { courseId: row.courseId, seat: toDto(row, online, origin) } satisfies SeatUpdate);
      const ev: LabMineEvent = { courseId: row.courseId, labId: deviceId, seated: true, online: online(deviceId), origin: origin(deviceId), ide: row.ide };
      const key = row.userId + '|' + JSON.stringify(ev);
      if (mineSent.get(deviceId) !== key) {
        mineSent.set(deviceId, key);
        emitToUser(row.userId, 'lab:mine', ev);
      }
    } catch (e) {
      log.error('[seats] feed', { err: e });
    }
  };

  const schedule = (deviceId: string, seat = false) => {
    if (seat) seatChanged.add(deviceId);
    if (timers.has(deviceId)) return;
    const wait = Math.max(0, (lastEmit.get(deviceId) ?? -Infinity) + throttle - now());
    const t = setTimeout(() => fire(deviceId), wait);
    t.unref?.();
    timers.set(deviceId, t);
  };

  const unsub = [
    opts.hub.onStats((id, stats) => {
      recordStats(id, stats, now());
      schedule(id);
    }),
    opts.hub.onPresence((id) => schedule(id)),
    opts.hub.onSeat((id) => schedule(id, true)),
    ...(opts.labs ? [opts.labs.onOriginChange((id) => schedule(id))] : []),
  ];
  return {
    close() {
      for (const u of unsub) u();
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
    /** 기록 중인 자리 수(앉은 자리만 남는다 — 테스트) */
    tracked: () => new Set([...lastEmit.keys(), ...placed.keys(), ...mineSent.keys(), ...timers.keys()]).size,
  };
}
