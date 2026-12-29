// RunPod 정리기 — 서버와 함께 켜지고 꺼진다(server.ts startRunpodReaper). 비용 폭주를 막는 마지막 줄.
// - reap(now) (30초마다): 유휴(lastActivityAt 이 idleMinutes 넘게 지남 — 처음 값 = 시작 시각, 활동은 Task 4 폴링이 touchActivity 로)·
//   최대 수명(maxHours) 넘은 파드 정지, 삭제가 안 된 stopping 행 다시 시도, 오래된 creating 행은 reconcile 로, 과정 예산 넘으면 강사 알림(새 파드는 openPod 가 막음).
//   예약(schedule.ts scheduleTick)도 같은 주기에.
// - reconcile() (시작할 때 한 번, 그 뒤 10분마다): 관리 키 계정마다 RunPod 의 axlab-<서버 id>- 파드 목록과 DB 를 맞춘다.
//   · 켜진 행인데 목록에 없음 → 파드별 조회(podStatus)로 한 번 더 확인해 404·TERMINATED 면 정지로 닫음(조회 실패면 그대로) · creating 행이 목록에 있음 → 붙임 / 없음(유예 지남) → 실패로 닫음
//   · 목록에 있는데 켜진 행이 없음(DB 가 잊은 파드 — 과정 삭제·옛 기록 등) → 고아: 지우고 강사 알림 · EXITED·ERROR → 지움
//   RunPod 호출이 실패하면 행을 그대로 둔다(다음 주기에 다시) — 파드를 잃어버리지 않는다.
//   켜진 파드가 있는데 키가 없거나 풀 수 없는 과정은 경고(warnKeyProblems — 로그·강사 알림·감사, 10분에 한 번).
//   · 네트워크 볼륨도 이름 접두사(axlab-<서버 id>-vol-)로 맞춘다 — 기록에 없는 볼륨은 붙이거나 적고(지우지 않음), 남은 볼륨은 강사·서버 관리자에게 하루 한 번 알린다(volumes.ts).
// - 정리기가 파드를 끄지 못하면(키·인증·연결) 강사 알림 stop_failed + 감사 runpod.stop_failed(과정마다 10분에 한 번).
import { RUNPOD_READY_LIMITS, runpodImageInfo } from '@/lib/runpod';
import { recordAudit } from '../audit';
import { idleExempt } from './activity';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db';
import { courseKeys, runpodPods } from '../db/schema';
import { log } from '../log';
import { runpodApi, type PodInfo } from './api';
import { runpodKeyProblem, storedRunpodKey } from './keys';
import {
  alertStaff, auditStop, budgetBlocked, budgetCleared, courseSpentUsd, CREATE_GRACE_MS, emitPod, isDeploying, liveRows, memberRole, openFor, podNamePrefix, podRow,
  rowIdFromName, stopRow, stopRowOutcome, userName, type PodRow, type StopReason,
} from './pods';
import { scheduleTick } from './schedule';
import { reconcileVolumes, volumeNotices } from './volumes';
import { runpodSettingsFor } from './settings';

export const REAP_INTERVAL_MS = 30_000;
export const RECONCILE_INTERVAL_MS = 10 * 60_000;
/** 막 만든 파드가 목록에 아직 안 보일 수 있는 시간 — 이보다 젊은 running 행은 "없음"으로 닫지 않는다 */
const LIST_LAG_MS = 60_000;

