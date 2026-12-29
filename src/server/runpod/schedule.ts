// 예약 실습 시간(과정 RunPod 설정 schedule) — 시작 시각에 "실습 시작"(prewarm 이면 10분 전에 "모두 시작"), 끝 시각에 "모두 정지".
// 모양: 한 번 { startAt, endAt: 'YYYY-MM-DDTHH:mm'(KST), prewarm } · 매주 { days: 1(월)…7(일), start, end: 'HH:mm'(KST, 같은 날 안 — end 는 24:00 까지), prewarm }.
// 검증: 20개까지(이미 끝난 한 번 예약은 저장할 때 뺀다) · 끝 > 시작 · 한 칸 12시간까지 ·
//       서로 겹치지 않음 — 미리 열기 칸은 시작 10분 전부터로 친다(실행할 때와 같은 칸 정의).
// 실행(scheduleTick — 정리기 주기 30초): 지금 들어 있는 시간 칸의 키를 과정에 적어 둔다(schedule_active).
//  - 칸 안인데 적힌 키와 다르면 → 시작 적용(서버가 꺼져 있다가 칸 안에서 켜져도 — "놓친 시작"). 적용이 성공한 뒤에만 키를 적고,
//    실패하면 다음 주기에 다시(최대 SCHEDULE_START_RETRIES 번, 실패마다 강사 알림 — 다 실패하면 실습 시작만 해 두고 포기).
//  - 칸 밖인데 적힌 키가 있으면 → 모두 정지(꺼져 있는 동안 끝 시각이 지났어도 — "놓친 끝").
//  강사가 칸 안에서 손으로 모두 정지하면 같은 칸에서는 다시 시작하지 않는다(키가 그대로). 끝난 한 번 예약은 주기마다 지운다.
// 적용 동작(모두 시작·정지)은 ./bulk.ts.
import { eq } from 'drizzle-orm';
import { RUNPOD_SCHEDULE_LIMITS, type RunpodScheduleEntry } from '@/lib/runpod';
import { kstParts, parseKst } from '@/lib/time';
import { recordAudit } from '../audit';
import { CourseError, requireCourseRole } from '../courses';
import { getDb } from '../db';
import { courseRunpod, courses } from '../db/schema';
import { log } from '../log';
import type { Viewer } from '../viewer';
import { applyScheduleStart, applyScheduleStop, startLabAs } from './bulk';
import { alertStaff, podOrigin } from './pods';
import { RUNPOD_NOT_READY } from './settings';

export const BAD_SCHEDULE = '예약 형식을 확인해 주세요 (한 번: 시작·끝 날짜와 시각, 매주: 요일·시작·끝 시각)';
export const SCHEDULE_TOO_MANY = `예약은 ${RUNPOD_SCHEDULE_LIMITS.entries}개까지 둘 수 있어요`;
export const SCHEDULE_END_BEFORE_START = '예약의 끝 시각은 시작 시각보다 뒤여야 해요';
export const SCHEDULE_TOO_LONG = `예약 한 칸은 ${RUNPOD_SCHEDULE_LIMITS.maxWindowHours}시간까지예요`;
export const SCHEDULE_OVERLAP = '겹치는 예약이 있어요. 미리 열기는 시작 10분 전부터예요 — 시간이 겹치지 않게 고쳐 주세요';
/** 예약 시작 적용을 다시 해 보는 횟수(주기마다 한 번) */
export const SCHEDULE_START_RETRIES = 3;

const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const END_RE = /^(?:([01]\d|2[0-3]):([0-5]\d)|24:00)$/;
const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const MIN = 60_000;
const DAY = 86_400_000;
const MAX_MS = RUNPOD_SCHEDULE_LIMITS.maxWindowHours * 3_600_000;
const LEAD_MS = RUNPOD_SCHEDULE_LIMITS.prewarmLeadMinutes * MIN;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hm = (s: string) => (s === '24:00' ? 1440 : Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)));

