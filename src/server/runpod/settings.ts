// 과정 RunPod 실습 설정(course_runpod)과 실습 방식(courses.labBackend).
// 권한: 읽기 = 강사·보조강사, 저장·방식 바꾸기 = 강사만. 저장은 부분 갱신(빠진 칸 = 지금 값, 저장된 적 없으면 기본값).
// 검증: 이미지 2종만 · 디스크 범위(CPU/GPU) · GPU 이미지는 NVIDIA GPU 1~10개(순서 = 재고 시도 우선순위)이고 RunPod 목록에 있는 것 · 커뮤니티 넘어가기(GPU 만) · CPU 이미지는 보안 클라우드만(SECURE 로 저장) ·
// 보존 방식별 필수 칸(S3: 주소(공개 https — 내부 주소 거부, AXLAB_S3_ALLOW_PRIVATE=true 는 시험 전용)·버킷·접근 키·비밀 키, 볼륨: 네트워크 볼륨을 만들 수 있는(storageSupport) 데이터센터). 목록 대조에는 저장된 RunPod 키가 필요하다.
// S3 칸은 보존 방식이 s3 일 때만 남긴다(다른 방식으로 바꾸면 지운다). 비밀 키는 암호문(AAD = courseId:runpod:s3)으로만 두고 응답에는 있음 여부·끝 4자리만,
// 보조강사에게는 접근 키 id 도 끝 4자리만. 감사 meta 에는 바뀐 칸 이름만.
// started(강사 "실습 시작")는 여기서 바꾸지 않는다(pods.ts). 방식을 바꿔도 지금 켜진 파드·자리는 그대로 — 다음 열기부터 적용.
import { and, eq } from 'drizzle-orm';
import {
  RUNPOD_DEFAULTS, RUNPOD_IMAGES, RUNPOD_LIMITS, runpodImageInfo,
  type LabBackend, type RunpodCloud, type RunpodPersistence, type RunpodScheduleEntry,
} from '@/lib/runpod';
import { recordAudit } from '../audit';
import { notifyCourseChanged } from '../course-frame';
import { CourseError, requireCourseRole, type CourseRole } from '../courses';
import { getDb } from '../db';
import { courseKeys, courseRunpod, courses } from '../db/schema';
import { emitToRoom } from '../realtime';
import { josa } from '@/lib/josa';
import { open, seal } from '../secrets';
import type { Viewer } from '../viewer';
import { isNvidiaGpu, runpodApi, type DataCenter, type GpuType } from './api';
import { runpodCourseError, storedRunpodKey } from './keys';
import { assertS3Endpoint, S3_ENDPOINT_NOT_PUBLIC, S3EndpointError } from './s3';

type Opts = { ip?: string };
type Row = typeof courseRunpod.$inferSelect;

export interface RunpodS3Dto {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  prefix: string;
  hasSecret: boolean;
  secretLast4: string;
  /** 저장돼 있지만 지금 비밀값으로 풀 수 없음 → 다시 저장 */
  unreadable: boolean;
}

export interface RunpodSettings {
  labBackend: LabBackend;
  image: string;
  gpuTypes: string[];
  cloudType: RunpodCloud;
  /** GPU: 보안 클라우드 재고가 모두 없으면 같은 목록을 커뮤니티 클라우드로 한 번 더 */
  communityFallback: boolean;
  diskGb: number;
  persistence: RunpodPersistence;
  s3: RunpodS3Dto | null;
  volume: { dataCenterId: string; sizeGb: number } | null;
  idleMinutes: number;
  budgetUsd: number;
  maxPods: number;
  maxHours: number;
  selfStart: boolean;
  started: boolean;
  /** 예약 실습 시간(schedule.ts 가 저장) */
  schedule: RunpodScheduleEntry[];
  /** 저장한 적 있음(없으면 기본값을 보여 주는 것) */
  saved: boolean;
}