/** 유휴·최대 수명·재시도·예산(+예약). 끈 행 수 */
export async function reap(now = Date.now()): Promise<number> {
  let stopped = 0;
  let staleCreating = false;
  const byCourse = new Map<string, PodRow[]>();
  for (const r of liveRows()) byCourse.set(r.courseId, [...(byCourse.get(r.courseId) ?? []), r]);
  for (const [courseId, rows] of byCourse) {
    let s: ReturnType<typeof runpodSettingsFor>;
    try {
      s = runpodSettingsFor(courseId);
    } catch {
      continue;
    }
    for (const r of rows) {
      if (isDeploying(r.id)) continue;
      if (r.status === 'creating') {
        if (now - r.startedAt > CREATE_GRACE_MS) staleCreating = true;
        continue;
      }
      if (r.status === 'stopping') {
        if (await stopOrAlert(r, (r.stopReason as StopReason | null) ?? 'idle', now)) stopped++;
        continue;
      }
      if (r.status === 'running' && !r.readyAt && now - r.startedAt >= notReadyMs(r.image)) {
        if (await replaceNotReady(r, now)) stopped++;
        continue;
      }
      const reason = now - r.startedAt >= s.maxHours * 3_600_000 ? 'max_hours' : now - r.lastActivityAt >= s.idleMinutes * 60_000 && !idleExempt(r, now) ? 'idle' : null;
      if (reason && (await stopOrAlert(r, reason, now))) stopped++;
    }
  }
  // 예산: 켜진 파드가 있는 과정만 돈이 늘어난다
  for (const courseId of byCourse.keys()) {
    try {
      const s = runpodSettingsFor(courseId);
      const spent = courseSpentUsd(courseId, now);
      if (spent >= s.budgetUsd) budgetBlocked(courseId, spent, s.budgetUsd, 'system', now);
      else budgetCleared(courseId);
    } catch {
      // 과정이 사라짐
    }
  }
  if (staleCreating) await reconcile(now);
  try {
    await scheduleTick(now);
  } catch (e) {
    log.error('runpod schedule tick failed', { err: e });
  }
  return stopped;
}

/** 정리기가 파드를 끄지 못했을 때 같은 과정에 알림·감사를 다시 보내기 전 간격 */
export const STOP_FAILED_ALERT_MS = 10 * 60_000;
/** 키 문제(없음·풀 수 없음) 경고를 같은 과정에 다시 보내기 전 간격 */
export const KEY_WARN_MS = 10 * 60_000;
const limiter = (globalThis as unknown as { __axlabRunpodReaperAlerts?: { stopFailed: Map<string, number>; key: Map<string, number> } }).__axlabRunpodReaperAlerts ??= {
  stopFailed: new Map(),
  key: new Map(),
};
export function resetReaperAlertsForTests(): void {
  limiter.stopFailed.clear();
  limiter.key.clear();
}
const due = (m: Map<string, number>, k: string, now: number, every: number): boolean => {
  const last = m.get(k);
  if (last !== undefined && now - last < every) return false;
  m.set(k, now);
  return true;
};

/** 정리기 정지 — 끄지 못했으면(키·인증·연결) 강사 알림 stop_failed + 감사 runpod.stop_failed(과정마다 10분에 한 번). 껐으면 true */
async function stopOrAlert(r: PodRow, reason: StopReason, now: number): Promise<boolean> {
  const out = await stopRowOutcome(r, reason, 'system');
  if (out.failed) stopFailed(r, reason, now);
  return out.done;
}

function stopFailed(r: PodRow, reason: StopReason, now: number): void {
  if (!due(limiter.stopFailed, r.courseId, now, STOP_FAILED_ALERT_MS)) return;
  const keyProblem = runpodKeyProblem(r.courseId);
  recordAudit({
    actor: 'system', courseId: r.courseId, action: 'runpod.stop_failed', targetType: 'user', targetId: r.userId,
    summary: keyProblem ? 'RunPod 관리 키를 쓸 수 없어 실습 환경을 끄지 못했어요' : '실습 환경을 끄지 못해 다시 시도하고 있어요', meta: { reason, keyProblem },
  });
  alertStaff(r.courseId, { kind: 'stop_failed', userId: r.userId, reason, keyProblem });
  log.warn('runpod reaper stop failed — staff alerted', { courseId: r.courseId, rowId: r.id, reason, keyProblem });
}

/**
 * 켜진 파드가 있는데 RunPod 관리 키가 없거나 풀 수 없는 과정(AXLAB_SECRET·데이터 폴더 비밀이 바뀜 등) — 정리기가 끌 수 없어 비용이 계속 나간다.
 * 서버 시작·맞추기 때 부른다: 로그 경고 + 강사 알림 key_problem + 감사 runpod.key_problem(과정마다 10분에 한 번). 문제 있는 과정 id
 */
