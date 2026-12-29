// 교육생 RunPod 파드 수명(spec "파드 수명"·"iframe 허용"). 정리기(유휴·최대 수명·예산·고아)는 ./reaper.ts, 과정 단위(실습 시작·모두 시작·모두 정지·목록·볼륨 지우기)는 ./bulk.ts.
// - 열기(openPod): 과정 소속 본인만. 교육생은 강사 "실습 시작"(started) 또는 "교육생이 직접 열기"(selfStart)일 때만(강사·보조강사는 준비용으로 언제든).
//   순서: 이미 켜진 파드 → 그대로 · 예산(추정 누적 ≥ 한도 → 거부 + 강사 알림) · 동시 수 · 키 → 행 먼저 기록(creating — 자리 차지·고아 탐지) →
//   볼륨 확보(보존 volume: 교육생마다 하나, 첫 열기에 만들고 그 데이터센터에만 파드) → 자료 주소(delivery.ts) → env 조립 → 배포
//   (GPU 는 설정 순서대로 재고 시도, 재고 없음이면 다음) → running.
//   env: 과정 환경 변수 + 학습자 키 + WS_* + LMS_ORIGIN/CS_TRUSTED_ORIGINS(교육생이 연 AXLAB 출처 — AXLAB_PUBLIC_URL 이 있으면 그것).
//   토큰·비밀번호(JUPYTER_TOKEN·PASSWORD)는 넣지 않는다(사용자 결정 2026-11-02 — 파드 주소를 실습 칸에 직접, 주소가 새도 상관없음).
// - 같은 사람이 동시에 두 번 열면 같은 요청을 기다린다(한 파드). 배포가 시간 초과·연결 오류면 파드가 생겼을 수 있어 행을 creating 으로 남긴다
//   — 정리기가 이름(axlab-<서버 id>-<행 id>)으로 RunPod 목록에서 찾아 붙이거나 실패로 닫는다.
// - 정지 = 파드 삭제. 먼저 행을 stopping 으로(배포 중이어도 — 배포가 끝나면 바로 끈다, 결과를 모르면 정리기가 이름으로 찾아 끈다).
//   RunPod 가 삭제를 확인하기 전까지 행은 켜진 채(stopping)로 남고 정리기가 다시 시도한다 — 파드를 잃어버리지 않는다.
//   명단에서 빠지면 그 사람 파드도 끈다(stopPodsForMember — 파드에는 인증이 없다). 보조강사는 교육생 파드만 끈다.
// - 감사: 열기·열기 실패(까닭 종류만)·정지(까닭)·볼륨 만들기.
// - 비용 추정 = 배포 응답의 시간당 가격 × 켜져 있던 시간(행마다, 정지한 것 포함). 실제 청구액은 RunPod 대시보드가 정본.
// - 응답: 본인에게는 상태·주소(비용 없음), staff 목록에는 상태·비용(주소 없음 — staff 열기는 감사가 붙는 Task 4 경로).
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { runpodImageInfo, RUNPOD_TOOLS, type RunpodCloud, type RunpodTool } from '@/lib/runpod';
import { recordAudit, type AuditBy } from '../audit';
import { courseEnvValues } from '../course-env';
import { CourseError, requireCourseRole, type CourseRole } from '../courses';
import { dataDir, getDb } from '../db';
import { courseMembers, runpodPods, runpodVolumes, users } from '../db/schema';
import { publicUrl } from '../lab-mode';
import { learnerEnv } from '../learner-keys';
import { log } from '../log';
import { emitToRoom, emitToUser } from '../realtime';
import { seatsRoom } from '../seats';
import { STAFF_OPEN_DEDUPE_MS } from '../seat-access';
import type { Viewer } from '../viewer';
import { RunpodError, runpodApi, type DeploySpec, type NetworkVolume, type RunpodApi } from './api';
import { deliveryUrls, type DeliveryEnv } from './delivery';
import { runpodCourseError, storedRunpodKey } from './keys';
import { RUNPOD_NOT_READY, runpodSettingsFor, type RunpodSettings } from './settings';

type Opts = { ip?: string };
export type PodRow = typeof runpodPods.$inferSelect;
export type PodStatus = 'creating' | 'running' | 'stopping' | 'stopped' | 'failed';
export type StopReason = 'user' | 'staff' | 'removed' | 'stop_all' | 'idle' | 'max_hours' | 'exited' | 'orphan' | 'gone' | 'not_ready';

// 화면 문구(해요체)
export const NOT_RUNPOD_COURSE = '이 과정은 RunPod 실습 과정이 아니에요';
export const NOT_STARTED = '강사가 실습을 시작하면 열 수 있어요';
export const BUDGET_EXCEEDED = '과정 예산을 다 써서 새 실습 환경을 열 수 없어요. 강사에게 알려 주세요';
export const TOO_MANY_PODS = '동시에 켤 수 있는 실습 환경 수가 꽉 찼어요. 잠시 뒤 다시 시도해 주세요';
export const NO_STOCK = 'RunPod 에 지금 쓸 수 있는 자리가 없어요. 잠시 뒤 다시 시도하거나 강사에게 알려 주세요';
export const NO_STOCK_VOLUME = '작업이 보관된 데이터센터에 지금 쓸 수 있는 자리가 없어요. 잠시 뒤 다시 시도하거나 강사에게 알려 주세요';
export const RUNPOD_QUOTA = 'RunPod 계정의 한도나 잔액이 부족해요. 강사에게 알려 주세요';
export const POD_STOPPING = '실습 환경을 끄는 중이에요. 잠시 뒤 다시 열어 주세요';
export const POD_CANCELLED = '실습 환경을 여는 중에 정지했어요';
export const POD_PENDING = '실습 환경 상태를 RunPod 에서 확인하는 중이에요. 잠시 뒤 다시 열어 주세요';
export const NO_POD = '켜진 실습 환경이 없어요';
/** 학습 화면 — 준비 감시가 다시 연 것도 준비되지 않아 껐다 */
export const POD_NOT_READY = '실습 환경이 준비되지 않았어요 — 다시 열어 주세요';
export const BAD_ORIGIN = 'Invalid origin';

