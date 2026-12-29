// RunPod 실습 화면(과정 설정 · 학습 화면 실습 칸 · 자리 대시보드)이 함께 쓰는 응답 모양·고치는 중인 값·문구·계산. 서버 의존 없음.
// 응답 모양은 서버(src/server/runpod/*)와 같다 — 비밀 값은 서버가 보내지 않는다(S3 비밀 키는 있음 여부·끝 4자리만, 학습자 응답에는 비용 없음).
import {
  RUNPOD_DEFAULTS, RUNPOD_IMAGES, RUNPOD_LIMITS, RUNPOD_READY_LIMITS, runpodImageInfo,
  type LabBackend, type RunpodCloud, type RunpodImageInfo, type RunpodPersistence, type RunpodScheduleEntry, type RunpodTool,
} from '@/lib/runpod';
import { josa } from '@/lib/josa';

// ── 응답 모양 ────────────────────────────────────────────────────────────────

/** GET·PUT …/runpod/settings (src/server/runpod/settings.ts RunpodSettings) */
export interface RpSettingsDto {
  labBackend: LabBackend;
  image: string;
  gpuTypes: string[];
  cloudType: RunpodCloud;
  communityFallback: boolean;
  diskGb: number;
  persistence: RunpodPersistence;
  s3: { endpoint: string; bucket: string; region: string; accessKeyId: string; prefix: string; hasSecret: boolean; secretLast4: string; unreadable: boolean } | null;
  volume: { dataCenterId: string; sizeGb: number } | null;
  idleMinutes: number;
  budgetUsd: number;
  maxPods: number;
  maxHours: number;
  selfStart: boolean;
  started: boolean;
  schedule: RunpodScheduleEntry[];
  saved: boolean;
}
/** GET …/runpod/gpu-types (api.ts GpuType) */
export interface RpGpuTypeDto {
  id: string;
  displayName: string;
  memoryInGb: number;
  secureCloud: boolean;
  communityCloud: boolean;
  securePrice: number;
  communityPrice: number;
}
/** GET …/runpod/datacenters (api.ts DataCenter) */
export interface RpDataCenterDto {
  id: string;
  name: string;
  location: string;
  storageSupport: boolean;
}
export type RpDeliveryItem = 'none' | 'ready' | 'uploading' | 'failed' | 'pending';
/** GET …/runpod/delivery (delivery.ts DeliveryStatus) */
export interface RpDeliveryDto {
  mode: 's3' | 'public' | 'none';
  reason?: 'no_public_url' | 'public_url_not_https' | 'public_url_private' | 's3_unreadable';
  shared: RpDeliveryItem;
  pyproject: RpDeliveryItem;
  /** S3 가 아닐 때의 공개 주소 경로 */
  publicUrl?: 'ok' | 'no_public_url' | 'public_url_not_https' | 'public_url_private';
}
/** GET·PUT·DELETE …/runpod/pyproject (pyproject.ts PyprojectInfo) */
export interface RpPyprojectDto {
  source: 'uploaded' | 'preset' | 'none';
  version: string | null;
  hasUvLock: boolean;
  size: number;
  updatedAt: number | null;
}
export type RpPodStatus = 'creating' | 'running' | 'stopping' | 'stopped' | 'failed';
/** 본인·staff 주소 응답의 파드(pods.ts MyPod) — 비용 없음 */
export interface RpPodDto {
  id: string;
  status: RpPodStatus;
  url: string | null;
  /** 도구별 주소(통합 이미지 — 화면이 탭으로 오간다) */
  tools?: Partial<Record<RunpodTool, string>> | null;
  image: string;
  gpuType: string | null;
  cloudType: RunpodCloud | null;
  startedAt: number;
  delivery?: { shared: RpDeliveryItem; pyproject: RpDeliveryItem };
  ready?: boolean;
  /** 1 = 준비되지 않아 서버가 다른 자리에서 다시 연 것 */
  attempt?: number;
}
/** GET …/runpod/me (pods.ts MyRunpodState) */
export interface RpMineDto {
  pod: RpPodDto | null;
  canOpen: boolean;
  persistence: RunpodPersistence;
  /** 켜진 파드가 없을 때 — 마지막 파드가 준비되지 않아 꺼졌다 */
  notice?: 'not_ready';
  /** 서버 시각(ms) — "오래 걸림"을 서버 시계로 잰다 */
  now?: number;
}
/** 자리 대시보드 파드(pods.ts StaffPod) — 주소 없음 */
export interface RpStaffPodDto {
  id: string;
  userId: string;
  userName: string;
  status: RpPodStatus;
  image: string;
  gpuType: string | null;
  cloudType: RunpodCloud | null;
  startedAt: number;
  lastActivityAt: number;
  costPerHr: number;
  costUsd: number;
}
export type RpStartAllResult = 'started' | 'already_running' | 'no_stock' | 'budget' | 'max_pods' | 'cancelled' | 'failed';
/** 모두 시작 진행(bulk.ts StartAllProgress) */
export interface RpStartAllDto {
  running: boolean;
  total: number;
  done: number;
  startedAt: number;
  results: { userId: string; userName: string; result: RpStartAllResult; message?: string }[];
}
/** 교육생 네트워크 볼륨(volumes.ts CourseVolume) */
export interface RpVolumeDto {
  userId: string;
  userName: string;
  /** false = 과정에서 빠진 교육생 */
  member: boolean;
  dataCenterId: string;
  sizeGb: number;
  createdAt: number;
  /** 켜진 실습 환경이 있어 지금은 지울 수 없음 */
  inUse: boolean;
}
/** 기록에 없는 볼륨(volumes.ts OrphanVolume — 맞추기가 찾음) */
export interface RpOrphanVolumeDto {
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
/** GET …/runpod/pods (bulk.ts CoursePods) */
export interface RpCoursePodsDto {
  labBackend?: LabBackend;
  pods: RpStaffPodDto[];
  volumes?: RpVolumeDto[];
  orphanVolumes?: RpOrphanVolumeDto[];
  /** 켜진 파드·볼륨이 있는데 RunPod 관리 키를 쓸 수 없음 */
  keyProblem?: 'missing' | 'unreadable' | null;
  spentUsd: number;
  budgetUsd: number;
  maxPods: number;
  started: boolean;
  selfStart: boolean;
  startAll: RpStartAllDto | null;
}

// 소켓(서 → 클) — pods.ts emitPod·alertStaff, bulk.ts setStarted·startAll
export type RpUpdateEvent = { courseId: string; pod: RpStaffPodDto } | { courseId: string; removed: string; userId: string };
export interface RpMineEvent { courseId: string; pod: RpPodDto | null }
export interface RpStartedEvent { courseId: string; started: boolean }
export type RpStartAllEvent = RpStartAllDto & { courseId: string };
export interface RpAlertEvent { courseId: string; kind: 'budget' | 'orphan' | 'stop_failed' | 'schedule' | 'not_ready' | 'key_problem' | 'volume_orphan'; [k: string]: unknown }
export interface LabBackendEvent { courseId: string; labBackend: 'client' | 'runpod' }

// ── 이미지 ───────────────────────────────────────────────────────────────────

/** 셀렉트 박스 순서: Jupyter + VS Code · CPU, Jupyter + VS Code · GPU */
export const RP_IMAGE_OPTIONS: readonly RunpodImageInfo[] = RUNPOD_IMAGES;
export const isGpuImage = (image: string) => runpodImageInfo(image)?.flavor === 'gpu';
export const defaultDiskGb = (image: string) => (isGpuImage(image) ? RUNPOD_DEFAULTS.diskGbGpu : RUNPOD_DEFAULTS.diskGbCpu);
/** 'NVIDIA GeForce RTX 4090' → 'RTX 4090' (서버 재고 없음 문구와 같은 줄임) */
export const gpuShortName = (id: string) => id.replace(/^NVIDIA /, '').replace(/^GeForce /, '');

// ── 고치는 중인 설정 ─────────────────────────────────────────────────────────

/** 숫자 칸은 입력 글자 그대로(저장할 때 바꾼다). s3.secretAccessKey 는 새로 적을 때만 — 비우면 저장된 비밀 키 그대로 */
export interface RpDraft {
  image: string;
  gpuTypes: string[];
  communityFallback: boolean;
  diskGb: string;
  persistence: RunpodPersistence;
  s3: { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; prefix: string };
  volume: { dataCenterId: string; sizeGb: string };
  idleMinutes: string;
  budgetUsd: string;
  maxPods: string;
  maxHours: string;
  selfStart: boolean;
}

export function rpDraftOf(s: RpSettingsDto): RpDraft {
  return {
    image: s.image,
    gpuTypes: s.gpuTypes.slice(),
    communityFallback: s.communityFallback,
    diskGb: String(s.diskGb),
    persistence: s.persistence,
    s3: {
      endpoint: s.s3?.endpoint ?? '', bucket: s.s3?.bucket ?? '', region: s.s3?.region ?? RUNPOD_DEFAULTS.s3Region,
      accessKeyId: s.s3?.accessKeyId ?? '', secretAccessKey: '', prefix: s.s3?.prefix ?? RUNPOD_DEFAULTS.s3Prefix,
    },
    volume: { dataCenterId: s.volume?.dataCenterId ?? '', sizeGb: String(s.volume?.sizeGb ?? RUNPOD_DEFAULTS.volumeSizeGb) },
    idleMinutes: String(s.idleMinutes),
    budgetUsd: String(s.budgetUsd),
    maxPods: String(s.maxPods),
    maxHours: String(s.maxHours),
    selfStart: s.selfStart,
  };
}

/** PUT …/runpod/settings 본문. S3·볼륨 칸은 그 보존 방식일 때만 보낸다 */
export function rpSaveBody(d: RpDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {
    image: d.image,
    gpuTypes: d.gpuTypes,
    // 첫 클라우드는 늘 보안 클라우드, 커뮤니티는 넘어가기로만(끈 까닭이 있으면 꺼짐으로 저장 — 화면과 저장값이 같게)
    cloudType: 'SECURE',
    communityFallback: d.communityFallback && !rpCommunityOff(d),
    diskGb: Number(d.diskGb),
    persistence: d.persistence,
    idleMinutes: Number(d.idleMinutes),
    budgetUsd: Number(d.budgetUsd),
    maxPods: Number(d.maxPods),
    maxHours: Number(d.maxHours),
    selfStart: d.selfStart,
  };
  if (d.persistence === 's3') {
    const { secretAccessKey, ...rest } = d.s3;
    body.s3 = secretAccessKey.trim() ? { ...rest, secretAccessKey } : rest;
  }
  if (d.persistence === 'volume') body.volume = { dataCenterId: d.volume.dataCenterId, sizeGb: Number(d.volume.sizeGb) };
  return body;
}

/** 저장된 값과 다른가(비밀 키를 새로 적었으면 다름) */
export const rpDraftDirty = (d: RpDraft, s: RpSettingsDto) =>
  JSON.stringify(rpSaveBody(d)) !== JSON.stringify(rpSaveBody(rpDraftOf(s))) || (d.persistence === 's3' && !!d.s3.secretAccessKey.trim());

// 서버와 같은 문구(src/server/runpod/settings.ts — tests/runpod-ui.test.ts 가 같은지 본다)
export const RP_GPU_TYPES_REQUIRED = 'GPU 이미지는 GPU 종류를 하나 이상 골라 주세요';
export const RP_S3_REQUIRED = 'S3 보존은 주소·버킷·접근 키·비밀 키를 모두 적어 주세요';
export const RP_VOLUME_REQUIRED = '네트워크 볼륨 보존은 데이터센터를 골라 주세요';
export const rpRangeText = (label: string, unit: string, [lo, hi]: readonly [number, number]) => `${label}${josa(label, '은/는')} ${lo}~${hi}${unit} 사이로 적어 주세요`;

export type RpField = 'gpuTypes' | 'diskGb' | 's3' | 'volume' | 'volumeSize' | 'idleMinutes' | 'budgetUsd' | 'maxPods' | 'maxHours';

const intIn = (v: string, [lo, hi]: readonly [number, number]) => /^\d+$/.test(v.trim()) && Number(v) >= lo && Number(v) <= hi;

/** 저장 전 칸별 안내(서버가 다시 검사한다). 보존 방식별 필수 칸: S3 = 주소·버킷·접근 키·비밀 키(저장된 비밀 키가 있으면 비워도 됨), 볼륨 = 데이터센터 */
export function rpDraftProblems(d: RpDraft, saved: RpSettingsDto | null): Partial<Record<RpField, string>> {
  const out: Partial<Record<RpField, string>> = {};
  const gpu = isGpuImage(d.image);
  if (gpu && d.gpuTypes.length === 0) out.gpuTypes = RP_GPU_TYPES_REQUIRED;
  const diskLim = gpu ? RUNPOD_LIMITS.diskGbGpu : RUNPOD_LIMITS.diskGbCpu;
  if (!intIn(d.diskGb, diskLim)) out.diskGb = rpRangeText('디스크', 'GB', diskLim);
  if (d.persistence === 's3') {
    const keepSecret = !!saved?.s3?.hasSecret && !saved.s3.unreadable;
    const s = d.s3;
    if (!s.endpoint.trim() || !s.bucket.trim() || !s.accessKeyId.trim() || (!s.secretAccessKey.trim() && !keepSecret)) out.s3 = RP_S3_REQUIRED;
  }
  if (d.persistence === 'volume') {
    if (!d.volume.dataCenterId) out.volume = RP_VOLUME_REQUIRED;
    if (!intIn(d.volume.sizeGb, RUNPOD_LIMITS.volumeSizeGb)) out.volumeSize = rpRangeText('볼륨 크기', 'GB', RUNPOD_LIMITS.volumeSizeGb);
  }
  if (!intIn(d.idleMinutes, RUNPOD_LIMITS.idleMinutes)) out.idleMinutes = rpRangeText('유휴 자동 정지', '분', RUNPOD_LIMITS.idleMinutes);
  if (!intIn(d.maxPods, RUNPOD_LIMITS.maxPods)) out.maxPods = rpRangeText('최대 동시 파드 수', '개', RUNPOD_LIMITS.maxPods);
  if (!intIn(d.maxHours, RUNPOD_LIMITS.maxHours)) out.maxHours = rpRangeText('파드 최대 수명', '시간', RUNPOD_LIMITS.maxHours);
  const b = Number(d.budgetUsd);
  if (!d.budgetUsd.trim() || !Number.isFinite(b) || b < RUNPOD_LIMITS.budgetUsd[0] || b > RUNPOD_LIMITS.budgetUsd[1]) out.budgetUsd = rpRangeText('과정 예산', '달러', RUNPOD_LIMITS.budgetUsd);
  return out;
}

/** 이미지 바꾸기 — CPU↔GPU 가 바뀌면 디스크를 새 이미지 기본값으로, CPU 면 커뮤니티 넘어가기를 끈다(CPU 파드는 보안 클라우드만) */
export function rpWithImage(d: RpDraft, image: string): RpDraft {
  const flavorChanged = isGpuImage(d.image) !== isGpuImage(image);
  return { ...d, image, diskGb: flavorChanged ? String(defaultDiskGb(image)) : d.diskGb, communityFallback: isGpuImage(image) ? d.communityFallback : false };
}

/** GPU 우선순위 목록에서 i 번째를 delta(-1 위, +1 아래)만큼 옮긴다 */
export function rpMoveGpu(list: readonly string[], i: number, delta: number): string[] {
  const j = i + delta;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list.slice();
  const out = list.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** "커뮤니티 클라우드도 시도"를 끄는 까닭(켤 수 있으면 '') */
export function rpCommunityOff(d: Pick<RpDraft, 'image' | 'persistence'>): string {
  if (!isGpuImage(d.image)) return 'CPU 파드는 보안 클라우드만 써요';
  if (d.persistence === 'volume') return '네트워크 볼륨은 보안 클라우드에서만 붙어요';
  return '';
}

// ── 예약 실습 시간 ───────────────────────────────────────────────────────────

/** 고치는 중인 예약 한 줄(화면 키 id) */
export type RpScheduleRow =
  | { id: string; kind: 'once'; startAt: string; endAt: string; prewarm: boolean }
  | { id: string; kind: 'weekly'; days: number[]; start: string; end: string; prewarm: boolean };

let rowSeq = 0;
const rowId = () => 's' + Date.now().toString(36) + (rowSeq++).toString(36);

export const rpScheduleRows = (entries: readonly RunpodScheduleEntry[]): RpScheduleRow[] =>
  entries.map((e) => ('startAt' in e
    ? { id: rowId(), kind: 'once' as const, startAt: e.startAt, endAt: e.endAt, prewarm: e.prewarm }
    : { id: rowId(), kind: 'weekly' as const, days: e.days.slice(), start: e.start, end: e.end, prewarm: e.prewarm }));
export const rpScheduleEntries = (rows: readonly RpScheduleRow[]): RunpodScheduleEntry[] =>
  rows.map((r) => (r.kind === 'once' ? { startAt: r.startAt, endAt: r.endAt, prewarm: r.prewarm } : { days: r.days.slice().sort((a, b) => a - b), start: r.start, end: r.end, prewarm: r.prewarm }));
export const newOnceRow = (): RpScheduleRow => ({ id: rowId(), kind: 'once', startAt: '', endAt: '', prewarm: false });
export const newWeeklyRow = (): RpScheduleRow => ({ id: rowId(), kind: 'weekly', days: [], start: '09:00', end: '18:00', prewarm: false });
export const WEEK_DAYS: readonly { n: number; label: string }[] = [
  { n: 1, label: '월' }, { n: 2, label: '화' }, { n: 3, label: '수' }, { n: 4, label: '목' }, { n: 5, label: '금' }, { n: 6, label: '토' }, { n: 7, label: '일' },
];

// ── 문구 ─────────────────────────────────────────────────────────────────────

export const POD_STATUS_LABEL: Record<RpPodStatus, string> = {
  creating: '만드는 중', running: '켜짐', stopping: '끄는 중', stopped: '꺼짐', failed: '실패',
};
export const START_ALL_RESULT_LABEL: Record<RpStartAllResult, string> = {
  started: '열었어요', already_running: '이미 켜져 있어요', no_stock: '자리 없음', budget: '예산 초과', max_pods: '동시 수 꽉 참', cancelled: '멈췄어요', failed: '열지 못했어요',
};
export const PERSISTENCE_LABEL: Record<RunpodPersistence, string> = { s3: 'S3 저장소', volume: '네트워크 볼륨', none: '보존 없음' };

/** 학습 화면 — 서버 준비 감시가 다시 연 것까지 준비되지 않았다(pods.ts POD_NOT_READY 와 같은 문구) */
export const RP_NOT_READY = '실습 환경이 준비되지 않았어요 — 다시 열어 주세요';
/** 학습 화면 — 서버가 다른 자리에서 다시 여는 중 */
export const RP_REPLACING = '다른 자리에서 다시 여는 중이에요';
/** "오래 걸리고 있어요"를 보일 때(서버 시계 기준, 이미지 크기별 — RUNPOD_READY_LIMITS) */
export const slowHintMs = (image: string) => RUNPOD_READY_LIMITS.slowHintMs[isGpuImage(image) ? 'gpu' : 'cpu'];

/** 학습 화면 — 보존 없음 경고 */
export const RP_NO_PERSISTENCE_WARN = '이 과정은 작업을 보존하지 않아요. 실습 환경이 꺼지면 만든 파일이 사라지니 필요한 파일은 내려받아 두세요';
/** 학습 화면 — 열기 응답의 자료 올리기가 아직(delivery.ts MATERIALS_UPLOADING 과 같은 문구) */
export const RP_MATERIALS_UPLOADING = '자료를 올리는 중이에요 — 잠시 뒤 다시 열면 받아요';
/** 과정 설정 — 받아들인 노출(사용자 수락 2026-11-02) */
export const RP_ENV_EXPOSED = '환경 변수에 넣은 값은 실습 환경 주소를 아는 사람이 볼 수 있어요';

/**
 * 자료 전달 방식 안내 — 과정 설정. draft 를 주면 화면에서 고르는 중인 보존 방식 기준(저장 전에도 맞는 안내):
 * S3 를 고르는 중이면 S3, 아니면 서버가 알려 준 공개 주소 경로(publicUrl).
 */
export function deliveryText(d0: RpDeliveryDto, draftPersistence?: RunpodPersistence): { tone: 'ok' | 'warn'; text: string } {
  let d = d0;
  if (draftPersistence && (draftPersistence === 's3') !== (d0.mode === 's3') && d0.publicUrl) {
    d = draftPersistence === 's3'
      ? { ...d0, mode: 's3', reason: undefined }
      : d0.publicUrl === 'ok' ? { ...d0, mode: 'public', reason: undefined } : { ...d0, mode: 'none', reason: d0.publicUrl };
  }
  if (d.reason === 's3_unreadable') return { tone: 'warn', text: 'S3 비밀 키를 읽을 수 없어 실습 자료·pyproject 를 보내지 못해요. S3 비밀 키를 다시 저장해 주세요' };
  if (d.mode === 's3') return { tone: 'ok', text: '실습 자료·pyproject 는 S3 저장소에 올려 서명된 주소로 파드에 보내요' };
  if (d.mode === 'public') return { tone: 'ok', text: '실습 자료·pyproject 는 이 서버의 공개 주소(AXLAB_PUBLIC_URL)에서 파드가 받아 가요 (파드 전용 서명 주소, 7일)' };
  const why = d.reason === 'public_url_not_https' ? '서버 공개 주소가 https 가 아니라서'
    : d.reason === 'public_url_private' ? '서버 공개 주소가 내부 주소라서'
      : 'S3 보존이 아니고 서버 공개 주소(AXLAB_PUBLIC_URL)도 없어서';
  return { tone: 'warn', text: why + ' 실습 자료·pyproject 를 파드에 보낼 수 없어요. 환경 변수만 전달돼요 — S3 보존을 쓰거나 https 공개 주소를 정해 주세요' };
}

export const deliveryItemText = (s: RpDeliveryItem) =>
  ({ none: '없음', ready: '준비됨', uploading: '올리는 중', failed: '올리지 못함', pending: '아직 올리지 않음' })[s];

/** 가동 시간 'n분' · 'n시간 m분' */
export function fmtUptime(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return '1분 미만';
  if (m < 60) return m + '분';
  return Math.floor(m / 60) + '시간' + (m % 60 ? ' ' + (m % 60) + '분' : '');
}
export const fmtUsd = (n: number) => '$' + (Math.round(n * 100) / 100).toFixed(2);

/** 자리 대시보드 알림(runpod:alert) → 토스트 */
/** 남은 RunPod 자원(켜진 파드·볼륨·기록에 없는 볼륨)이 있나 — 교육생 PC 방식에서도 자리 탭에 띠를 보여 줄지 */
export const rpHasLeftovers = (d: RpCoursePodsDto | null | undefined): boolean =>
  !!d && (d.pods.length > 0 || (d.volumes?.length ?? 0) > 0 || (d.orphanVolumes?.length ?? 0) > 0);

/** 키 문제 안내(자리 대시보드 띠) */
export const rpKeyProblemText = (p: 'missing' | 'unreadable') =>
  (p === 'missing' ? 'RunPod 관리 키가 없어' : '저장된 RunPod 관리 키를 읽을 수 없어') + ' 정리기가 실습 환경·볼륨을 끄거나 지울 수 없어요. 관리 키 탭에서 같은 계정의 키를 다시 저장해 주세요';

export function rpAlertText(a: RpAlertEvent, nameOf: (userId: string) => string): string {
  if (a.kind === 'budget') return '과정 예산을 넘어 새 실습 환경을 막았어요 (추정 ' + fmtUsd(Number(a.spentUsd) || 0) + ' / ' + fmtUsd(Number(a.budgetUsd) || 0) + ')';
  if (a.kind === 'orphan') return '기록에 없는 실습 환경을 RunPod 에서 지웠어요';
  if (a.kind === 'not_ready') return (String(a.userName ?? '') || nameOf(String(a.userId ?? '')) || '교육생') + ' 님의 실습 환경이 다시 열어도 준비되지 않아 껐어요';
  if (a.kind === 'stop_failed') {
    const who = (nameOf(String(a.userId ?? '')) || '교육생') + ' 님의 실습 환경을 끄지 못해 다시 시도하고 있어요';
    return a.keyProblem ? who + ' — RunPod 관리 키를 다시 저장해 주세요' : who;
  }
  if (a.kind === 'key_problem') return (a.problem === 'missing' ? 'RunPod 관리 키가 없어' : '저장된 RunPod 관리 키를 읽을 수 없어') + ' 켜진 실습 환경을 끌 수 없어요. 관리 키 탭에서 키를 다시 저장해 주세요';
  if (a.kind === 'volume_orphan') return '보관 중인 RunPod 볼륨 중 과정에서 빠진 교육생·기록에 없는 볼륨이 있어요 (' + (Number(a.count) || 0) + '개). 자리 탭 "실습 볼륨"에서 확인해 주세요';
  if (a.action === 'start') return a.prewarm ? '예약에 따라 실습 환경을 미리 모두 열어요' : '예약에 따라 실습을 시작했어요';
  if (a.action === 'stop') return '예약 시간이 끝나 실습을 모두 정지했어요';
  if (a.action === 'prewarm_skipped') return '서버 주소를 몰라 미리 열기는 건너뛰고 실습만 시작했어요. 한 번 "모두 시작"을 눌러 주세요';
  if (a.action === 'start_failed') return a.giveUp ? '예약 시작을 끝내 못 해 실습만 시작해 두었어요' : '예약 시작에 실패해 잠시 뒤 다시 시도해요';
  return 'RunPod 실습 알림이 있어요';
}