export function warnKeyProblems(now = Date.now()): string[] {
  const out: string[] = [];
  for (const courseId of new Set(liveRows().map((r) => r.courseId))) {
    const problem = runpodKeyProblem(courseId);
    if (!problem) continue;
    out.push(courseId);
    if (!due(limiter.key, courseId, now, KEY_WARN_MS)) continue;
    const pods = liveRows(courseId).length;
    log.warn('runpod: live pods but the course RunPod key is ' + problem + ' — pods cannot be stopped', { courseId, pods });
    recordAudit({
      actor: 'system', courseId, action: 'runpod.key_problem', targetType: 'course', targetId: courseId,
      summary: problem === 'missing' ? `RunPod 관리 키가 없어 켜진 실습 환경 ${pods}개를 끌 수 없어요` : `저장된 RunPod 관리 키를 읽을 수 없어 켜진 실습 환경 ${pods}개를 끌 수 없어요`,
      meta: { problem, pods },
    });
    alertStaff(courseId, { kind: 'key_problem', problem, pods });
  }
  return out;
}

/** 배포 뒤 이 시간 안에 준비되지 않으면 준비 감시가 끈다(GPU 이미지는 받는 데 더 걸린다) */
export const notReadyMs = (image: string) => RUNPOD_READY_LIMITS.notReadyMs[runpodImageInfo(image)?.flavor === 'gpu' ? 'gpu' : 'cpu'];

/** 준비 감시가 다시 연 것(시험이 기다린다) */
const replacing = new Set<Promise<unknown>>();
export async function replacementsIdleForTests(): Promise<void> {
  await Promise.all([...replacing]);
}

/**
 * 준비 감시(실파드 확인 2026-11-02 — RUNNING 인데 웹 서버가 몇 분째 404 인 파드가 있었다): 끄고(까닭 not_ready) 처음 연 것이면 같은 설정으로 한 번 다시 연다
 * (GPU 재고 순회 그대로 — 새 배포는 보통 다른 호스트). 다시 연 것도 준비되지 않으면 끄기만 — 학습 화면은 POD_NOT_READY, 강사 알림·감사.
 * 두 파드의 RunPod id·데이터센터(알 수 있으면)를 로그에 남긴다. 껐으면 true
 */
async function replaceNotReady(r: PodRow, now: number): Promise<boolean> {
  let dataCenterId: string | undefined;
  try {
    if (r.podId) dataCenterId = (await runpodApi(storedRunpodKey(r.courseId)).podStatus(r.podId))?.dataCenterId;
  } catch {
    // 위치 정보는 덤
  }
  const out = await stopRowOutcome(r, 'not_ready', 'system');
  if (!out.done) {
    if (out.failed) stopFailed(r, 'not_ready', now);
    return false;
  }
  // 이 호출이 끈 것만 다시 연다 — podStatus 를 기다리는 사이 본인·staff·모두 정지·명단 빼기가 먼저 껐으면 그대로 둔다
  if (!out.initiated) return true;
  const meta = { courseId: r.courseId, rowId: r.id, podId: r.podId, dataCenterId: dataCenterId ?? null, attempt: r.attempt, waitedSec: Math.round((now - r.startedAt) / 1000) };
  if (r.attempt >= 1 || !r.labOrigin || !mayReopen(r)) {
    log.warn('runpod pod not ready — stopped (no more retries)', meta);
    giveUp(r);
    return true;
  }
  log.warn('runpod pod not ready — stopped, opening a replacement', meta);
  // 행은 이 호출의 동기 구간에서 생긴다(openPodOnce — 첫 await 전에 insert) — 학습 화면이 그 사이 "준비되지 않았어요"를 보지 않는다
  const p = openFor(r.courseId, { userId: r.userId, actor: 'system', gate: false, origin: r.labOrigin, attempt: 1 })
    .then((pod) => {
      const row = podRow(pod.id);
      log.info('runpod replacement opened', { courseId: r.courseId, rowId: pod.id, podId: row?.podId ?? null, previousPodId: r.podId });
    })
    .catch((e) => {
      log.warn('runpod replacement failed', { courseId: r.courseId, previousRowId: r.id, err: e instanceof Error ? e.message : 'error' });
      giveUp(r);
    })
    .finally(() => replacing.delete(p));
  replacing.add(p);
  return true;
}