/** 정리기가 creating 행을 RunPod 목록으로 확인하기 전 기다리는 시간(배포 요청 20초 + 여유) */
export const CREATE_GRACE_MS = 2 * 60 * 1000;
/** 예산 알림·감사를 같은 과정에 다시 보내기 전 간격 */
export const BUDGET_ALERT_MS = 10 * 60 * 1000;

// ── 서버 id · 파드 이름 ──────────────────────────────────────────────────────

const SERVER_ID_RE = /^[a-z0-9]{8}$/;
let serverIdCache: { dir: string; id: string } | null = null;

/** 이 서버(데이터 폴더)의 고정 무작위 id — 파드 이름 접두사로 고아를 찾는다. 데이터 폴더 runpod-server-id 에 둔다 */
export function runpodServerId(): string {
  const dir = dataDir();
  if (serverIdCache?.dir === dir) return serverIdCache.id;
  const file = join(dir, 'runpod-server-id');
  let id = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (!SERVER_ID_RE.test(id)) {
    id = randomBytes(4).toString('hex');
    writeFileSync(file, id + '\n', { mode: 0o600 });
  }
  serverIdCache = { dir, id };
  return id;
}

export const podNamePrefix = () => `axlab-${runpodServerId()}-`;
const podName = (rowId: string) => podNamePrefix() + rowId;
/** 파드 이름 → 행 id(이 서버 이름이 아니면 null) */
export const rowIdFromName = (name: string): string | null => (name.startsWith(podNamePrefix()) ? name.slice(podNamePrefix().length) || null : null);
/** 이 서버 네트워크 볼륨 이름 접두사 — 맞추기가 기록에 없는 볼륨을 찾는다 */
export const volumeNamePrefix = () => `axlab-${runpodServerId()}-vol-`;
/** 교육생 볼륨 이름(과정·교육생에서 정해진다 — 맞추기가 이름으로 주인을 짐작한다) */
export const volumeName = (courseId: string, userId: string) =>
  volumeNamePrefix() + createHash('sha256').update(`${courseId}\n${userId}`).digest('hex').slice(0, 12);

// ── 진행 중 상태(이 프로세스) ─────────────────────────────────────────────────

const g = globalThis as unknown as {
  __axlabRunpodPods?: { opening: Map<string, Promise<MyPod>>; deploying: Set<string>; budgetAlertAt: Map<string, number>; stopping?: Set<string> };
};
type PodState = NonNullable<typeof g.__axlabRunpodPods>;
const state: PodState = (g.__axlabRunpodPods ??= { opening: new Map(), deploying: new Set(), budgetAlertAt: new Map() });
/** 지금 끄는 중인 행(이 프로세스 — 라우트와 정리기가 같은 행을 동시에 끄지 않게) */
const stoppingNow = (state.stopping ??= new Set<string>());

/** 이 프로세스가 지금 배포 중인 행(정리기가 건드리지 않는다) */
export const isDeploying = (rowId: string) => state.deploying.has(rowId);

/** 시험용 — 진행 중 상태 비우기(서버 재시작 흉내) */
export function resetPodStateForTests(): void {
  state.opening.clear();
  state.deploying.clear();
  state.budgetAlertAt.clear();
  stoppingNow.clear();
  serverIdCache = null;
}

// ── 조회·비용 ────────────────────────────────────────────────────────────────

const db = () => getDb();
export const liveRows = (courseId?: string): PodRow[] =>
  db().select().from(runpodPods).where(courseId ? and(eq(runpodPods.courseId, courseId), isNull(runpodPods.stoppedAt)) : isNull(runpodPods.stoppedAt)).all();
export const liveRowOf = (courseId: string, userId: string): PodRow | undefined =>
  db().select().from(runpodPods).where(and(eq(runpodPods.courseId, courseId), eq(runpodPods.userId, userId), isNull(runpodPods.stoppedAt))).get();
export const podRow = (rowId: string): PodRow | undefined => db().select().from(runpodPods).where(eq(runpodPods.id, rowId)).get();

/** 행 하나의 추정 비용($) — 시간당 가격 × 켜져 있던 시간 */
export function podCostUsd(r: Pick<PodRow, 'costPerHr' | 'startedAt' | 'stoppedAt'>, now = Date.now()): number {
  const end = r.stoppedAt ?? now;
  return Math.max(0, end - r.startedAt) / 3_600_000 * (r.costPerHr || 0);
}