// 화면 문구(해요체) — 서버가 준 안내는 화면이 그대로 보인다
export const BAD_IMAGE = '실습 이미지는 목록에 있는 2종 중에서 골라 주세요';
export const GPU_TYPES_REQUIRED = 'GPU 이미지는 GPU 종류를 하나 이상 골라 주세요';
export const BAD_GPU_TYPES = `GPU 종류는 RunPod 목록에서 ${RUNPOD_LIMITS.gpuTypes}개까지 골라 주세요`;
export const S3_REQUIRED = 'S3 보존은 주소·버킷·접근 키·비밀 키를 모두 적어 주세요';
export const BAD_S3 = 'S3 설정 형식을 확인해 주세요 (주소는 http(s)://호스트, 버킷은 영문 소문자·숫자·점·하이픈)';
export const VOLUME_REQUIRED = '네트워크 볼륨 보존은 데이터센터를 골라 주세요';
export const BAD_VOLUME = '데이터센터 이름 형식을 확인해 주세요 (예: EU-RO-1)';
export const NVIDIA_ONLY = 'GPU 는 NVIDIA 만 고를 수 있어요 (실습 이미지가 CUDA 빌드예요)';
export const GPU_NOT_IN_LIST = 'RunPod 목록에 없는 GPU 종류가 있어요. 목록에서 다시 골라 주세요';
export const VOLUME_DC_NO_STORAGE = '이 데이터센터는 네트워크 볼륨을 만들 수 없어요. 목록에서 골라 주세요';
export const RUNPOD_NOT_READY = 'RunPod 으로 바꾸려면 먼저 RunPod 관리 키와 RunPod 실습 설정을 저장해 주세요';

const range = (label: string, unit: string, [lo, hi]: readonly [number, number]) => `${label}${josa(label, '은/는')} ${lo}~${hi}${unit} 사이로 적어 주세요`;

const GPU_ID_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,99}$/;
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION_RE = /^[a-z0-9-]{1,32}$/;
const ACCESS_KEY_RE = /^[\x21-\x7e]{3,128}$/;
const SECRET_RE = /^[\x21-\x7e]{8,256}$/;
const PREFIX_SEG_RE = /^[A-Za-z0-9._-]{1,64}$/;
const DATACENTER_RE = /^[A-Z]{2,4}-[A-Z]{2,4}-\d{1,2}$/;

const course = (courseId: string) => {
  const c = getDb().select({ id: courses.id, labBackend: courses.labBackend }).from(courses).where(eq(courses.id, courseId)).get();
  if (!c) throw new CourseError(404, 'Course not found');
  return c;
};
const runpodRow = (courseId: string): Row | undefined => getDb().select().from(courseRunpod).where(eq(courseRunpod.courseId, courseId)).get();

const defaultDisk = (image: string) => (runpodImageInfo(image)?.flavor === 'gpu' ? RUNPOD_DEFAULTS.diskGbGpu : RUNPOD_DEFAULTS.diskGbCpu);

/** 범위가 좁아지기 전에 저장된 값(CPU 디스크 200GB·볼륨 1GB 등)은 지금 범위로 읽는다 — 그대로 보내면 RunPod 가 거부한다 */
const clampTo = (n: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, n));

const mask4 = (v: string) => (v ? '••••' + v.slice(-4) : '');

