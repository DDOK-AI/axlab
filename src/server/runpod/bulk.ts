// 과정 단위 RunPod 일 — 실습 시작 · 모두 시작 · 모두 정지 · 자리 대시보드 목록 · 교육생 볼륨 지우기 · 예약 적용(schedule.ts 가 부른다).
// 교육생 한 명의 파드 수명(열기·정지·env·재고 순회)은 ./pods.ts.
// - 모두 시작: 실습을 시작으로 바꾸고 교육생(명단 계정 + 들어와 있는 익명) 모두의 파드를 START_ALL_CONCURRENCY 개씩 — 열기 경로를 그대로 써서
//   예산·동시 수·재고 순회·볼륨 규칙이 같다. 진행은 자리 대시보드 runpod:start_all. 진행 중이면 그 작업, 모두 정지로 멈춘 작업이면 새 작업.
// - 모두 정지: 시작을 끄고, 진행 중인 모두 시작을 멈추고, 켜진 파드를 모두 끈다(S3 보존이면 이미지가 SIGTERM 때 마지막으로 올린다). 여러 번 불러도 같다.
import { and, eq, isNull } from 'drizzle-orm';
import { recordAudit } from '../audit';
import { CourseError, requireCourseRole } from '../courses';
import { getDb } from '../db';
import { courseMembers, courseRunpod, runpodPods, runpodVolumes, users } from '../db/schema';
import { publicUrl } from '../lab-mode';
import { log } from '../log';
import { emitToRoom } from '../realtime';
import { seatsRoom } from '../seats';
import type { Viewer } from '../viewer';
import { RunpodError, runpodApi } from './api';
import { runpodCourseError, runpodKeyProblem, storedRunpodKey } from './keys';
import {
  alertStaff, BUDGET_EXCEEDED, courseSpentUsd, liveRowOf, liveRows, mapLimit, NoStockError, openFor, POD_CANCELLED, podOrigin, round2,
  runpodCourse, stopRow, TOO_MANY_PODS, toStaff, type StaffPod,
} from './pods';
import { runpodSettingsFor } from './settings';
import { courseVolumes, type CourseVolume, type OrphanVolume } from './volumes';

type Opts = { ip?: string };
const db = () => getDb();

// ── 실습 시작 ────────────────────────────────────────────────────────────────

function setStarted(courseId: string, started: boolean): void {
  db().update(courseRunpod).set({ started }).where(eq(courseRunpod.courseId, courseId)).run();
  // 과정 방(교육생 포함)에 시작 여부만 — 학습 화면이 "실습 열기"를 켠다
  emitToRoom('course:' + courseId, 'runpod:started', { courseId, started });
}

/** "실습 시작"(권한 확인 없음 — 예약이 부른다). 이미 시작이면 아무것도 안 함. 바뀌었으면 true */
export function startLabAs(actor: Viewer | 'system', courseId: string, opts: Opts = {}): boolean {
  const s = runpodCourse(courseId);
  if (s.started) return false;
  setStarted(courseId, true);
  recordAudit({ actor, ip: opts.ip, courseId, action: 'runpod.start', targetType: 'course', targetId: courseId, summary: 'RunPod 실습을 시작했어요' });
  return true;
}

/** 강사 "실습 시작" — 교육생이 파드를 열 수 있게 */
export function startLab(viewer: Viewer, courseId: string, opts: Opts = {}): { started: true } {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  startLabAs(viewer, courseId, opts);
  return { started: true };
}

// ── 모두 시작 ────────────────────────────────────────────────────────────────

/** 모두 시작의 교육생별 결과 */
export type StartAllResult = 'started' | 'already_running' | 'no_stock' | 'budget' | 'max_pods' | 'cancelled' | 'failed';

export interface StartAllProgress {
  running: boolean;
  total: number;
  done: number;
  startedAt: number;
  results: { userId: string; userName: string; result: StartAllResult; message?: string }[];
}

/** 동시에 만드는 파드 수(모두 시작) — RunPod 에 한꺼번에 몰리지 않게 */
export const START_ALL_CONCURRENCY = 4;

interface StartAllJob {
  progress: StartAllProgress;
  aborted: boolean;
  promise: Promise<StartAllProgress>;
}
const startAllJobs = ((globalThis as unknown as { __axlabRunpodStartAll?: Map<string, StartAllJob> }).__axlabRunpodStartAll ??= new Map());