/** 과정 누적 추정 비용($, 정지한 파드 포함) */
export function courseSpentUsd(courseId: string, now = Date.now()): number {
  const rows = db().select({ costPerHr: runpodPods.costPerHr, startedAt: runpodPods.startedAt, stoppedAt: runpodPods.stoppedAt }).from(runpodPods).where(eq(runpodPods.courseId, courseId)).all();
  return rows.reduce((s, r) => s + podCostUsd(r, now), 0);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

const defaultPodUrl = (podId: string, image: string, port?: number): string => `https://${podId}-${port ?? runpodImageInfo(image)?.port ?? 8888}.proxy.runpod.net`;
// 시험용 바꾸기는 globalThis 에 둔다 — 커스텀 서버(tsx: 정리기·활동 폴링)와 Next 번들(라우트)이 이 모듈을 따로 읽어도 같은 값을 보게
const urlHook = globalThis as unknown as { __axlabRunpodPodUrl?: ((podId: string, image: string, port?: number) => string) | null };
/** 파드 공개 주소(사용자 결정: 프록시 없이 직접 iframe). 시험만 가짜 서버로 바꾼다 — 바꾸기는 NODE_ENV=test 일 때만 듣는다(운영·개발에서는 늘 RunPod 주소) */
export const podUrl = (podId: string, image: string, port?: number): string =>
  ((process.env.NODE_ENV === 'test' && urlHook.__axlabRunpodPodUrl) || defaultPodUrl)(podId, image, port);
export function setPodUrlBuilderForTests(fn: ((podId: string, image: string, port?: number) => string) | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  urlHook.__axlabRunpodPodUrl = fn;
}

/** 본인 화면용 — 비용 없음 */
export interface MyPod {
  id: string;
  status: PodStatus;
  /** running 일 때만 — 실습 칸 iframe 주소(대표 도구 = Jupyter) */
  url: string | null;
  /** running 일 때만 — 도구별 주소(통합 이미지: 화면이 탭으로 오간다) */
  tools: Partial<Record<RunpodTool, string>> | null;
  image: string;
  gpuType: string | null;
  cloudType: RunpodCloud | null;
  startedAt: number;
  /** 열기 응답에서만 — 자료·pyproject 전달 상태(delivery.ts) */
  delivery?: DeliveryEnv['status'];
  /** 내 상태·staff 주소 응답에서만 — 파드 웹 서버가 응답함(activity.ts podReady). 아니면 화면은 iframe 대신 "켜는 중" */
  ready?: boolean;
  /** 1 = 준비되지 않아 정리기가 다른 자리에서 다시 연 것 */
  attempt: number;
}

/** staff 목록용 — 주소 없음 */
export interface StaffPod {
  id: string;
  userId: string;
  userName: string;
  status: PodStatus;
  image: string;
  gpuType: string | null;
  cloudType: RunpodCloud | null;
  startedAt: number;
  lastActivityAt: number;
  costPerHr: number;
  costUsd: number;
}

const toolUrls = (podId: string, image: string): Partial<Record<RunpodTool, string>> =>
  Object.fromEntries((Object.keys(RUNPOD_TOOLS) as RunpodTool[]).map((t) => [t, podUrl(podId, image, RUNPOD_TOOLS[t].port)]));

const toMine = (r: PodRow): MyPod => ({
  id: r.id,
  status: r.status as PodStatus,
  url: r.status === 'running' && r.podId ? podUrl(r.podId, r.image) : null,
  tools: r.status === 'running' && r.podId ? toolUrls(r.podId, r.image) : null,
  image: r.image,
  gpuType: r.gpuType,
  cloudType: r.cloudType,
  startedAt: r.startedAt,
  attempt: r.attempt,
});

export const userName = (userId: string) => db().select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? '';

export const toStaff = (r: PodRow, now = Date.now()): StaffPod => ({
  id: r.id,
  userId: r.userId,
  userName: userName(r.userId),
  status: r.status as PodStatus,
  image: r.image,
  gpuType: r.gpuType,
  cloudType: r.cloudType,
  startedAt: r.startedAt,
  lastActivityAt: r.lastActivityAt,
  costPerHr: r.costPerHr,
  costUsd: round2(podCostUsd(r, now)),
});

/** 상태가 바뀐 행 → 자리 대시보드(staff) runpod:update, 본인 runpod:mine */
export function emitPod(rowId: string): void {
  const r = podRow(rowId);
  if (!r) return;
  const live = r.stoppedAt === null;
  emitToRoom(seatsRoom(r.courseId), 'runpod:update', live ? { courseId: r.courseId, pod: toStaff(r) } : { courseId: r.courseId, removed: r.id, userId: r.userId });
  emitToUser(r.userId, 'runpod:mine', { courseId: r.courseId, pod: live ? toMine(r) : null });
}

/** 강사 알림(자리 대시보드 runpod:alert) — kind: budget(예산 초과) · orphan(DB 에 없는 파드를 지움) · stop_failed(삭제가 안 됨, 다시 시도 중) · schedule(예약 시작·종료) ·
 *  not_ready(준비 감시) · key_problem(켜진 파드가 있는데 키를 쓸 수 없음) · volume_orphan(과정에서 빠진 교육생·기록에 없는 볼륨) */
export function alertStaff(courseId: string, alert: { kind: 'budget' | 'orphan' | 'stop_failed' | 'schedule' | 'not_ready' | 'key_problem' | 'volume_orphan'; [k: string]: unknown }): void {
  emitToRoom(seatsRoom(courseId), 'runpod:alert', { courseId, ...alert });
}

/** 예산 초과 — 감사 runpod.budget_block + 강사 알림(같은 과정은 BUDGET_ALERT_MS 에 한 번) */
export function budgetBlocked(courseId: string, spentUsd: number, budgetUsd: number, actor: Viewer | 'system', now = Date.now()): void {
  const last = state.budgetAlertAt.get(courseId);
  if (last !== undefined && now - last < BUDGET_ALERT_MS) return;
  state.budgetAlertAt.set(courseId, now);
  recordAudit({
    actor, courseId, action: 'runpod.budget_block', targetType: 'course', targetId: courseId,
    summary: `과정 예산을 넘어 새 실습 환경을 막았어요 (추정 $${round2(spentUsd)} / $${budgetUsd})`, meta: { spentUsd: round2(spentUsd), budgetUsd },
  });
  alertStaff(courseId, { kind: 'budget', spentUsd: round2(spentUsd), budgetUsd });
  log.warn('runpod budget exceeded', { courseId, spentUsd: round2(spentUsd), budgetUsd });
}

/** 예산 아래로 내려가면(예산을 올림) 다음 초과 때 바로 다시 알린다 */
export function budgetCleared(courseId: string): void {
  state.budgetAlertAt.delete(courseId);
}

// ── 출처 ─────────────────────────────────────────────────────────────────────

const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$|^https?:\/\/\[[0-9a-f:.]+\](:\d{1,5})?$/i;

/** 파드 LMS_ORIGIN·CS_TRUSTED_ORIGINS — `https?://host(:port)` 만(경로·와일드카드·사용자 정보 거부). 아니면 CourseError 400 */
export function podOrigin(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!ORIGIN_RE.test(s)) throw new CourseError(400, BAD_ORIGIN);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new CourseError(400, BAD_ORIGIN);
  }
  if (u.origin.toLowerCase() !== s.toLowerCase()) throw new CourseError(400, BAD_ORIGIN);
  return u.origin;
}