/** 다시 열어도 되나 — 아직 과정 소속이고, 실습이 시작됐거나 교육생이 직접 열 수 있다 */
function mayReopen(r: PodRow): boolean {
  if (!memberRole(r.courseId, r.userId)) return false;
  try {
    const s = runpodSettingsFor(r.courseId);
    return s.labBackend === 'runpod' && (s.started || s.selfStart);
  } catch {
    return false;
  }
}

function giveUp(r: PodRow): void {
  recordAudit({
    actor: 'system', courseId: r.courseId, action: 'runpod.pod_not_ready', targetType: 'user', targetId: r.userId,
    summary: '실습 환경이 준비되지 않아 껐어요', meta: { attempt: r.attempt },
  });
  alertStaff(r.courseId, { kind: 'not_ready', userId: r.userId, userName: userName(r.userId) });
}

const GONE = new Set(['TERMINATED']);

/** DB ↔ RunPod 목록 맞추기(관리 키 계정마다 한 번). 고아로 지운 파드 수 */
export async function reconcile(now = Date.now(), opts: { startup?: boolean } = {}): Promise<{ orphans: number; closed: number }> {
  const prefix = podNamePrefix();
  warnKeyProblems(now);
  // 계정마다 키 하나(같은 계정 키를 여러 과정이 쓰면 한 번만 묻는다). 키를 풀 수 없는 과정은 건너뛴다
  const keyRows = getDb().select({ courseId: courseKeys.courseId, accountId: courseKeys.accountId }).from(courseKeys).where(eq(courseKeys.provider, 'runpod')).all();
  const groups = new Map<string, { key: string; courses: Set<string> }>();
  for (const k of keyRows) {
    let key: string;
    try {
      key = storedRunpodKey(k.courseId);
    } catch {
      log.warn('runpod reconcile: key unreadable — course skipped', { courseId: k.courseId });
      continue;
    }
    const g = k.accountId ?? `course:${k.courseId}`;
    const ent = groups.get(g) ?? { key, courses: new Set<string>() };
    ent.courses.add(k.courseId);
    groups.set(g, ent);
  }
  let orphans = 0;
  let closed = 0;
  const seenPods = new Set<string>();
  for (const { key, courses } of groups.values()) {
    const api = runpodApi(key);
    let pods: PodInfo[];
    try {
      pods = await api.listPods(prefix);
    } catch {
      log.warn('runpod reconcile: list failed — will retry', { courses: courses.size });
      continue;
    }
    const byId = new Map(pods.map((p) => [p.id, p]));
    const byName = new Map(pods.map((p) => [p.name, p]));
    // 이 계정 과정의 켜진 행
    for (const r of liveRows().filter((x) => courses.has(x.courseId))) {
      if (isDeploying(r.id)) {
        const p = byName.get(r.name);
        if (p) seenPods.add(p.id);
        continue;
      }
      let p = (r.podId && byId.get(r.podId)) || byName.get(r.name);
      if (p) seenPods.add(p.id);
      if (!p || GONE.has(p.status)) {
        if (r.status === 'creating' && now - r.startedAt <= CREATE_GRACE_MS) continue;
        if (r.status === 'running' && now - r.startedAt < LIST_LAG_MS) continue;
        if (!p && r.podId) {
          // 목록이 모든 파드를 준다는 보장이 없다(페이지·잘림) — 닫기 전에 파드 하나를 직접 묻는다(404·TERMINATED 만 사라짐)
          let one: PodInfo | null;
          try {
            one = await api.podStatus(r.podId);
          } catch {
            log.warn('runpod reconcile: pod status check failed — kept', { courseId: r.courseId, rowId: r.id });
            continue;
          }
          if (one && !GONE.has(one.status)) {
            p = one;
            seenPods.add(one.id);
          }
        }
      }
      if (!p || GONE.has(p.status)) {
        // 비용은 마지막으로 켜져 있는 것을 본 시각까지(서버가 꺼져 있던 동안 사라졌으면 그 사이를 세지 않는다)
        const until = r.status === 'creating' ? now : Math.min(now, Math.max(r.startedAt, r.lastSeenAt ?? r.startedAt));
        getDb().update(runpodPods).set({ status: r.status === 'creating' ? 'failed' : 'stopped', stoppedAt: until }).where(eq(runpodPods.id, r.id)).run();
        if (r.status === 'running') auditStop({ ...r, stoppedAt: until }, 'gone', 'system');
        emitPod(r.id);
        closed++;
        log.info('runpod reconcile: pod gone — row closed', { courseId: r.courseId, rowId: r.id, was: r.status });
        continue;
      }
      getDb().update(runpodPods).set({ lastSeenAt: now }).where(eq(runpodPods.id, r.id)).run();
      if (r.status === 'creating') {
        // 배포 결과를 몰랐던 행 — 파드가 있으니 붙인다(정리기가 유휴·수명으로 관리). 정지를 받은 행(stopping)은 붙이지 않고 끈다
        getDb().update(runpodPods).set({ podId: p.id, status: 'running', costPerHr: p.costPerHr, lastSeenAt: now }).where(and(eq(runpodPods.id, r.id), eq(runpodPods.status, 'creating'))).run();
        emitPod(r.id);
        log.info('runpod reconcile: adopted pod', { courseId: r.courseId, rowId: r.id });
      } else if (r.status === 'stopping') {
        if (!r.podId) getDb().update(runpodPods).set({ podId: p.id, costPerHr: p.costPerHr }).where(eq(runpodPods.id, r.id)).run();
        await stopRow(podRow(r.id)!, 'idle', 'system');
      } else if (p.status === 'EXITED' || p.status === 'ERROR') {
        await stopRow(podRow(r.id)!, 'exited', 'system');
      }
    }
    // 고아: 이 서버 이름인데 켜진 행이 없는 파드
    for (const p of pods) {
      if (seenPods.has(p.id) || GONE.has(p.status)) continue;
      const rowId = rowIdFromName(p.name);
      const row = (rowId ? podRow(rowId) : undefined) ?? getDb().select().from(runpodPods).where(eq(runpodPods.podId, p.id)).get();
      if (row && row.stoppedAt === null) continue; // 다른 계정 묶음에서 다룬다
      try {
        await api.terminatePod(p.id);
        orphans++;
        log.warn('runpod reconcile: orphan pod terminated', { courseId: row?.courseId ?? null, name: p.name });
        if (row) alertStaff(row.courseId, { kind: 'orphan', userId: row.userId });
      } catch {
        log.warn('runpod reconcile: orphan terminate failed — will retry', { name: p.name });
      }
    }
    // 네트워크 볼륨: 기록에 없는 이 서버 볼륨을 붙이거나 적는다(지우지 않는다 — volumes.ts)
    await reconcileVolumes(api, [...courses], now);
  }
  try {
    volumeNotices(now, opts);
  } catch (e) {
    log.error('runpod volume notices failed', { err: e });
  }
  return { orphans, closed };
}

/** 서버 시작 때: reconcile 한 번 + 주기(reap 30초, reconcile 10분). 돌려주는 함수로 멈춘다. 주기가 겹치면 건너뛴다 */
export function startRunpodReaper(): () => void {
  let busy = false;
  const guard = (name: string, fn: () => Promise<unknown>) => async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      log.error(`runpod ${name} failed`, { err: e });
    } finally {
      busy = false;
    }
  };
  const doReconcile = guard('reconcile', () => reconcile());
  const doFirstReconcile = guard('reconcile', () => reconcile(Date.now(), { startup: true }));
  const doReap = guard('reap', () => reap());
  void doFirstReconcile();
  const t1 = setInterval(doReap, REAP_INTERVAL_MS);
  const t2 = setInterval(doReconcile, RECONCILE_INTERVAL_MS);
  t1.unref();
  t2.unref();
  return () => {
    clearInterval(t1);
    clearInterval(t2);
  };
}