/** 시험용 — 진행 중인 모두 시작이 다 끝날 때까지 */
export async function startAllIdleForTests(): Promise<void> {
  await Promise.all([...startAllJobs.values()].map((j) => j.promise));
}

/** 시험용 — 모두 시작 기록 비우기 */
export function resetBulkForTests(): void {
  startAllJobs.clear();
}

/** 지금(또는 마지막) 모두 시작 진행 — 자리 대시보드 */
export const startAllProgress = (courseId: string): StartAllProgress | null => startAllJobs.get(courseId)?.progress ?? null;

function resultOf(e: unknown): { result: StartAllResult; message?: string } {
  const m = e instanceof CourseError ? e.message : '';
  if (m === BUDGET_EXCEEDED) return { result: 'budget' };
  if (m === TOO_MANY_PODS) return { result: 'max_pods' };
  if (e instanceof NoStockError) return { result: 'no_stock', message: m };
  if (m === POD_CANCELLED) return { result: 'cancelled' };
  if (!(e instanceof CourseError)) log.error('runpod start-all open failed', { err: e });
  return { result: 'failed', message: m || undefined };
}

/**
 * "모두 시작"(권한 확인 없음 — 강사 라우트·예약이 부른다). 진행 중이면 그 작업을 돌려주고, 모두 정지로 멈춘 작업이 아직 끝나지 않았으면
 * 새 작업으로 바꾼다(옛 작업 결과는 버린다). origin 은 파드 LMS_ORIGIN — 다음 예약 모두 시작을 위해 과정에 기억한다.
 * idleFrom: 미리 열기면 수업 시작 시각(그때까지 유휴로 치지 않는다).
 */
export function startAllAs(actor: Viewer | 'system', courseId: string, originRaw: unknown, opts: Opts & { idleFrom?: number } = {}): StartAllJob {
  runpodCourse(courseId);
  const running = startAllJobs.get(courseId);
  if (running?.progress.running && !running.aborted) return running;
  const origin = podOrigin(originRaw);
  db().update(courseRunpod).set({ labOrigin: origin }).where(eq(courseRunpod.courseId, courseId)).run();
  if (!runpodSettingsFor(courseId).started) setStarted(courseId, true);
  const learners = db()
    .select({ userId: courseMembers.userId, name: users.name })
    .from(courseMembers)
    .leftJoin(users, eq(users.id, courseMembers.userId))
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.role, 'learner')))
    .all();
  recordAudit({
    actor, ip: opts.ip, courseId, action: 'runpod.start_all', targetType: 'course', targetId: courseId,
    summary: `RunPod 실습을 모두 시작했어요 (교육생 ${learners.length}명)`, meta: { learners: learners.length },
  });
  const progress: StartAllProgress = { running: true, total: learners.length, done: 0, startedAt: Date.now(), results: [] };
  const job: StartAllJob = { progress, aborted: false, promise: Promise.resolve(progress) };
  const emit = () => {
    if (startAllJobs.get(courseId) === job) emitToRoom(seatsRoom(courseId), 'runpod:start_all', { courseId, ...progress });
  };
  const openOne = () => (userId: string) => openFor(courseId, { userId, actor, gate: false, origin, ip: opts.ip, idleFrom: opts.idleFrom });
  startAllJobs.set(courseId, job);
  job.promise = (async () => {
    emit();
    await mapLimit(learners, START_ALL_CONCURRENCY, async (l) => {
      let r: { result: StartAllResult; message?: string };
      if (job.aborted) r = { result: 'cancelled' };
      else if (liveRowOf(courseId, l.userId)?.status === 'running') r = { result: 'already_running' };
      else {
        r = await openOne()(l.userId).then(() => ({ result: 'started' as const }), resultOf);
        // 멈춘 옛 작업이 열던 것을 같이 기다렸다가 취소를 받았으면 한 번 더(이 작업은 멈추지 않았다)
        if (r.result === 'cancelled' && !job.aborted) r = await openOne()(l.userId).then(() => ({ result: 'started' as const }), resultOf);
      }
      progress.results.push({ userId: l.userId, userName: l.name ?? '', ...r });
      progress.done++;
      emit();
    });
    progress.running = false;
    emit();
    return progress;
  })();
  return job;
}

/** 강사 "모두 시작" — 바로 돌려주고(진행은 소켓·목록) 끝까지 기다리려면 promise */
export function startAllPods(viewer: Viewer, courseId: string, origin: unknown, opts: Opts = {}): { progress: StartAllProgress; promise: Promise<StartAllProgress> } {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  const job = startAllAs(viewer, courseId, origin, opts);
  return { progress: job.progress, promise: job.promise };
}