/** 라우트용 — 파드에 알려 줄 AXLAB 출처: AXLAB_PUBLIC_URL 이 있으면 그 출처, 아니면 요청 Origin(같은 출처 검사를 통과한 것) */
export function openOrigin(req: Request): string | null {
  return publicUrl(process.env)?.origin ?? req.headers.get('origin');
}

// ── env ──────────────────────────────────────────────────────────────────────

/** 파드 env(권한 확인 없음). 과정 환경 변수(예약 이름은 courseEnvValues 가 뺀다) → 학습자 키 → WS_* → 출처 — 시스템 값이 늘 이긴다 */
export function podEnv(courseId: string, userId: string, origin: string, delivery: DeliveryEnv): Record<string, string> {
  const env: Record<string, string> = {};
  Object.assign(env, courseEnvValues(courseId));
  Object.assign(env, learnerEnv(courseId, userId));
  for (const k of ['WS_SHARED_URL', 'WS_SHARED_VERSION', 'WS_PYPROJECT_URL', 'WS_UVLOCK_URL', 'WS_RESTORE_URL', 'WS_UPLOAD_URL', 'WS_RESTORE_FRESH_CODES'] as const) {
    const v = delivery[k];
    if (v) env[k] = v;
  }
  env.LMS_ORIGIN = origin;
  env.CS_TRUSTED_ORIGINS = origin;
  return env;
}

// ── 열기 ─────────────────────────────────────────────────────────────────────

const roleOf = (courseId: string, userId: string): CourseRole => requireCourseRole(courseId, userId, ['instructor', 'assistant', 'learner']);

export function runpodCourse(courseId: string): RunpodSettings {
  const s = runpodSettingsFor(courseId);
  if (s.labBackend !== 'runpod') throw new CourseError(409, NOT_RUNPOD_COURSE);
  if (!s.saved) throw new CourseError(409, RUNPOD_NOT_READY);
  return s;
}

export interface DeployAttempt {
  gpuTypeId?: string;
  cloudType: RunpodCloud;
}

/** 배포 시도 순서 — GPU: 설정 목록 순서 × 과정 클라우드, 커뮤니티도 시도면 이어서 같은 목록 × COMMUNITY(볼륨이면 보안만). CPU: 보안 클라우드 한 번 */
export function deployAttempts(s: Pick<RunpodSettings, 'gpuTypes' | 'cloudType' | 'communityFallback'>, gpu: boolean, volume = false): DeployAttempt[] {
  if (!gpu) return [{ cloudType: 'SECURE' }];
  // 네트워크 볼륨은 보안 클라우드 전용
  if (volume) return s.gpuTypes.map((g) => ({ gpuTypeId: g, cloudType: 'SECURE' as const }));
  const out: DeployAttempt[] = s.gpuTypes.map((g) => ({ gpuTypeId: g, cloudType: s.cloudType }));
  if (s.communityFallback && s.cloudType === 'SECURE') out.push(...s.gpuTypes.map((g) => ({ gpuTypeId: g, cloudType: 'COMMUNITY' as const })));
  return out;
}

const CLOUD_LABEL: Record<RunpodCloud, string> = { SECURE: '보안', COMMUNITY: '커뮤니티' };

/** 모든 시도가 재고 없음 — 무엇을 시도했는지 담는다(모두 시작 결과 분류용) */
export class NoStockError extends CourseError {
  constructor(message: string, public tried: DeployAttempt[]) {
    super(409, message);
  }
}

function noStockError(tried: DeployAttempt[], volumeDc: string | null, gpu: boolean): NoStockError {
  if (!gpu) return new NoStockError(volumeDc ? NO_STOCK_VOLUME : NO_STOCK, tried);
  const where = volumeDc ? `작업이 보관된 데이터센터(${volumeDc})에` : 'RunPod 에';
  const list = tried.map((t) => `${t.gpuTypeId!.replace(/^NVIDIA (GeForce )?/, '')} · ${CLOUD_LABEL[t.cloudType]}`).join(', ');
  return new NoStockError(`${where} 지금 쓸 수 있는 GPU 가 없어요 (시도한 것: ${list}). 잠시 뒤 다시 시도하거나 강사에게 알려 주세요`, tried);
}

/** RunPod 배포 오류 → 화면 문구 */
function deployError(e: unknown, volume: boolean): CourseError {
  if (e instanceof RunpodError) {
    if (e.kind === 'no_stock') return new CourseError(409, volume ? NO_STOCK_VOLUME : NO_STOCK);
    if (e.kind === 'quota') return new CourseError(409, RUNPOD_QUOTA);
  }
  return runpodCourseError(e);
}

/** 볼륨 확보 — 교육생마다 하나(있으면 그것, 데이터센터는 그 볼륨의 것). 처음이면 과정 설정 데이터센터에 만든다 */
async function ensureVolume(api: RunpodApi, courseId: string, userId: string, s: RunpodSettings, ctx: OpenCtx): Promise<{ volumeId: string; dataCenterId: string }> {
  const have = db().select().from(runpodVolumes).where(and(eq(runpodVolumes.courseId, courseId), eq(runpodVolumes.userId, userId))).get();
  if (have) return { volumeId: have.volumeId, dataCenterId: have.dataCenterId };
  if (!s.volume) throw new CourseError(409, RUNPOD_NOT_READY);
  const name = volumeName(courseId, userId);
  let v: NetworkVolume;
  try {
    v = await api.createVolume({ name, sizeGb: s.volume.sizeGb, dataCenterId: s.volume.dataCenterId });
  } catch (e) {
    // 시간 초과·연결 오류: RunPod 가 만들었을 수 있다 — 이름으로 찾아 있으면 기록한다(없거나 찾지 못하면 원래 오류 — 맞추기가 나중에 이름으로 찾아 붙인다)
    if (!(e instanceof RunpodError && e.kind === 'transient')) throw e;
    const found = await api.listVolumes(volumeNamePrefix()).then((l) => l.find((x) => x.name === name), () => undefined);
    if (!found) throw e;
    log.warn('runpod volume create outcome unknown — found by name', { courseId, userId });
    v = found;
  }
  db().insert(runpodVolumes).values({ courseId, userId, volumeId: v.id, dataCenterId: v.dataCenterId, sizeGb: v.sizeGb, createdAt: Date.now() }).run();
  log.info('runpod volume created', { courseId, userId, dataCenterId: v.dataCenterId });
  recordAudit({
    actor: ctx.actor, ip: ctx.ip, courseId, action: 'runpod.volume_create', targetType: 'user', targetId: userId,
    summary: `교육생 네트워크 볼륨을 만들었어요 (${v.dataCenterId}, ${v.sizeGb}GB)`, meta: { dataCenterId: v.dataCenterId, sizeGb: v.sizeGb },
  });
  return { volumeId: v.id, dataCenterId: v.dataCenterId };
}