/** 저장된 행 또는 기본값 → 응답 모양(비밀 없음). role 이 보조강사면 S3 접근 키 id 도 끝 4자리만 */
function toSettings(courseId: string, labBackend: LabBackend, r: Row | undefined, role: CourseRole = 'instructor'): RunpodSettings {
  const image = r?.image ?? RUNPOD_DEFAULTS.image;
  return {
    labBackend: labBackend === 'runpod' ? 'runpod' : 'client',
    image,
    gpuTypes: r?.gpuTypes ?? [],
    cloudType: r?.cloudType ?? RUNPOD_DEFAULTS.cloudType,
    communityFallback: r?.communityFallback ?? false,
    diskGb: clampTo(r?.diskGb ?? defaultDisk(image), runpodImageInfo(image)?.flavor === 'gpu' ? RUNPOD_LIMITS.diskGbGpu : RUNPOD_LIMITS.diskGbCpu),
    persistence: r?.persistence ?? RUNPOD_DEFAULTS.persistence,
    s3: r?.s3Endpoint
      ? {
          endpoint: r.s3Endpoint,
          bucket: r.s3Bucket ?? '',
          region: r.s3Region ?? RUNPOD_DEFAULTS.s3Region,
          accessKeyId: role === 'instructor' ? (r.s3AccessKeyId ?? '') : mask4(r.s3AccessKeyId ?? ''),
          prefix: r.s3Prefix ?? RUNPOD_DEFAULTS.s3Prefix,
          hasSecret: !!r.s3SecretEnc,
          secretLast4: r.s3SecretEnc ? (r.s3SecretLast4 ?? '') : '',
          unreadable: !!r.s3SecretEnc && open(courseId, 'runpod', 's3', r.s3SecretEnc) === null,
        }
      : null,
    volume: r?.volumeDataCenterId ? { dataCenterId: r.volumeDataCenterId, sizeGb: clampTo(r.volumeSizeGb ?? RUNPOD_DEFAULTS.volumeSizeGb, RUNPOD_LIMITS.volumeSizeGb) } : null,
    idleMinutes: r?.idleMinutes ?? RUNPOD_DEFAULTS.idleMinutes,
    budgetUsd: r?.budgetUsd ?? RUNPOD_DEFAULTS.budgetUsd,
    maxPods: r?.maxPods ?? RUNPOD_DEFAULTS.maxPods,
    maxHours: r?.maxHours ?? RUNPOD_DEFAULTS.maxHours,
    selfStart: r?.selfStart ?? RUNPOD_DEFAULTS.selfStart,
    started: r?.started ?? false,
    schedule: r?.schedule ?? [],
    saved: !!r,
  };
}

export function getRunpodSettings(viewer: Viewer, courseId: string): RunpodSettings {
  const role = requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const c = course(courseId);
  return toSettings(courseId, c.labBackend, runpodRow(courseId), role);
}

// ── RunPod 목록(GPU 종류·볼륨 데이터센터) — 저장된 키로 묻고 30분 캐시(키를 바꾸면 다시 묻는다) ──────────────

const LIST_TTL_MS = 30 * 60 * 1000;
const listCache = new Map<string, { keyEnc: string; at: number; gpu?: GpuType[]; dc?: DataCenter[] }>();

async function cachedList<K extends 'gpu' | 'dc'>(courseId: string, kind: K): Promise<NonNullable<(typeof listCache extends Map<string, infer V> ? V : never)[K]>> {
  const key = storedRunpodKey(courseId);
  const keyEnc = getDb().select({ k: courseKeys.keyEnc }).from(courseKeys).where(and(eq(courseKeys.courseId, courseId), eq(courseKeys.provider, 'runpod'))).get()?.k ?? '';
  let ent = listCache.get(courseId);
  if (!ent || ent.keyEnc !== keyEnc) listCache.set(courseId, (ent = { keyEnc, at: Date.now() }));
  if (Date.now() - ent.at >= LIST_TTL_MS) Object.assign(ent, { at: Date.now(), gpu: undefined, dc: undefined });
  if (ent[kind] === undefined) {
    try {
      if (kind === 'gpu') ent.gpu = await runpodApi(key).gpuTypes();
      else ent.dc = await runpodApi(key).datacenters();
    } catch (e) {
      throw runpodCourseError(e);
    }
  }
  return ent[kind]!;
}

/** 고를 수 있는 GPU 종류(NVIDIA 만) — 강사·보조강사 */
export async function listRunpodGpuTypes(viewer: Viewer, courseId: string): Promise<GpuType[]> {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  course(courseId);
  return cachedList(courseId, 'gpu');
}

/** 네트워크 볼륨을 만들 수 있는 데이터센터 — 강사·보조강사 */
export async function listRunpodDatacenters(viewer: Viewer, courseId: string): Promise<DataCenter[]> {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  course(courseId);
  return cachedList(courseId, 'dc');
}

/** 과정 실습 방식(권한 확인 없음 — 소켓 course:join 이 소속을 본 뒤 돌려준다) */
export const labBackendOf = (courseId: string): LabBackend => (course(courseId).labBackend === 'runpod' ? 'runpod' : 'client');