type Once = Extract<RunpodScheduleEntry, { startAt: string }>;
type Weekly = Extract<RunpodScheduleEntry, { days: number[] }>;

export interface Window {
  key: string;
  start: number;
  end: number;
  prewarm: boolean;
}

/** 칸이 실제로 시작하는 시각(미리 열기 = 10분 전) */
const effStart = (w: Window) => w.start - (w.prewarm ? LEAD_MS : 0);

const p2 = (n: number) => String(n).padStart(2, '0');
/** KST 날짜(그 날 00:00 의 epoch ms) → ISO 요일 1(월)…7(일) */
const isoDay = (dayStart: number) => {
  const t = kstParts(dayStart);
  const d = new Date(Date.UTC(t.year, t.month - 1, t.day)).getUTCDay();
  return d === 0 ? 7 : d;
};
const ymdOf = (dayStart: number) => {
  const t = kstParts(dayStart);
  return `${t.year}-${p2(t.month)}-${p2(t.day)}`;
};
/** ms 가 든 KST 날짜의 00:00 */
const kstDayStart = (ms: number) => {
  const t = kstParts(ms);
  return parseKst(`${t.year}-${p2(t.month)}-${p2(t.day)}`);
};

/** 매주 칸의 그 날짜 발생(그 요일이 아니면 null) */
function weeklyOn(e: Weekly, dayStart: number): Window | null {
  if (!e.days.includes(isoDay(dayStart))) return null;
  return { key: `w:${ymdOf(dayStart)}T${e.start}`, start: dayStart + hm(e.start) * MIN, end: dayStart + hm(e.end) * MIN, prewarm: e.prewarm };
}

const onceWindow = (e: Once): Window => ({ key: `o:${e.startAt}`, start: parseKst(e.startAt), end: parseKst(e.endAt), prewarm: e.prewarm });

/** [from, to) 와 닿는 날짜들의 시간 칸 */
function windowsBetween(entries: RunpodScheduleEntry[], from: number, to: number): Window[] {
  const out: Window[] = [];
  const first = kstDayStart(from) - DAY;
  const last = kstDayStart(to) + DAY;
  for (const e of entries) {
    if ('startAt' in e) out.push(onceWindow(e));
    else for (let d = first; d <= last; d += DAY) {
      const w = weeklyOn(e, d);
      if (w) out.push(w);
    }
  }
  return out;
}

/** now 근처의 시간 칸 */
export const windowsNear = (entries: RunpodScheduleEntry[], now: number): Window[] => windowsBetween(entries, now, now);

/** 지금 적용할 칸(prewarm 이면 시작 10분 전부터). 겹침은 저장 때 막으므로 많아야 하나 */
export function activeWindow(entries: RunpodScheduleEntry[], now: number): Window | null {
  return windowsNear(entries, now).find((w) => now >= effStart(w) && now < w.end) ?? null;
}

// ── 검증 ─────────────────────────────────────────────────────────────────────

function cleanEntry(raw: unknown): RunpodScheduleEntry {
  if (!isObj(raw)) throw new CourseError(400, BAD_SCHEDULE);
  const prewarm = raw.prewarm === undefined ? false : raw.prewarm;
  if (typeof prewarm !== 'boolean') throw new CourseError(400, BAD_SCHEDULE);
  if (raw.startAt !== undefined || raw.endAt !== undefined) {
    const startAt = typeof raw.startAt === 'string' ? raw.startAt.trim() : '';
    const endAt = typeof raw.endAt === 'string' ? raw.endAt.trim() : '';
    const a = parseKst(startAt);
    const b = parseKst(endAt);
    if (!DT_RE.test(startAt) || !DT_RE.test(endAt) || Number.isNaN(a) || Number.isNaN(b)) throw new CourseError(400, BAD_SCHEDULE);
    if (b <= a) throw new CourseError(400, SCHEDULE_END_BEFORE_START);
    if (b - a > MAX_MS) throw new CourseError(400, SCHEDULE_TOO_LONG);
    return { startAt, endAt, prewarm };
  }
  const days = raw.days;
  const start = typeof raw.start === 'string' ? raw.start.trim() : '';
  const end = typeof raw.end === 'string' ? raw.end.trim() : '';
  if (!Array.isArray(days) || !days.length || days.length > 7 || !days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) throw new CourseError(400, BAD_SCHEDULE);
  if (!HM_RE.test(start) || !END_RE.test(end)) throw new CourseError(400, BAD_SCHEDULE);
  if (hm(end) <= hm(start)) throw new CourseError(400, SCHEDULE_END_BEFORE_START);
  if ((hm(end) - hm(start)) * MIN > MAX_MS) throw new CourseError(400, SCHEDULE_TOO_LONG);
  return { days: [...new Set(days as number[])].sort(), start, end, prewarm };
}