/**
 * 내 파드 열기(이미 켜져 있으면 그것). origin = 교육생이 연 AXLAB 출처(openOrigin — 형식 검사는 여기서).
 * 오류: 409(과정·시작 전·예산·동시 수·재고·한도·키), 400(출처·S3 비밀 키), 502(RunPod 연결).
 */
export async function openPod(viewer: Viewer, courseId: string, origin: unknown, opts: Opts = {}): Promise<MyPod> {
  const role = roleOf(courseId, viewer.userId);
  return openFor(courseId, { userId: viewer.userId, actor: viewer, gate: role === 'learner', origin, ip: opts.ip });
}

export interface OpenCtx {
  /** 파드 주인 */
  userId: string;
  /** 감사의 사람(본인 · 모두 시작한 강사 · 예약 = system) */
  actor: Viewer | 'system';
  /** 시작 전이면 막기(교육생 본인 열기) */
  gate: boolean;
  origin: unknown;
  ip?: string;
  /** 유휴 시계 시작(미리 열기 = 수업 시작 시각). 없으면 배포 시각 */
  idleFrom?: number;
  /** 1 = 준비 감시가 다시 여는 것(reaper.ts) */
  attempt?: number;
}

/** 같은 사람의 열기는 하나만 — 동시에 오면 같은 요청을 기다린다 */
export function openFor(courseId: string, ctx: OpenCtx): Promise<MyPod> {
  const k = `${courseId}\n${ctx.userId}`;
  const pending = state.opening.get(k);
  if (pending) return pending;
  const p = openPodOnce(courseId, ctx).finally(() => state.opening.delete(k));
  state.opening.set(k, p);
  return p;
}