/** 서버 안에서만(권한 확인 없음) — 파드 수명·정리기가 쓴다. S3 비밀 키 평문은 따로(runpodS3Secret) */
export function runpodSettingsFor(courseId: string): RunpodSettings {
  return toSettings(courseId, course(courseId).labBackend, runpodRow(courseId));
}

/** 저장된 S3 비밀 키(평문, 서버 안에서만). 없거나 풀 수 없으면 null */
export function runpodS3Secret(courseId: string): string | null {
  const enc = runpodRow(courseId)?.s3SecretEnc;
  return enc ? open(courseId, 'runpod', 's3', enc) : null;
}

// ── 검증 ─────────────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function int(v: unknown, label: string, unit: string, lim: readonly [number, number]): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lim[0] || v > lim[1]) throw new CourseError(400, range(label, unit, lim));
  return v;
}

function cleanText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function cleanEndpoint(v: string): string {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new CourseError(400, BAD_S3);
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) throw new CourseError(400, BAD_S3);
  return u.origin;
}

function cleanPrefix(v: unknown): string {
  const s = cleanText(v).replace(/^\/+|\/+$/g, '');
  if (!s) return RUNPOD_DEFAULTS.s3Prefix;
  const segs = s.split('/');
  if (s.length > 128 || !segs.every((x) => PREFIX_SEG_RE.test(x) && x !== '.' && x !== '..')) throw new CourseError(400, BAD_S3);
  return segs.join('/');
}