// ── 모두 정지 ────────────────────────────────────────────────────────────────

/** "모두 정지"(권한 확인 없음 — 예약이 부른다) */
export async function stopAllAs(actor: Viewer | 'system', courseId: string, opts: Opts = {}): Promise<{ stopped: number; pending: number }> {
  runpodSettingsFor(courseId);
  setStarted(courseId, false);
  const job = startAllJobs.get(courseId);
  if (job?.progress.running) job.aborted = true;
  // 끝난 모두 시작 결과 카드는 모두 정지와 함께 치운다 — 남겨 두면 다시 들어와도 '모두 시작 끝 n/n' 이 계속 보였다(2026-11-02 QA)
  else if (job) startAllJobs.delete(courseId);
  const rows = liveRows(courseId);
  recordAudit({
    actor, ip: opts.ip, courseId, action: 'runpod.stop_all', targetType: 'course', targetId: courseId,
    summary: `RunPod 실습을 모두 정지했어요 (${rows.length}개)`, meta: { pods: rows.length },
  });
  const results = await mapLimit(rows, 8, (r) => stopRow(r, 'stop_all', actor, opts));
  const stopped = results.filter(Boolean).length;
  return { stopped, pending: rows.length - stopped };
}

/** 강사 "모두 정지"(실습 방식을 바꾼 뒤에도 남은 파드를 끌 수 있게 방식은 보지 않는다) */
export async function stopAllPods(viewer: Viewer, courseId: string, opts: Opts = {}): Promise<{ stopped: number; pending: number }> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  return stopAllAs(viewer, courseId, opts);
}

// ── 자리 대시보드 ────────────────────────────────────────────────────────────

export interface CoursePods {
  /** 지금 실습 방식 — 교육생 PC 로 바꾼 뒤에도 남은 파드·볼륨을 보여 준다 */
  labBackend: 'client' | 'runpod';
  pods: StaffPod[];
  /** 교육생 네트워크 볼륨(과정에서 빠진 교육생 포함) — 보존 방식·실습 방식과 상관없이 */
  volumes: CourseVolume[];
  /** 이 과정으로 짐작한 기록에 없는 볼륨(맞추기가 찾음) */
  orphanVolumes: OrphanVolume[];
  /** 켜진 파드·볼륨이 있는데 RunPod 관리 키를 쓸 수 없음(없음·풀 수 없음) — 정리기가 끌 수 없다 */
  keyProblem: 'missing' | 'unreadable' | null;
  spentUsd: number;
  budgetUsd: number;
  maxPods: number;
  started: boolean;
  selfStart: boolean;
  /** 지금(또는 마지막) 모두 시작 진행 */
  startAll: StartAllProgress | null;
}

/** 켜진 파드·볼륨·과정 누적 추정 비용(강사·보조강사) — 실습 방식과 상관없이(교육생 PC 로 바꿔도 남은 RunPod 자원을 보고 끌 수 있게) */
export function listCoursePods(viewer: Viewer, courseId: string): CoursePods {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const s = runpodSettingsFor(courseId);
  const now = Date.now();
  const pods = liveRows(courseId).map((r) => toStaff(r, now));
  const { volumes, orphanVolumes } = courseVolumes(courseId);
  return {
    labBackend: s.labBackend,
    pods,
    volumes,
    orphanVolumes,
    keyProblem: pods.length || volumes.length || orphanVolumes.length ? runpodKeyProblem(courseId) : null,
    spentUsd: round2(courseSpentUsd(courseId, now)),
    budgetUsd: s.budgetUsd,
    maxPods: s.maxPods,
    started: s.started,
    selfStart: s.selfStart,
    startAll: startAllProgress(courseId),
  };
}

// ── 교육생 볼륨 지우기 ───────────────────────────────────────────────────────

export type VolumeDeleteResult = 'deleted' | 'in_use' | 'too_new' | 'failed';

/**
 * 교육생 네트워크 볼륨 지우기(강사만) — 보관된 작업이 사라진다. userId 하나 또는 'all'. 켜진 파드가 있는 교육생 것은 건너뛴다(in_use).
 * RunPod 삭제가 실패하면 기록을 남겨 다시 지울 수 있게(failed — 만든 지 5분이 안 돼 RunPod 가 거절하면 too_new). 감사 runpod.volume_delete.
 */