async function openPodOnce(courseId: string, ctx: OpenCtx): Promise<MyPod> {
  const { userId, actor } = ctx;
  const s = runpodCourse(courseId);
  // 과정 소속만(gate 와 상관없이) — 모두 시작·준비 감시가 도는 사이 명단에서 빠진 사람에게 파드를 만들지 않는다
  if (!memberRole(courseId, userId)) throw new CourseError(403, 'Forbidden');
  const existing = liveRowOf(courseId, userId);
  if (existing) {
    if (existing.status === 'stopping') throw new CourseError(409, POD_STOPPING);
    if (existing.status === 'creating' && !isDeploying(existing.id)) throw new CourseError(409, POD_PENDING);
    return toMine(existing);
  }
  if (ctx.gate && !s.started && !s.selfStart) throw new CourseError(409, NOT_STARTED);
  const origin = podOrigin(ctx.origin);
  const now = Date.now();
  const spent = courseSpentUsd(courseId, now);
  if (spent >= s.budgetUsd) {
    budgetBlocked(courseId, spent, s.budgetUsd, actor, now);
    throw new CourseError(409, BUDGET_EXCEEDED);
  }
  if (liveRows(courseId).length >= s.maxPods) throw new CourseError(409, TOO_MANY_PODS);
  const key = storedRunpodKey(courseId);
  const info = runpodImageInfo(s.image);
  if (!info) throw new CourseError(409, RUNPOD_NOT_READY);

  // 행을 먼저(같은 동기 구간 — 동시 수 검사와 사이에 await 없음): 자리를 차지하고, 배포 중 서버가 죽어도 이름으로 찾는다
  const rowId = crypto.randomUUID();
  db().insert(runpodPods).values({
    id: rowId, courseId, userId, podId: null, name: podName(rowId), status: 'creating', image: s.image,
    gpuType: null, costPerHr: 0, startedAt: now, lastActivityAt: now, stoppedAt: null, attempt: ctx.attempt ?? 0, labOrigin: origin,
  }).run();
  state.deploying.add(rowId);
  emitPod(rowId);
  /** 배포 중에 정지를 받았나(stopRow 가 행을 stopping 으로 바꿔 둔다) */
  const stopRequested = () => podRow(rowId)?.status === 'stopping';

  /** 파드가 생기지 않았음이 확실 — 닫는다 */
  const closeRow = () => {
    db().update(runpodPods).set({ status: stopRequested() ? 'stopped' : 'failed', stoppedAt: Date.now() }).where(eq(runpodPods.id, rowId)).run();
    state.deploying.delete(rowId);
    emitPod(rowId);
  };
  const auditFailed = (reason: string, meta: Record<string, unknown> = {}) =>
    recordAudit({
      actor, ip: ctx.ip, courseId, action: 'runpod.pod_open_failed', targetType: 'user', targetId: userId,
      summary: '실습 환경을 열지 못했어요', meta: { reason, image: s.image, ...meta },
    });
  const reasonOf = (e: unknown) => (e instanceof RunpodError ? e.kind : e instanceof CourseError ? 'config' : 'error');

  const api = runpodApi(key);
  let volume: { volumeId: string; dataCenterId: string } | null = null;
  let delivery: DeliveryEnv;
  try {
    if (s.persistence === 'volume') volume = await ensureVolume(api, courseId, userId, s, ctx);
    delivery = await deliveryUrls(courseId, userId);
  } catch (e) {
    closeRow();
    auditFailed(s.persistence === 'volume' && !volume ? 'volume' : 'delivery', { kind: reasonOf(e) });
    throw deployError(e, false);
  }

  const env = podEnv(courseId, userId, origin, delivery);
  const base: DeploySpec = {
    name: podName(rowId), image: s.image, cloudType: s.cloudType, diskGb: s.diskGb, env,
    ...(volume ? { networkVolumeId: volume.volumeId, dataCenterId: volume.dataCenterId } : {}),
  };
  // 재고 순회: GPU 는 설정 순서(우선순위)대로 과정 클라우드에서, 모두 재고 없음이고 "커뮤니티도 시도"면 같은 순서로 커뮤니티에서
  // (네트워크 볼륨은 보안 클라우드 전용 — 볼륨이면 커뮤니티로 넘어가지 않고, 모든 시도가 그 데이터센터).
  // 재고 없음만 다음으로 넘어간다 — 키·한도·잘못된 요청·연결 오류는 바로 멈춘다. 정지를 받으면 더 시도하지 않는다.
  const attempts = deployAttempts(s, info.flavor === 'gpu', !!volume);
  const tried: DeployAttempt[] = [];
  let deployed: { id: string; costPerHr: number; gpuType: string | null; cloudType: RunpodCloud } | null = null;
  let lastErr: unknown = null;
  for (const at of attempts) {
    if (stopRequested()) break;
    tried.push(at);
    try {
      const d = await api.deployPod({ ...base, cloudType: at.cloudType, ...(at.gpuTypeId ? { gpuTypeId: at.gpuTypeId } : {}) });
      deployed = { id: d.id, costPerHr: d.costPerHr, gpuType: at.gpuTypeId ?? null, cloudType: at.cloudType };
      break;
    } catch (e) {
      lastErr = e;
      if (e instanceof RunpodError && e.kind === 'no_stock') continue;
      break;
    }
  }
  if (!deployed) {
    if (lastErr instanceof RunpodError && lastErr.kind === 'transient') {
      // 시간 초과·연결 오류: 파드가 생겼을 수 있다 — 행을 그대로(creating, 정지를 받았으면 stopping) 두면
      // 정리기가 이름으로 찾아 붙이거나(creating) 끈다(stopping)
      state.deploying.delete(rowId);
      emitPod(rowId);
      log.warn('runpod deploy outcome unknown — left for reconcile', { courseId, rowId });
      auditFailed('transient', { tried: tried.length });
      throw deployError(lastErr, !!volume);
    }
    const cancelled = stopRequested();
    closeRow();
    if (cancelled) throw new CourseError(409, POD_CANCELLED);
    if (lastErr instanceof RunpodError && lastErr.kind === 'no_stock') {
      auditFailed('no_stock', { tried: tried.length });
      throw noStockError(tried, volume?.dataCenterId ?? null, info.flavor === 'gpu');
    }
    auditFailed(reasonOf(lastErr), { tried: tried.length });
    throw deployError(lastErr ?? new RunpodError('no_stock', 0, 'no attempts'), !!volume);
  }

  const at = Date.now();
  // 미리 열기(예약 모두 시작)는 유휴 시계를 수업 시작 시각부터
  const idleFrom = Math.max(at, ctx.idleFrom ?? 0);
  db().update(runpodPods)
    .set({ podId: deployed.id, costPerHr: deployed.costPerHr, gpuType: deployed.gpuType, cloudType: deployed.cloudType, volumeId: volume?.volumeId ?? null, startedAt: at, lastActivityAt: idleFrom, lastSeenAt: at })
    .where(eq(runpodPods.id, rowId))
    .run();
  db().update(runpodPods).set({ status: 'running' }).where(and(eq(runpodPods.id, rowId), eq(runpodPods.status, 'creating'))).run();
  state.deploying.delete(rowId);
  recordAudit({
    actor, ip: ctx.ip, courseId, action: 'runpod.pod_open', targetType: 'user', targetId: userId,
    summary: ctx.attempt ? '준비되지 않는 실습 환경 대신 다른 자리에서 다시 열었어요' : actor !== 'system' && actor.userId === userId ? '실습 환경을 열었어요' : '교육생 실습 환경을 미리 열었어요',
    meta: { image: s.image, gpuType: deployed.gpuType, cloudType: deployed.cloudType, tried: tried.length, costPerHr: deployed.costPerHr, persistence: s.persistence, attempt: ctx.attempt ?? 0 },
  });
  log.info('runpod pod opened', { courseId, rowId, gpuType: deployed.gpuType, cloudType: deployed.cloudType, tried: tried.length, costPerHr: deployed.costPerHr });

  if (stopRequested()) {
    // 배포 중에 정지(모두 정지·명단 빼기 등)를 받았다 — 바로 끈다(감사는 정지 요청 때 이미)
    await stopRow(podRow(rowId)!, 'stop_all', 'system');
    throw new CourseError(409, POD_CANCELLED);
  }
  emitPod(rowId);
  return { ...toMine(podRow(rowId)!), delivery: delivery.status };
}

// ── 정지 ─────────────────────────────────────────────────────────────────────

const STOP_LABEL: Record<StopReason, string> = {
  user: '실습 환경을 껐어요',
  staff: '교육생 실습 환경을 껐어요',
  removed: '과정에서 빠져 실습 환경을 껐어요',
  stop_all: '모두 정지로 실습 환경을 껐어요',
  idle: '오래 쓰지 않아 실습 환경을 껐어요',
  max_hours: '최대 사용 시간이 지나 실습 환경을 껐어요',
  exited: '멈춘 실습 환경을 지웠어요',
  orphan: '기록에 없는 실습 환경을 지웠어요',
  gone: 'RunPod 에서 사라진 실습 환경의 기록을 닫았어요',
  not_ready: '준비되지 않는 실습 환경을 껐어요',
};