function cleanGpuTypes(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > RUNPOD_LIMITS.gpuTypes) throw new CourseError(400, BAD_GPU_TYPES);
  const out: string[] = [];
  for (const x of v) {
    const s = cleanText(x);
    if (!GPU_ID_RE.test(s)) throw new CourseError(400, BAD_GPU_TYPES);
    if (!isNvidiaGpu(s)) throw new CourseError(400, NVIDIA_ONLY);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * 연결 시험용 — 저장하지 않은 S3 칸(화면의 고치는 중인 값). 빠진 칸은 저장된 값, 비밀 키를 비우면 저장된 비밀 키. 검사는 저장과 같다
 * (형식·공개 주소 — SSRF). 비밀 키 평문은 서버 안에서만. 형식이 틀리면 CourseError 400
 */
export async function resolveS3Draft(courseId: string, raw: unknown): Promise<{ endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; prefix: string }> {
  const cur = toSettings(courseId, course(courseId).labBackend, runpodRow(courseId));
  const s = isObj(raw) ? raw : {};
  const pick = (k: string, fallback: string) => (s[k] !== undefined ? cleanText(s[k]) : fallback);
  const endpointRaw = pick('endpoint', cur.s3?.endpoint ?? '');
  const bucket = pick('bucket', cur.s3?.bucket ?? '');
  const accessKeyId = pick('accessKeyId', cur.s3?.accessKeyId ?? '');
  const region = pick('region', cur.s3?.region ?? '') || RUNPOD_DEFAULTS.s3Region;
  const secret = cleanText(s.secretAccessKey) || runpodS3Secret(courseId) || '';
  if (!endpointRaw || !bucket || !accessKeyId || !secret) throw new CourseError(400, S3_REQUIRED);
  if (!BUCKET_RE.test(bucket) || !REGION_RE.test(region) || !ACCESS_KEY_RE.test(accessKeyId) || !SECRET_RE.test(secret)) throw new CourseError(400, BAD_S3);
  const endpoint = cleanEndpoint(endpointRaw);
  const prefix = s.prefix !== undefined ? cleanPrefix(s.prefix) : (cur.s3?.prefix ?? RUNPOD_DEFAULTS.s3Prefix);
  try {
    await assertS3Endpoint(endpoint, bucket);
  } catch (e) {
    if (e instanceof S3EndpointError) throw new CourseError(400, S3_ENDPOINT_NOT_PUBLIC);
    throw e;
  }
  return { endpoint, bucket, region, accessKeyId, secretAccessKey: secret, prefix };
}

const FIELDS = ['image', 'gpuTypes', 'cloudType', 'communityFallback', 'diskGb', 'persistence', 's3', 'volume', 'idleMinutes', 'budgetUsd', 'maxPods', 'maxHours', 'selfStart'] as const;

/**
 * 저장(강사만). input 은 RunpodSettings 모양의 일부 — s3.secretAccessKey 를 비워 두면 저장된 비밀 키를 그대로 쓴다.
 * 이미지를 CPU↔GPU 로 바꾸며 diskGb 를 주지 않으면 새 이미지의 기본 디스크로.
 */
export async function saveRunpodSettings(viewer: Viewer, courseId: string, input: unknown, opts: Opts = {}): Promise<RunpodSettings> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  const c = course(courseId);
  if (!isObj(input)) throw new CourseError(400, 'Invalid body');
  const row = runpodRow(courseId);
  const cur = toSettings(courseId, c.labBackend, row);
  const has = (k: string) => input[k] !== undefined;

  const image = has('image') ? cleanText(input.image) : cur.image;
  const info = RUNPOD_IMAGES.find((i) => i.image === image);
  if (!info) throw new CourseError(400, BAD_IMAGE);
  const gpu = info.flavor === 'gpu';

  const gpuTypes = has('gpuTypes') ? cleanGpuTypes(input.gpuTypes) : cur.gpuTypes;
  if (gpu && gpuTypes.length === 0) throw new CourseError(400, GPU_TYPES_REQUIRED);

  const cloudIn = has('cloudType') ? input.cloudType : cur.cloudType;
  if (cloudIn !== 'SECURE' && cloudIn !== 'COMMUNITY') throw new CourseError(400, 'Invalid cloud type');
  // 첫 클라우드는 늘 보안 클라우드(2026-11-02 결정 — 커뮤니티는 "커뮤니티 클라우드도 시도" 넘어가기로만). 옛 COMMUNITY 값은 마이그레이션 0020 이 SECURE 로 바꿨다
  const cloudType: RunpodCloud = 'SECURE';
  const fallbackIn = has('communityFallback') ? input.communityFallback : cur.communityFallback;
  if (typeof fallbackIn !== 'boolean') throw new CourseError(400, 'Expected boolean');

  const flavorChanged = runpodImageInfo(cur.image)?.flavor !== info.flavor;
  const diskLim = gpu ? RUNPOD_LIMITS.diskGbGpu : RUNPOD_LIMITS.diskGbCpu;
  const diskGb = has('diskGb') ? int(input.diskGb, '디스크', 'GB', diskLim) : flavorChanged ? defaultDisk(image) : int(cur.diskGb, '디스크', 'GB', diskLim);

  const persistence = has('persistence') ? input.persistence : cur.persistence;
  if (persistence !== 'none' && persistence !== 's3' && persistence !== 'volume') throw new CourseError(400, 'Invalid persistence');
  // CPU 파드는 보안 클라우드만, 네트워크 볼륨은 보안 클라우드에서만 붙는다 — 그때는 커뮤니티로 넘어가지 않음으로 저장
  const communityFallback = gpu && fallbackIn && persistence !== 'volume';

  // S3 칸: 보존 방식이 s3 일 때만 검증·저장, 다른 방식이면 지운다(쓰지 않는 자격증명을 남겨 두지 않는다)
  let secretChanged = false;
  const s3Set: Partial<Row> = { s3Endpoint: null, s3Bucket: null, s3Region: null, s3AccessKeyId: null, s3SecretEnc: null, s3SecretLast4: null, s3Prefix: null };
  if (persistence === 's3') {
    const s = isObj(input.s3) ? input.s3 : {};
    const pick = (k: string, fallback: string) => (s[k] !== undefined ? cleanText(s[k]) : fallback);
    const endpointRaw = pick('endpoint', cur.s3?.endpoint ?? '');
    const bucket = pick('bucket', cur.s3?.bucket ?? '');
    const accessKeyId = pick('accessKeyId', cur.s3?.accessKeyId ?? '');
    const region = pick('region', cur.s3?.region ?? '') || RUNPOD_DEFAULTS.s3Region;
    const secret = cleanText(s.secretAccessKey);
    const keepSecret = !secret && cur.s3?.hasSecret && !cur.s3.unreadable;
    secretChanged = !!secret;
    if (!endpointRaw || !bucket || !accessKeyId || (!secret && !keepSecret)) throw new CourseError(400, S3_REQUIRED);
    if (!BUCKET_RE.test(bucket) || !REGION_RE.test(region) || !ACCESS_KEY_RE.test(accessKeyId) || (secret && !SECRET_RE.test(secret))) throw new CourseError(400, BAD_S3);
    Object.assign(s3Set, {
      s3SecretEnc: row?.s3SecretEnc ?? null,
      s3SecretLast4: row?.s3SecretLast4 ?? null,
      s3Endpoint: cleanEndpoint(endpointRaw),
      s3Bucket: bucket,
      s3Region: region,
      s3AccessKeyId: accessKeyId,
      s3Prefix: s.prefix !== undefined ? cleanPrefix(s.prefix) : (cur.s3?.prefix ?? RUNPOD_DEFAULTS.s3Prefix),
      ...(secret ? { s3SecretEnc: seal(courseId, 'runpod', 's3', secret), s3SecretLast4: secret.slice(-4) } : {}),
    });
  }

  const volSet: Partial<Row> = {};
  if (persistence === 'volume') {
    const v = isObj(input.volume) ? input.volume : {};
    const dataCenterId = v.dataCenterId !== undefined ? cleanText(v.dataCenterId) : (cur.volume?.dataCenterId ?? '');
    if (!dataCenterId) throw new CourseError(400, VOLUME_REQUIRED);
    if (!DATACENTER_RE.test(dataCenterId)) throw new CourseError(400, BAD_VOLUME);
    const sizeGb = v.sizeGb !== undefined ? int(v.sizeGb, '볼륨 크기', 'GB', RUNPOD_LIMITS.volumeSizeGb) : (cur.volume?.sizeGb ?? RUNPOD_DEFAULTS.volumeSizeGb);
    Object.assign(volSet, { volumeDataCenterId: dataCenterId, volumeSizeGb: sizeGb });
  }

  // S3 주소 검사(SSRF — 공개 https·내부 주소 아님, s3.ts). 주소·버킷이 바뀌었거나 새로 S3 로 바꿀 때만 이름을 푼다
  if (persistence === 's3' && (s3Set.s3Endpoint !== cur.s3?.endpoint || s3Set.s3Bucket !== cur.s3?.bucket || cur.persistence !== 's3')) {
    try {
      await assertS3Endpoint(s3Set.s3Endpoint!, s3Set.s3Bucket!);
    } catch (e) {
      if (e instanceof S3EndpointError) throw new CourseError(400, S3_ENDPOINT_NOT_PUBLIC);
      throw e;
    }
  }

  // RunPod 목록 대조(저장된 키 필요) — 바뀐 경우에만 묻는다(그대로 다시 저장할 때는 네트워크 없이)
  if (gpu && (flavorChanged || JSON.stringify(gpuTypes) !== JSON.stringify(cur.gpuTypes))) {
    const known = new Set((await cachedList(courseId, 'gpu')).map((g) => g.id));
    if (gpuTypes.some((g) => !known.has(g))) throw new CourseError(400, GPU_NOT_IN_LIST);
  }
  if (persistence === 'volume' && (volSet.volumeDataCenterId !== cur.volume?.dataCenterId || cur.persistence !== 'volume')) {
    const dcs = await cachedList(courseId, 'dc');
    if (!dcs.some((d) => d.id === volSet.volumeDataCenterId)) throw new CourseError(400, VOLUME_DC_NO_STORAGE);
  }

  const idleMinutes = has('idleMinutes') ? int(input.idleMinutes, '유휴 자동 정지', '분', RUNPOD_LIMITS.idleMinutes) : cur.idleMinutes;
  const maxPods = has('maxPods') ? int(input.maxPods, '최대 동시 파드 수', '개', RUNPOD_LIMITS.maxPods) : cur.maxPods;
  const maxHours = has('maxHours') ? int(input.maxHours, '파드 최대 수명', '시간', RUNPOD_LIMITS.maxHours) : cur.maxHours;
  let budgetUsd = cur.budgetUsd;
  if (has('budgetUsd')) {
    const b = input.budgetUsd;
    const [lo, hi] = RUNPOD_LIMITS.budgetUsd;
    if (typeof b !== 'number' || !Number.isFinite(b) || b < lo || b > hi) throw new CourseError(400, range('과정 예산', '달러', RUNPOD_LIMITS.budgetUsd));
    budgetUsd = Math.round(b * 100) / 100;
  }
  const selfStart = has('selfStart') ? input.selfStart : cur.selfStart;
  if (typeof selfStart !== 'boolean') throw new CourseError(400, 'Expected boolean');

  const values = {
    courseId, image, gpuTypes, cloudType, communityFallback, diskGb, persistence, idleMinutes, budgetUsd, maxPods, maxHours, selfStart,
    ...s3Set, ...volSet, updatedAt: Date.now(),
  } as typeof courseRunpod.$inferInsert;
  getDb().insert(courseRunpod).values(values).onConflictDoUpdate({ target: courseRunpod.courseId, set: values }).run();

  const next = toSettings(courseId, c.labBackend, runpodRow(courseId));
  // S3 보존으로 바꿨거나 S3 칸이 바뀌면 자료·pyproject 를 미리 올린다(기다리지 않음 — delivery.ts 가 이 파일을 import 하므로 늦게)
  if (next.persistence === 's3' && (JSON.stringify(cur.s3) !== JSON.stringify(next.s3) || cur.persistence !== 's3' || secretChanged))
    void import('./delivery').then((d) => d.kickDeliveryUpload(courseId)).catch(() => {});
  const changed = FIELDS.filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(next[k]) || (k === 's3' && secretChanged));
  // "교육생이 직접 열기"가 바뀌면 열려 있는 학습 화면이 "실습 열기"를 새로 고침 없이 켜고 끈다(runpod:started 를 받으면 내 상태를 다시 묻는다)
  if (changed.includes('selfStart') && c.labBackend === 'runpod') emitToRoom('course:' + courseId, 'runpod:started', { courseId, started: next.started, selfStart: next.selfStart });
  if (changed.length || !row) {
    recordAudit({
      actor: viewer, ip: opts.ip, courseId, action: 'runpod.settings_saved', targetType: 'course', targetId: courseId,
      summary: 'RunPod 실습 설정을 저장했어요', meta: { changed: changed.slice() },
    });
  }
  return next;
}