export async function deleteLearnerVolumes(viewer: Viewer, courseId: string, target: unknown, opts: Opts = {}): Promise<{ results: { userId: string; result: VolumeDeleteResult }[] }> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (target !== 'all' && (typeof target !== 'string' || !target)) throw new CourseError(400, 'Invalid user');
  const vols = db().select().from(runpodVolumes).where(target === 'all' ? eq(runpodVolumes.courseId, courseId) : and(eq(runpodVolumes.courseId, courseId), eq(runpodVolumes.userId, target as string))).all();
  if (!vols.length) return { results: [] };
  let key: string;
  try {
    key = storedRunpodKey(courseId);
  } catch (e) {
    throw runpodCourseError(e);
  }
  const api = runpodApi(key);
  const results = await mapLimit(vols, 4, async (v) => {
    const busy = db().select({ id: runpodPods.id }).from(runpodPods).where(and(eq(runpodPods.courseId, courseId), eq(runpodPods.userId, v.userId), isNull(runpodPods.stoppedAt))).get();
    if (busy) return { userId: v.userId, result: 'in_use' as const };
    try {
      await api.deleteVolume(v.volumeId);
    } catch (e) {
      log.warn('runpod volume delete failed', { courseId, userId: v.userId });
      if (e instanceof RunpodError && e.kind === 'conflict') return { userId: v.userId, result: 'too_new' as const };
      return { userId: v.userId, result: 'failed' as const };
    }
    db().delete(runpodVolumes).where(and(eq(runpodVolumes.courseId, courseId), eq(runpodVolumes.userId, v.userId))).run();
    recordAudit({
      actor: viewer, ip: opts.ip, courseId, action: 'runpod.volume_delete', targetType: 'user', targetId: v.userId,
      summary: `교육생 네트워크 볼륨을 지웠어요 (${v.dataCenterId}, ${v.sizeGb}GB)`, meta: { dataCenterId: v.dataCenterId, sizeGb: v.sizeGb },
    });
    return { userId: v.userId, result: 'deleted' as const };
  });
  return { results };
}

// ── 예약 적용(schedule.ts scheduleTick 이 부른다) ─────────────────────────────

export interface ScheduleWindowRef {
  key: string;
  start: number;
  end: number;
  prewarm: boolean;
}

/**
 * 예약 시작 적용. 미리 열기면 모두 시작(유휴 시계 = 수업 시작 시각), 아니면 실습 시작만. 실패하면 던진다(예약이 다음 주기에 다시).
 * 미리 열기인데 출처를 모르면(AXLAB_PUBLIC_URL·기억한 출처 없음) 시작만 하고 강사에게 알린다(성공으로 본다).
 */
export function applyScheduleStart(courseId: string, w: ScheduleWindowRef, labOrigin: string | null): void {
  if (w.prewarm) {
    const origin = publicUrl(process.env)?.origin ?? labOrigin;
    if (origin) startAllAs('system', courseId, origin, { idleFrom: w.start });
    else {
      startLabAs('system', courseId);
      alertStaff(courseId, { kind: 'schedule', action: 'prewarm_skipped', key: w.key });
      log.warn('runpod schedule prewarm skipped — no lab origin', { courseId });
    }
  } else startLabAs('system', courseId);
  recordAudit({
    actor: 'system', courseId, action: 'runpod.schedule_start', targetType: 'course', targetId: courseId,
    summary: w.prewarm ? '예약에 따라 실습 환경을 미리 모두 열어요' : '예약에 따라 실습을 시작했어요', meta: { key: w.key, prewarm: w.prewarm },
  });
  alertStaff(courseId, { kind: 'schedule', action: 'start', key: w.key, prewarm: w.prewarm, endAt: w.end });
  log.info('runpod schedule start', { courseId, key: w.key, prewarm: w.prewarm });
}

/** 예약 끝 적용 — 모두 정지 */
export async function applyScheduleStop(courseId: string, key: string): Promise<void> {
  recordAudit({ actor: 'system', courseId, action: 'runpod.schedule_stop', targetType: 'course', targetId: courseId, summary: '예약 시간이 끝나 실습을 모두 정지했어요', meta: { key } });
  alertStaff(courseId, { kind: 'schedule', action: 'stop', key });
  log.info('runpod schedule stop', { courseId, key });
  await stopAllAs('system', courseId);
}