/** 닫기(아직 열린 행만) — 닫았으면 true */
function markStopped(rowId: string, reason: StopReason): boolean {
  const r = db().update(runpodPods).set({ status: 'stopped', stoppedAt: Date.now(), stopReason: reason }).where(and(eq(runpodPods.id, rowId), isNull(runpodPods.stoppedAt))).run();
  if (r.changes === 1) emitPod(rowId);
  return r.changes === 1;
}

/** 정지 감사(동작 runpod.pod_stop — meta 에 까닭·추정 비용) */
export function auditStop(row: PodRow, reason: StopReason, actor: Viewer | 'system', opts: Opts = {}): void {
  recordAudit({
    actor, ip: opts.ip, courseId: row.courseId, action: 'runpod.pod_stop', targetType: 'user', targetId: row.userId,
    summary: STOP_LABEL[reason], meta: { reason, costUsd: round2(podCostUsd(row)) },
  });
}

/**
 * 행 하나 끄기(권한 확인 없음 — 부르는 쪽이 본다). 먼저 행을 stopping 으로(조건부 갱신 — 동시에 여러 번 와도 감사 한 줄).
 * 배포 중이면 여기서 끝(openPodOnce 가 배포 결과를 받자마자 끈다 — 결과를 모르면 stopping 으로 남아 정리기가 이름으로 찾아 끈다).
 * RunPod 삭제가 실패하면 행은 stopping 으로 남고 false(정리기가 다시 시도).
 * 같은 행을 다른 호출이 지금 끄는 중이면(라우트 모두 정지 + 정리기 유휴 등) 두 번째는 삭제·기록 없이 바로 false.
 */
export async function stopRow(row: PodRow, reason: StopReason, actor: Viewer | 'system', opts: Opts = {}): Promise<boolean> {
  return (await stopRowOutcome(row, reason, actor, opts)).done;
}

/**
 * stopRow 의 자세한 결과. done = 행이 닫힘(이미 닫혀 있었어도) · initiated = 이 호출이 행을 stopping 으로 바꿨다(조건부 갱신 — 정지를 처음 요청한 쪽) ·
 * failed = 이 호출이 RunPod 삭제를 시도했는데 실패(키 없음·인증·연결) — 배포 중·다른 호출이 끄는 중이면 false
 */
export async function stopRowOutcome(row: PodRow, reason: StopReason, actor: Viewer | 'system', opts: Opts = {}): Promise<{ done: boolean; initiated: boolean; failed: boolean }> {
  if (row.stoppedAt !== null) return { done: true, initiated: false, failed: false };
  if (stoppingNow.has(row.id)) return { done: false, initiated: false, failed: false };
  const first = db()
    .update(runpodPods)
    .set({ status: 'stopping' })
    .where(and(eq(runpodPods.id, row.id), isNull(runpodPods.stoppedAt), ne(runpodPods.status, 'stopping')))
    .run();
  const initiated = first.changes === 1;
  if (initiated) {
    auditStop(row, reason, actor, opts);
    emitPod(row.id);
  }
  if (isDeploying(row.id)) return { done: false, initiated, failed: false };
  const cur = podRow(row.id);
  if (!cur || cur.stoppedAt !== null) return { done: true, initiated, failed: false };
  if (stoppingNow.has(row.id)) return { done: false, initiated, failed: false };
  stoppingNow.add(row.id);
  try {
    const done = await terminateRow(cur, reason);
    return { done, initiated, failed: !done };
  } finally {
    stoppingNow.delete(row.id);
  }
}

async function terminateRow(cur: PodRow, reason: StopReason): Promise<boolean> {
  const row = cur;
  let key: string;
  try {
    key = storedRunpodKey(row.courseId);
  } catch {
    log.warn('runpod stop: no usable key — kept for retry', { courseId: row.courseId, rowId: row.id });
    return false;
  }
  const api = runpodApi(key);
  try {
    let podId = cur.podId;
    if (!podId) {
      // 만들다 결과를 모르는 행 — 이름으로 찾는다(목록에 없으면 생긴 적 없음 — 늦게 생겨도 고아 정리가 지운다)
      podId = (await api.listPods(podNamePrefix())).find((p) => p.name === cur.name)?.id ?? null;
    }
    if (podId) await api.terminatePod(podId);
  } catch (e) {
    log.warn('runpod stop failed — kept for retry', { courseId: row.courseId, rowId: row.id, kind: e instanceof RunpodError ? e.kind : 'error' });
    return false;
  }
  if (markStopped(row.id, reason)) log.info('runpod pod stopped', { courseId: row.courseId, rowId: row.id, reason });
  return true;
}

export const memberRole = (courseId: string, userId: string): CourseRole | undefined =>
  db().select({ role: courseMembers.role }).from(courseMembers).where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId))).get()?.role;

/** 내 파드(또는 staff 가 교육생 파드) 끄기. userId 를 주면 그 사람 — 강사는 누구든, 보조강사는 교육생 것만 */
export async function stopPod(viewer: Viewer, courseId: string, userId?: unknown, opts: Opts = {}): Promise<{ status: 'stopped' | 'stopping' }> {
  const target = userId === undefined || userId === null || userId === '' ? viewer.userId : userId;
  if (typeof target !== 'string') throw new CourseError(400, 'Invalid user');
  const self = target === viewer.userId;
  roleOf(courseId, viewer.userId);
  if (!self) {
    const role = requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
    if (role === 'assistant' && memberRole(courseId, target) !== 'learner') throw new CourseError(403, 'Forbidden');
  }
  const row = liveRowOf(courseId, target);
  if (!row) throw new CourseError(404, NO_POD);
  const done = await stopRow(row, self ? 'user' : 'staff', viewer, opts);
  if (!done && !isDeploying(row.id)) alertStaff(courseId, { kind: 'stop_failed', userId: row.userId });
  return { status: done ? 'stopped' : 'stopping' };
}

