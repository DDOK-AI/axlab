// 교육생 네트워크 볼륨이 보이지 않게 남아 돈을 쓰지 않게(최종 리뷰 I1) — 볼륨은 강사가 지우기 전까지 남고 저장 비용이 계속 나온다.
// - 맞추기(reconcileVolumes — reaper.ts reconcile 이 계정마다 부른다): RunPod 의 axlab-<서버 id>-vol-… 볼륨 목록을 DB 와 맞춘다.
//   · runpod_volumes 가 모르는 볼륨인데 이름이 그 계정 과정의 교육생(파드를 연 적 있는 사람·명단)과 맞고 그 교육생 기록이 없으면 → 붙인다
//     (볼륨 만들기 응답을 못 받은 경우 — 다음 열기가 같은 볼륨을 쓴다)
//   · 그 밖(주인을 모름·같은 교육생의 두 번째 볼륨) → runpod_orphan_volumes 에 적는다. 저절로 지우지 않는다.
//   · 목록에서 사라진 기록 없는 볼륨 줄은 지운다. 목록이 실패하면 아무것도 바꾸지 않는다.
// - 알림(volumeNotices — 맞추기 끝에, 서버 시작 때는 요약 로그도): 과정에서 빠진 교육생의 볼륨·그 과정으로 짐작한 기록 없는 볼륨이 있으면
//   강사 알림 volume_orphan + 감사 runpod.volume_orphan_notice(과정마다 하루 한 번 — 감사 기록으로 재시작 뒤에도),
//   과정을 모르는 볼륨은 서버 감사(과정 없음)·로그 — 서버 관리자 화면(/admin)에서 본다.
// - 목록(courseVolumes — 자리 대시보드 "실습 볼륨"): 교육생마다(과정에서 빠진 사람 표시) + 그 과정으로 짐작한 기록 없는 볼륨.
// - 기록 없는 볼륨 지우기(deleteOrphanVolume): 그 과정 강사(과정을 짐작한 것) · 서버 관리자(모두). 본 키의 과정 키로 지운다.
import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { isServerOwner, recordAudit } from '../audit';
import { CourseError, requireCourseRole } from '../courses';
import { getDb } from '../db';
import { auditEvents, courseMembers, courses, runpodOrphanVolumes, runpodPods, runpodVolumes, users } from '../db/schema';
import { log } from '../log';
import type { Viewer } from '../viewer';
import { runpodApi, type RunpodApi } from './api';
import { runpodCourseError, storedRunpodKey } from './keys';
import { alertStaff, userName, volumeName, volumeNamePrefix } from './pods';

const db = () => getDb();
/** 같은 과정에 남은 볼륨 알림을 다시 보내기 전 간격(하루 — 맞추기 10분 주기마다 보지만 알림은 하루 한 번) */
export const VOLUME_NOTICE_MS = 24 * 3_600_000;