const overlaps = (a: Window, b: Window) => effStart(a) < b.end && effStart(b) < a.end;

/** 한 주(월 00:00 기준 분)의 매주 칸 발생 — 미리 열기 앞당김 포함, 주 경계는 ±1주로 비교 */
function weeklyMinutes(e: Weekly): { s: number; e: number }[] {
  return e.days.map((d) => ({ s: (d - 1) * 1440 + hm(e.start) - (e.prewarm ? RUNPOD_SCHEDULE_LIMITS.prewarmLeadMinutes : 0), e: (d - 1) * 1440 + hm(e.end) }));
}
const WEEK_MIN = 7 * 1440;

/** 끝난 한 번 예약 빼기 */
export const pruneEnded = (entries: RunpodScheduleEntry[], now: number): RunpodScheduleEntry[] => entries.filter((e) => !('startAt' in e) || parseKst(e.endAt) > now);

/** 검증·정리(KST). now 보다 먼저 끝난 한 번 예약은 뺀다. 오류는 CourseError 400 */
export function cleanSchedule(input: unknown, now = Date.now()): RunpodScheduleEntry[] {
  if (!Array.isArray(input)) throw new CourseError(400, BAD_SCHEDULE);
  const list = pruneEnded(input.map(cleanEntry), now);
  if (list.length > RUNPOD_SCHEDULE_LIMITS.entries) throw new CourseError(400, SCHEDULE_TOO_MANY);
  const once = list.filter((e): e is Once => 'startAt' in e).map(onceWindow);
  const weekly = list.filter((e): e is Weekly => 'days' in e);
  // 한 번 ↔ 한 번
  for (let i = 0; i < once.length; i++) for (let j = i + 1; j < once.length; j++) if (overlaps(once[i], once[j])) throw new CourseError(400, SCHEDULE_OVERLAP);
  // 매주 ↔ 매주(같은 칸의 다른 요일끼리도) — 주 경계(일→월)를 넘는 앞당김은 ±1주로
  const occ = weekly.flatMap((e, i) => weeklyMinutes(e).map((m, k) => ({ ...m, id: `${i}:${k}` })));
  for (let i = 0; i < occ.length; i++)
    for (let j = i + 1; j < occ.length; j++)
      for (const shift of [-WEEK_MIN, 0, WEEK_MIN]) if (occ[i].s < occ[j].e + shift && occ[j].s + shift < occ[i].e) throw new CourseError(400, SCHEDULE_OVERLAP);
  // 한 번 ↔ 그 날짜들의 매주 발생
  for (const o of once) for (const w of windowsBetween(weekly, effStart(o), o.end)) if (overlaps(o, w)) throw new CourseError(400, SCHEDULE_OVERLAP);
  return list;
}

/**
 * 예약 저장(강사만, 전체 바꾸기). origin = 저장한 요청의 AXLAB 출처 — 예약 "모두 시작"이 파드 LMS_ORIGIN 으로 쓴다(AXLAB_PUBLIC_URL 이 있으면 그것).
 * 지금 칸이 사라지면 다음 주기에 모두 정지된다.
 */
