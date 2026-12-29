// 과정 RunPod 관리 키(course_keys provider 'runpod'). 권한: 저장·확인·삭제는 강사만, 상태(마지막 4자리)는 강사·보조강사.
// 저장 전에 계정 조회(GET /account)로 확인한다. 암호문만 저장(AAD = courseId:runpod:management) — 응답·로그·감사에는 키가 없다.
import { and, eq, isNull } from 'drizzle-orm';
import { recordAudit } from '../audit';
import { CourseError, requireCourseRole } from '../courses';
import { getDb } from '../db';
import { courseKeys, courses, runpodPods } from '../db/schema';
import { open, seal } from '../secrets';
import type { Viewer } from '../viewer';
import { RunpodError, runpodApi } from './api';

export const NO_RUNPOD_KEY = 'RunPod 관리 키를 먼저 저장해 주세요';
export const BAD_RUNPOD_KEY = 'RunPod 가 이 키를 받아 주지 않았어요. API 키가 맞는지 확인해 주세요';
export const UNREADABLE_RUNPOD_KEY = '저장된 RunPod 관리 키를 읽을 수 없어요. 다시 저장해 주세요';
export const RUNPOD_UNREACHABLE = 'RunPod 에 연결하지 못했어요. 잠시 후 다시 시도해 주세요';
export const RUNPOD_FAILED = 'RunPod 가 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요';
export const RUNPOD_CONFLICT = 'RunPod 가 아직 받아 주지 않아요. 방금 만든 볼륨은 5분이 지나야 지울 수 있어요 — 잠시 뒤 다시 시도해 주세요';
export const PODS_STILL_RUNNING = '켜진 실습 환경이 있어서 키를 지울 수 없어요. 자리 대시보드에서 "모두 정지"로 실습 환경을 모두 끈 뒤 다시 지워 주세요';
export const OTHER_ACCOUNT_WHILE_RUNNING =
  '켜진 실습 환경이 있는 동안에는 다른 RunPod 계정의 키로 바꿀 수 없어요. 지금 파드는 원래 계정에 있어서 새 키로는 끌 수 없어요. 자리 대시보드에서 "모두 정지"로 모두 끈 뒤 바꿔 주세요';

const KEY_RE = /^[A-Za-z0-9_-]{16,256}$/;
type Opts = { ip?: string };

export interface RunpodKeyState {
  hasKey: boolean;
  last4: string;
  savedAt: number | null;
  unreadable: boolean;
}

const where = (courseId: string) => and(eq(courseKeys.courseId, courseId), eq(courseKeys.provider, 'runpod'));
const keyRow = (courseId: string) => getDb().select().from(courseKeys).where(where(courseId)).get();

function requireCourse(courseId: string) {
  if (!getDb().select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get()) throw new CourseError(404, 'Course not found');
}

function checkKeyShape(key: unknown): string {
  const k = typeof key === 'string' ? key.trim() : '';
  if (!KEY_RE.test(k)) throw new CourseError(400, 'Invalid key');
  return k;
}

/** RunPod 오류 → 화면 문구(키·응답 본문 없음). 키 확인 단계의 auth 는 400(입력이 틀림), 저장된 키로 하는 일의 auth 는 409 */
export function runpodCourseError(e: unknown, authStatus: 400 | 409 = 409): CourseError {
  if (e instanceof CourseError) return e;
  if (e instanceof RunpodError) {
    if (e.kind === 'auth') return new CourseError(authStatus, BAD_RUNPOD_KEY);
    if (e.kind === 'conflict') return new CourseError(409, RUNPOD_CONFLICT);
    return new CourseError(502, e.kind === 'transient' ? RUNPOD_UNREACHABLE : RUNPOD_FAILED);
  }
  throw e;
}

/** 저장된 키(평문, 서버 안에서만 — 권한 확인 없음, 파드 수명·목록 조회용). 없거나 풀 수 없으면 409 */
export function storedRunpodKey(courseId: string): string {
  const r = keyRow(courseId);
  if (!r) throw new CourseError(409, NO_RUNPOD_KEY);
  const k = open(courseId, 'runpod', 'management', r.keyEnc);
  if (k === null) throw new CourseError(409, UNREADABLE_RUNPOD_KEY);
  return k;
}

/** 저장된 키를 쓸 수 없는 까닭(권한 확인 없음) — 없음 'missing' · 풀 수 없음 'unreadable' · 문제 없으면 null */
export function runpodKeyProblem(courseId: string): 'missing' | 'unreadable' | null {
  const r = keyRow(courseId);
  if (!r) return 'missing';
  return open(courseId, 'runpod', 'management', r.keyEnc) === null ? 'unreadable' : null;
}

export function getRunpodKeyState(viewer: Viewer, courseId: string): RunpodKeyState {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const r = keyRow(courseId);
  if (!r) return { hasKey: false, last4: '', savedAt: null, unreadable: false };
  return { hasKey: true, last4: r.last4, savedAt: r.savedAt, unreadable: open(courseId, 'runpod', 'management', r.keyEnc) === null };
}

/** 키 확인 — 키가 속한 계정 id */
async function verify(key: string): Promise<string> {
  try {
    return (await runpodApi(key).account()).id;
  } catch (e) {
    throw runpodCourseError(e, 400);
  }
}

const hasLivePods = (courseId: string) =>
  !!getDb().select({ id: runpodPods.id }).from(runpodPods).where(and(eq(runpodPods.courseId, courseId), isNull(runpodPods.stoppedAt))).get();

/** 연결 시험(GET /account) — 저장하지 않음. key 가 없으면 저장된 키 */
export async function testRunpodKey(viewer: Viewer, courseId: string, key?: unknown): Promise<{ ok: true }> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  requireCourse(courseId);
  await verify(key === undefined ? storedRunpodKey(courseId) : checkKeyShape(key));
  return { ok: true };
}

export async function saveRunpodKey(viewer: Viewer, courseId: string, key: unknown, opts: Opts = {}): Promise<RunpodKeyState> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  requireCourse(courseId);
  const k = checkKeyShape(key);
  const accountId = await verify(k);
  // 켜진 파드는 저장된 키의 계정에 있다 — 다른 계정 키로 바꾸면 정리기가 그 파드를 끌 수 없다(계정을 모르는 옛 행도 막는다)
  const prev = keyRow(courseId);
  if (prev && prev.accountId !== accountId && hasLivePods(courseId)) throw new CourseError(409, OTHER_ACCOUNT_WHILE_RUNNING);
  const row = { courseId, provider: 'runpod' as const, keyEnc: seal(courseId, 'runpod', 'management', k), last4: k.slice(-4), savedAt: Date.now(), accountId };
  getDb().insert(courseKeys).values(row).onConflictDoUpdate({ target: [courseKeys.courseId, courseKeys.provider], set: row }).run();
  recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'keys.runpod_saved', targetType: 'course', targetId: courseId, summary: 'RunPod 관리 키를 저장했어요' });
  return getRunpodKeyState(viewer, courseId);
}

/** 켜진 파드가 있으면 지우지 않는다 — 키가 없으면 정리기가 파드를 끌 수 없어 비용이 계속 나간다 */
export function removeRunpodKey(viewer: Viewer, courseId: string, opts: Opts = {}): void {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (hasLivePods(courseId)) throw new CourseError(409, PODS_STILL_RUNNING);
  const r = getDb().delete(courseKeys).where(where(courseId)).run();
  if (r.changes) recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'keys.runpod_removed', targetType: 'course', targetId: courseId, summary: 'RunPod 관리 키를 삭제했어요' });
}