/** 계정 하나(courses = 그 키를 쓰는 과정, keyCourseId = 목록을 물은 키의 과정)의 볼륨 맞추기. 목록 실패면 null */
export async function reconcileVolumes(api: RunpodApi, courseIds: string[], now = Date.now()): Promise<{ adopted: number; orphans: number } | null> {
  if (!courseIds.length) return { adopted: 0, orphans: 0 };
  let list: Awaited<ReturnType<RunpodApi['listVolumes']>>;
  try {
    list = await api.listVolumes(volumeNamePrefix());
  } catch {
    log.warn('runpod reconcile: volume list failed — will retry', { courses: courseIds.length });
    return null;
  }
  const known = new Set(db().select({ id: runpodVolumes.volumeId }).from(runpodVolumes).all().map((r) => r.id));
  // 이름 → (과정, 교육생): 파드를 연 적 있는 사람(볼륨은 열기에서만 생긴다)·지금 명단
  const owners = new Map<string, { courseId: string; userId: string }>();
  for (const courseId of courseIds) {
    const ids = new Set([
      ...db().selectDistinct({ u: runpodPods.userId }).from(runpodPods).where(eq(runpodPods.courseId, courseId)).all().map((r) => r.u),
      ...db().select({ u: courseMembers.userId }).from(courseMembers).where(eq(courseMembers.courseId, courseId)).all().map((r) => r.u),
    ]);
    for (const userId of ids) owners.set(volumeName(courseId, userId), { courseId, userId });
  }
  let adopted = 0;
  let orphans = 0;
  const seen = new Set<string>();
  for (const v of list) {
    seen.add(v.id);
    if (known.has(v.id)) continue;
    const owner = owners.get(v.name);
    if (owner && !db().select({ id: runpodVolumes.volumeId }).from(runpodVolumes).where(and(eq(runpodVolumes.courseId, owner.courseId), eq(runpodVolumes.userId, owner.userId))).get()) {
      db().insert(runpodVolumes).values({ ...owner, volumeId: v.id, dataCenterId: v.dataCenterId, sizeGb: v.sizeGb, createdAt: now }).run();
      db().delete(runpodOrphanVolumes).where(eq(runpodOrphanVolumes.volumeId, v.id)).run();
      known.add(v.id);
      adopted++;
      log.warn('runpod reconcile: untracked learner volume adopted', { courseId: owner.courseId, userId: owner.userId });
      recordAudit({
        actor: 'system', courseId: owner.courseId, action: 'runpod.volume_create', targetType: 'user', targetId: owner.userId,
        summary: `기록에 없던 교육생 네트워크 볼륨을 찾아 기록했어요 (${v.dataCenterId}, ${v.sizeGb}GB)`, meta: { dataCenterId: v.dataCenterId, sizeGb: v.sizeGb, adopted: true },
      });
      continue;
    }
    orphans++;
    const row = {
      volumeId: v.id, name: v.name, dataCenterId: v.dataCenterId, sizeGb: v.sizeGb, courseId: owner?.courseId ?? null, userId: owner?.userId ?? null,
      keyCourseId: owner?.courseId ?? courseIds[0], firstSeenAt: now, lastSeenAt: now,
    };
    const { firstSeenAt: _f, ...upd } = row;
    void _f;
    const isNew = !db().select({ id: runpodOrphanVolumes.volumeId }).from(runpodOrphanVolumes).where(eq(runpodOrphanVolumes.volumeId, v.id)).get();
    db().insert(runpodOrphanVolumes).values(row).onConflictDoUpdate({ target: runpodOrphanVolumes.volumeId, set: upd }).run();
    if (isNew) log.warn('runpod reconcile: untracked volume found (not deleted)', { courseId: row.courseId, name: v.name });
  }
  // 이 계정에서 본 기록 없는 볼륨 중 목록에서 사라진 것(RunPod 콘솔에서 지움 등)
  for (const o of db().select().from(runpodOrphanVolumes).where(inArray(runpodOrphanVolumes.keyCourseId, courseIds)).all()) {
    if (!seen.has(o.volumeId)) db().delete(runpodOrphanVolumes).where(eq(runpodOrphanVolumes.volumeId, o.volumeId)).run();
  }
  return { adopted, orphans };
}

const memberIds = (courseId: string) => new Set(db().select({ u: courseMembers.userId }).from(courseMembers).where(eq(courseMembers.courseId, courseId)).all().map((r) => r.u));
const courseExists = (courseId: string) => !!db().select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get();

/** 과정마다 "남은 볼륨" 수 — 과정에서 빠진 교육생의 볼륨 + 그 과정으로 짐작한 기록 없는 볼륨 */
function leftoverCounts(): { byCourse: Map<string, { removed: number; untracked: number }>; unknown: number } {
  const byCourse = new Map<string, { removed: number; untracked: number }>();
  const bump = (c: string, k: 'removed' | 'untracked') => {
    const e = byCourse.get(c) ?? { removed: 0, untracked: 0 };
    e[k]++;
    byCourse.set(c, e);
  };
  const members = new Map<string, Set<string>>();
  for (const v of db().select({ c: runpodVolumes.courseId, u: runpodVolumes.userId }).from(runpodVolumes).all()) {
    if (!members.has(v.c)) members.set(v.c, memberIds(v.c));
    if (!members.get(v.c)!.has(v.u)) bump(v.c, 'removed');
  }
  let unknown = 0;
  for (const o of db().select({ c: runpodOrphanVolumes.courseId }).from(runpodOrphanVolumes).all()) {
    if (o.c && courseExists(o.c)) bump(o.c, 'untracked');
    else unknown++;
  }
  return { byCourse, unknown };
}