/** 과정에서 빠진 사람의 파드를 모두 끈다(명단 빼기 — 파드에는 인증이 없어 주소만 알면 계속 쓸 수 있다). 기다리지 않는다 */
export function stopPodsForMember(courseId: string, userId: string, actor: Viewer | 'system'): Promise<void> {
  const rows = db().select().from(runpodPods).where(and(eq(runpodPods.courseId, courseId), eq(runpodPods.userId, userId), isNull(runpodPods.stoppedAt))).all();
  return Promise.all(rows.map((r) => stopRow(r, 'removed', actor)))
    .then(() => undefined)
    .catch((e) => log.error('runpod stop on removal failed', { courseId, err: e }));
}

/** 파드 웹 서버가 준비됨(activity.ts noteProbe) — 처음 한 번만 적는다 */
export function markReady(podRowId: string, at = Date.now()): void {
  db().update(runpodPods).set({ readyAt: at }).where(and(eq(runpodPods.id, podRowId), isNull(runpodPods.readyAt), isNull(runpodPods.stoppedAt))).run();
}

/** 활동 폴링이 파드 응답을 받았을 때(Task 4) — "사라짐"으로 닫을 때 비용을 여기까지만 센다 */
export function markSeen(podRowId: string, at = Date.now()): void {
  db().update(runpodPods).set({ lastSeenAt: at }).where(and(eq(runpodPods.id, podRowId), isNull(runpodPods.stoppedAt))).run();
}

/** staff 가 같은 파드를 이 시간 안에 다시 열면 감사를 더하지 않는다(seat-access 의 client 실습 열기와 같은 간격) */
const staffPodOpens = new Map<string, number>();
export function resetStaffPodOpensForTests(): void {
  staffPodOpens.clear();
}

/**
 * staff(강사·보조강사)가 교육생 파드 주소를 받는다 — 켜진(running) 파드만. 보조강사는 교육생 파드만, 자기 것은 /me 로.
 * 감사 lab.staff_open(targetId = 교육생 — 교육생이 "내 실습 칸을 연 기록"으로 본다), 같은 (연 사람·파드)는 10분에 한 번.
 */
export function staffPodAccess(by: AuditBy, courseId: string, targetUserId: unknown, now = Date.now()): MyPod {
  const viewer = by.actor;
  if (typeof targetUserId !== 'string' || !targetUserId) throw new CourseError(400, 'Invalid user');
  const role = requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  if (targetUserId === viewer.userId) throw new CourseError(403, 'Forbidden');
  if (role === 'assistant' && memberRole(courseId, targetUserId) !== 'learner') throw new CourseError(403, 'Forbidden');
  const row = liveRowOf(courseId, targetUserId);
  if (!row || row.status !== 'running' || !row.podId) throw new CourseError(404, NO_POD);
  const key = viewer.userId + '|' + row.id;
  const last = staffPodOpens.get(key);
  if (last === undefined || now - last >= STAFF_OPEN_DEDUPE_MS) {
    if (staffPodOpens.size > 1000) for (const [k, t] of staffPodOpens) if (now - t >= STAFF_OPEN_DEDUPE_MS) staffPodOpens.delete(k);
    staffPodOpens.set(key, now);
    recordAudit({
      actor: viewer, ip: by.ip, courseId, action: 'lab.staff_open', targetType: 'user', targetId: targetUserId,
      summary: `${userName(targetUserId)} 님의 실습 칸을 열었어요`, meta: { podRowId: row.id },
    });
  }
  return toMine(row);
}

/** 동시 n 개씩 */
export async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const j = i++;
      out[j] = await fn(items[j]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

// ── 목록·내 상태·활동 ────────────────────────────────────────────────────────

export interface MyRunpodState {
  pod: MyPod | null;
  /** 켜진 파드가 없을 때 — 마지막 파드를 준비되지 않아 껐다(POD_NOT_READY) */
  notice?: 'not_ready';
  /** 서버 시각(ms) — 화면이 "오래 걸림"을 자기 시계 대신 이것과 startedAt 으로 잰다 */
  now: number;
  /** 지금 열 수 있음(시작됨·직접 열기·staff) */
  canOpen: boolean;
  persistence: RunpodSettings['persistence'];
}

/** 학습 화면 — 내 파드 상태(주소 포함, 비용 없음) */
export function myRunpod(viewer: Viewer, courseId: string): MyRunpodState {
  const role = roleOf(courseId, viewer.userId);
  const s = runpodCourse(courseId);
  const row = liveRowOf(courseId, viewer.userId);
  const st: MyRunpodState = { pod: row ? toMine(row) : null, canOpen: role !== 'learner' || s.started || s.selfStart, persistence: s.persistence, now: Date.now() };
  if (!row) {
    const last = db().select({ stopReason: runpodPods.stopReason, attempt: runpodPods.attempt, status: runpodPods.status }).from(runpodPods)
      .where(and(eq(runpodPods.courseId, courseId), eq(runpodPods.userId, viewer.userId))).orderBy(desc(runpodPods.startedAt)).limit(1).get();
    // 준비되지 않아 껐고 다시 열지 못함(다시 열기는 끄자마자 같은 동기 구간에서 행을 만들므로 그 사이는 없다) · 다시 연 것이 배포에 실패함
    if (last && (last.stopReason === 'not_ready' || (last.attempt >= 1 && last.status === 'failed'))) st.notice = 'not_ready';
  }
  return st;
}

/** 활동 기록(Task 4 폴링이 부른다) — 유휴 정지 기준. 켜진 행만, 시각은 앞으로만 */
export function touchActivity(podRowId: string, at = Date.now()): void {
  const r = podRow(podRowId);
  if (!r || r.stoppedAt !== null || at <= r.lastActivityAt) return;
  db().update(runpodPods).set({ lastActivityAt: at }).where(eq(runpodPods.id, podRowId)).run();
}