/** 실습 방식 바꾸기(강사만). 지금 켜진 파드·자리는 건드리지 않는다 — 다음 열기부터 */
export function setLabBackend(viewer: Viewer, courseId: string, backend: unknown, opts: Opts = {}): { labBackend: LabBackend } {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (backend !== 'client' && backend !== 'runpod') throw new CourseError(400, 'Invalid lab backend');
  const c = course(courseId);
  if (c.labBackend === backend) return { labBackend: backend };
  if (backend === 'runpod') {
    const hasKey = !!getDb().select({ c: courseKeys.courseId }).from(courseKeys).where(and(eq(courseKeys.courseId, courseId), eq(courseKeys.provider, 'runpod'))).get();
    if (!hasKey || !runpodRow(courseId)) throw new CourseError(400, RUNPOD_NOT_READY);
  }
  getDb().update(courses).set({ labBackend: backend }).where(eq(courses.id, courseId)).run();
  recordAudit({
    actor: viewer, ip: opts.ip, courseId, action: 'course.settings', targetType: 'course', targetId: courseId,
    summary: `실습 방식을 ${backend === 'runpod' ? 'RunPod 으로' : '교육생 PC 로'} 바꿨어요`, meta: { changed: ['labBackend'], labBackend: backend },
  });
  notifyCourseChanged(courseId);
  // 과정 방(교육생 포함) — 열려 있는 학습 화면이 새로 고침 없이 실습 칸을 바꾼다
  emitToRoom('course:' + courseId, 'course:lab_backend', { courseId, labBackend: backend });
  return { labBackend: backend };
}