/** 마지막 알림(감사 runpod.volume_orphan_notice)이 하루 안에 있었나 — 재시작해도 하루 한 번 */
function noticedRecently(courseId: string | null, now: number): boolean {
  return !!db()
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, 'runpod.volume_orphan_notice'), courseId ? eq(auditEvents.courseId, courseId) : isNull(auditEvents.courseId), gte(auditEvents.at, now - VOLUME_NOTICE_MS)))
    .orderBy(desc(auditEvents.at))
    .get();
}

/** 남은 볼륨 알림(맞추기 끝에 부른다). startup 이면 수를 늘 로그에. 알림을 보낸 과정 id(과정 없는 것은 'server') */
export function volumeNotices(now = Date.now(), opts: { startup?: boolean } = {}): string[] {
  const { byCourse, unknown } = leftoverCounts();
  if (opts.startup && (byCourse.size || unknown)) {
    const removed = [...byCourse.values()].reduce((s, e) => s + e.removed, 0);
    const untracked = [...byCourse.values()].reduce((s, e) => s + e.untracked, 0);
    console.warn(`[경고] RunPod 네트워크 볼륨이 남아 저장 비용이 나오고 있어요 — 과정에서 빠진 교육생 ${removed}개 · 기록에 없는 볼륨 ${untracked + unknown}개(과정을 모름 ${unknown}개). 자리 탭 "실습 볼륨"·/admin 에서 확인하세요`);
  }
  const sent: string[] = [];
  for (const [courseId, e] of byCourse) {
    if (noticedRecently(courseId, now)) continue;
    const count = e.removed + e.untracked;
    recordAudit({
      actor: 'system', courseId, action: 'runpod.volume_orphan_notice', targetType: 'course', targetId: courseId,
      summary: `보관 중인 네트워크 볼륨 중 과정에서 빠진 교육생 ${e.removed}개 · 기록에 없는 볼륨 ${e.untracked}개가 남아 있어요`, meta: e,
    });
    alertStaff(courseId, { kind: 'volume_orphan', count, ...e });
    log.warn('runpod: leftover volumes — instructors notified', { courseId, ...e });
    sent.push(courseId);
  }
  if (unknown && !noticedRecently(null, now)) {
    recordAudit({
      actor: 'system', action: 'runpod.volume_orphan_notice', targetType: 'server',
      summary: `과정을 알 수 없는 RunPod 네트워크 볼륨 ${unknown}개가 남아 있어요 — 서버 관리 화면에서 확인해 주세요`, meta: { unknown },
    });
    log.warn('runpod: untracked volumes with unknown course', { unknown });
    sent.push('server');
  }
  return sent;
}

// ── 목록 · 지우기 ─────────────────────────────────────────────────────────────

export interface CourseVolume {
  userId: string;
  userName: string;
  /** 지금 과정 명단에 있음 — 아니면 "과정에서 빠진 교육생" */
  member: boolean;
  dataCenterId: string;
  sizeGb: number;
  createdAt: number;
  /** 켜진 파드가 있어 지금은 지울 수 없음 */
  inUse: boolean;
}

export interface OrphanVolume {
  volumeId: string;
  name: string;
  dataCenterId: string;
  sizeGb: number;
  courseId: string | null;
  courseName: string | null;
  userId: string | null;
  userName: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
}