export function saveSchedule(viewer: Viewer, courseId: string, input: unknown, origin: unknown, opts: { ip?: string } = {}): { schedule: RunpodScheduleEntry[] } {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  const row = getDb().select({ schedule: courseRunpod.schedule, labOrigin: courseRunpod.labOrigin }).from(courseRunpod).where(eq(courseRunpod.courseId, courseId)).get();
  if (!row) throw new CourseError(409, RUNPOD_NOT_READY);
  const schedule = cleanSchedule(input);
  let labOrigin = row.labOrigin;
  try {
    labOrigin = podOrigin(origin);
  } catch {
    // 출처를 모르면(브라우저 아님) 전에 기억한 것을 그대로
  }
  getDb().update(courseRunpod).set({ schedule, labOrigin, updatedAt: Date.now() }).where(eq(courseRunpod.courseId, courseId)).run();
  if (JSON.stringify(row.schedule) !== JSON.stringify(schedule)) {
    recordAudit({
      actor: viewer, ip: opts.ip, courseId, action: 'runpod.settings_saved', targetType: 'course', targetId: courseId,
      summary: `RunPod 실습 예약을 저장했어요 (${schedule.length}개)`, meta: { changed: ['schedule'], entries: schedule.length },
    });
  }
  return { schedule };
}

// 시작 적용 실패 횟수(과정·칸 키) — 서버를 다시 켜면 처음부터
const startFailures = ((globalThis as unknown as { __axlabRunpodSchedFail?: Map<string, number> }).__axlabRunpodSchedFail ??= new Map());

/** 시험용 */
export function resetScheduleForTests(): void {
  startFailures.clear();
}

const setActive = (courseId: string, key: string | null) =>
  getDb().update(courseRunpod).set({ scheduleActive: key }).where(eq(courseRunpod.courseId, courseId)).run();

/** 예약 주기(정리기가 30초마다). 과정마다 오류가 나도 다른 과정은 계속 */
export async function scheduleTick(now = Date.now()): Promise<void> {
  const rows = getDb()
    .select({ courseId: courseRunpod.courseId, schedule: courseRunpod.schedule, active: courseRunpod.scheduleActive, labOrigin: courseRunpod.labOrigin, backend: courses.labBackend })
    .from(courseRunpod)
    .innerJoin(courses, eq(courses.id, courseRunpod.courseId))
    .all();
  for (const r of rows) {
    if (!r.schedule.length && !r.active) continue;
    const kept = pruneEnded(r.schedule, now);
    if (kept.length !== r.schedule.length) getDb().update(courseRunpod).set({ schedule: kept }).where(eq(courseRunpod.courseId, r.courseId)).run();
    const w = r.backend === 'runpod' ? activeWindow(r.schedule, now) : null;
    try {
      if (w && w.key !== r.active) tryStart(r.courseId, w, r.labOrigin);
      else if (!w && r.active) {
        setActive(r.courseId, null);
        await applyScheduleStop(r.courseId, r.active);
      }
    } catch (e) {
      log.error('runpod schedule apply failed', { courseId: r.courseId, err: e });
    }
  }
}

function tryStart(courseId: string, w: Window, labOrigin: string | null): void {
  const fk = `${courseId}\n${w.key}`;
  try {
    applyScheduleStart(courseId, w, labOrigin);
  } catch (e) {
    const n = (startFailures.get(fk) ?? 0) + 1;
    startFailures.set(fk, n);
    const giveUp = n >= SCHEDULE_START_RETRIES;
    const message = e instanceof CourseError ? e.message : undefined;
    alertStaff(courseId, { kind: 'schedule', action: 'start_failed', key: w.key, attempt: n, giveUp, message });
    log.warn('runpod schedule start failed', { courseId, key: w.key, attempt: n, giveUp, err: e });
    if (!giveUp) return;
    // 포기 — 교육생이 각자 열 수 있게 시작만 해 두고(가능하면) 이 칸은 적용한 것으로
    try {
      startLabAs('system', courseId);
    } catch {
      // 과정 설정이 없음 — 시작도 못 한다
    }
  }
  startFailures.delete(fk);
  setActive(courseId, w.key);
}