const toOrphan = (o: typeof runpodOrphanVolumes.$inferSelect): OrphanVolume => ({
  volumeId: o.volumeId, name: o.name, dataCenterId: o.dataCenterId, sizeGb: o.sizeGb, courseId: o.courseId,
  courseName: o.courseId ? (db().select({ n: courses.name }).from(courses).where(eq(courses.id, o.courseId)).get()?.n ?? null) : null,
  userId: o.userId, userName: o.userId ? (db().select({ n: users.name }).from(users).where(eq(users.id, o.userId)).get()?.n ?? null) : null,
  firstSeenAt: o.firstSeenAt, lastSeenAt: o.lastSeenAt,
});

/** 과정 볼륨(권한 확인 없음 — 자리 대시보드 목록이 부른다) */
export function courseVolumes(courseId: string): { volumes: CourseVolume[]; orphanVolumes: OrphanVolume[] } {
  const members = memberIds(courseId);
  const busy = new Set(db().select({ u: runpodPods.userId }).from(runpodPods).where(and(eq(runpodPods.courseId, courseId), isNull(runpodPods.stoppedAt))).all().map((r) => r.u));
  const volumes = db().select().from(runpodVolumes).where(eq(runpodVolumes.courseId, courseId)).all()
    .map((v) => ({ userId: v.userId, userName: userName(v.userId), member: members.has(v.userId), dataCenterId: v.dataCenterId, sizeGb: v.sizeGb, createdAt: v.createdAt, inUse: busy.has(v.userId) }))
    .sort((a, b) => Number(a.member) - Number(b.member) || a.userName.localeCompare(b.userName));
  const orphanVolumes = db().select().from(runpodOrphanVolumes).where(eq(runpodOrphanVolumes.courseId, courseId)).all().map(toOrphan);
  return { volumes, orphanVolumes };
}

/** 서버 관리자 — 기록에 없는 볼륨 모두(과정을 짐작한 것 포함) */
export function listOrphanVolumes(viewer: Viewer): OrphanVolume[] {
  if (viewer.kind !== 'account' || !isServerOwner(viewer.userId)) throw new CourseError(403, 'Forbidden');
  return db().select().from(runpodOrphanVolumes).all().map(toOrphan).sort((a, b) => a.firstSeenAt - b.firstSeenAt);
}

/**
 * 기록에 없는 볼륨 지우기 — 서버 관리자는 무엇이든, 강사는 courseId 를 주고 그 과정으로 짐작한 것만. 그 볼륨을 본 키(keyCourseId)로 RunPod 에서 지운다.
 * 감사 runpod.volume_delete(과정을 모르면 과정 없음).
 */
export async function deleteOrphanVolume(viewer: Viewer, volumeId: unknown, opts: { courseId?: string; ip?: string } = {}): Promise<{ deleted: true }> {
  if (typeof volumeId !== 'string' || !volumeId) throw new CourseError(400, 'Invalid volume');
  if (opts.courseId) requireCourseRole(opts.courseId, viewer.userId, ['instructor']);
  else if (viewer.kind !== 'account' || !isServerOwner(viewer.userId)) throw new CourseError(403, 'Forbidden');
  const o = db().select().from(runpodOrphanVolumes).where(eq(runpodOrphanVolumes.volumeId, volumeId)).get();
  if (!o || (opts.courseId && o.courseId !== opts.courseId)) throw new CourseError(404, 'Volume not found');
  let key: string;
  try {
    key = storedRunpodKey(o.keyCourseId);
  } catch (e) {
    throw runpodCourseError(e);
  }
  try {
    await runpodApi(key).deleteVolume(o.volumeId);
  } catch (e) {
    throw runpodCourseError(e);
  }
  db().delete(runpodOrphanVolumes).where(eq(runpodOrphanVolumes.volumeId, o.volumeId)).run();
  recordAudit({
    actor: viewer, ip: opts.ip, courseId: o.courseId ?? undefined, action: 'runpod.volume_delete', targetType: o.userId ? 'user' : 'volume', targetId: o.userId ?? o.volumeId,
    summary: `기록에 없는 네트워크 볼륨을 지웠어요 (${o.dataCenterId}, ${o.sizeGb}GB)`, meta: { dataCenterId: o.dataCenterId, sizeGb: o.sizeGb, untracked: true },
  });
  return { deleted: true };
}
