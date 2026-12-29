// 파드에 보낼 실습 자료·실습 환경 파일·작업 스냅샷 주소(spec "작업 보존"·"실습 자료·pyproject 전달"). 파드에는 서명 URL 만 간다.
// 모드:
//  - 's3'     보존 방식이 S3: 자료 tar.gz·pyproject·uv.lock 을 내용 주소 키(<prefix>/<course>/shared/<종류>-<지문>)로 올리고
//             presigned GET 을, 교육생 스냅샷 <prefix>/<course>/<user>/workspace.tar.gz 의 presigned GET·PUT 을 준다(7일).
//             WS_RESTORE_FRESH_CODES='404 403'(없는 키에 403 을 주는 저장소가 있다).
//             올리기: 자료·pyproject 가 바뀌거나 S3 로 바꾸면 미리(kickDeliveryUpload — 기다리지 않음), 파드를 열 때는 빠진 것만.
//             열기는 50MB 넘는 올리기를 기다리지 않는다 — 아직이면 WS_SHARED_URL 없이 열고 status.shared='uploading'(화면: MATERIALS_UPLOADING).
//             올리기 실패도 열기를 막지 않는다(status 'failed' + 로그) — 스냅샷 보존은 그대로 된다.
//             올린 키 기억: 60초 안이면 믿고 그 뒤에는 HEAD 로 다시 확인(수명 규칙·운영자가 지웠을 수 있다), 최대 500개(LRU).
//  - 'public' S3 가 아니고 AXLAB_PUBLIC_URL 이 공개 https(사설 IP·localhost·.local/.lan/.internal 아님): 서버의 서명 주소
//             GET /api/runpod/fetch/<token>(HMAC — 과정·교육생·종류·버전·만료 7일). 바뀐 뒤에도 이전 버전은 마지막으로 내준 뒤 24시간
//             받을 수 있다(다시 켜지는 파드가 404 를 받지 않게 — 데이터 폴더 runpod-fetch/ 에 하드 링크·사본). 스냅샷 주소는 없다.
//  - 'none'   그 밖: 주소 없음(자료·pyproject 는 파드에 못 보낸다 — deliveryStatus 의 reason 으로 설정 화면이 까닭을 알린다).
// 자료: 과정 실습 자료(materials.ts) — 실습 기능이 꺼진 과정이면 보내지 않는다. WS_SHARED_VERSION = v<버전>-<sha256 앞 12자>.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { eq } from 'drizzle-orm';
import { resolveSecret } from '../auth';
import { CourseError, requireCourseRole } from '../courses';
import { dataDir, getDb } from '../db';
import { courses } from '../db/schema';
import { courseFeatures } from '../features';
import { publicUrl } from '../lab-mode';
import { log } from '../log';
import { currentMaterials, currentMaterialsFile, materialsStream, type MaterialsInfo } from '../materials';
import type { Viewer } from '../viewer';
import { practicePyproject } from './pyproject';
import { defaultPathStyle, isBlockedAddress, presign, s3ErrorCode, s3Request, testS3, type S3Config, type S3TestResult } from './s3';
import { resolveS3Draft, runpodS3Secret, runpodSettingsFor } from './settings';

export const DELIVERY_EXPIRES_SEC = 604800;
export const RESTORE_FRESH_CODES = '404 403';
/** 열기가 기다려 주는 자료 크기 상한 — 넘으면 미리 올리기에 맡기고 자료 없이 연다 */
export const INLINE_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
let inlineMax = INLINE_UPLOAD_MAX_BYTES;
/** 시험용 — 상한 바꾸기(null = 원래대로) */
export function setInlineUploadMaxForTests(n: number | null): void {
  inlineMax = n ?? INLINE_UPLOAD_MAX_BYTES;
}
/** 바뀐 뒤 이전 버전을 공개 주소로 더 내주는 시간 */
export const PUBLIC_RETAIN_MS = 24 * 60 * 60 * 1000;
export const S3_UNREADABLE = 'S3 비밀 키를 읽을 수 없어요. 과정 설정에서 S3 비밀 키를 다시 저장해 주세요';
export const S3_NOT_CONFIGURED = 'S3 보존 설정이 없어요';
/** 화면 문구(Task 5) — status.shared 가 uploading 일 때 */
export const MATERIALS_UPLOADING = '자료를 올리는 중이에요 — 잠시 뒤 다시 열면 받아요';

export type DeliveryMode = 's3' | 'public' | 'none';
/** none 모드의 까닭(설정 화면 안내용) */
export type DeliveryReason = 'no_public_url' | 'public_url_not_https' | 'public_url_private';
/** 항목 상태: 보낼 것 없음 / 주소 있음 / S3 로 올리는 중 / 올리기 실패 / 아직 시작 안 함(deliveryStatus 만) */
export type DeliveryItemState = 'none' | 'ready' | 'uploading' | 'failed' | 'pending';

export interface DeliveryEnv {
  mode: DeliveryMode;
  /** 파드 env 가 아님 — 열기 응답·화면용 */
  status: { shared: DeliveryItemState; pyproject: DeliveryItemState };
  WS_SHARED_URL?: string;
  WS_SHARED_VERSION?: string;
  WS_PYPROJECT_URL?: string;
  WS_UVLOCK_URL?: string;
  WS_RESTORE_URL?: string;
  WS_UPLOAD_URL?: string;
  WS_RESTORE_FRESH_CODES?: string;
}

export type FetchKind = 'shared' | 'pyproject' | 'uvlock';

// ── S3 설정·키 ─────────────────────────────────────────────────────────────

/** 과정의 S3 설정(보존 방식이 s3 일 때만). 비밀 키를 풀 수 없으면 CourseError — 조용히 보존 없이 열면 작업을 잃는다 */
export function courseS3(courseId: string): { cfg: S3Config; prefix: string } | null {
  const s = runpodSettingsFor(courseId);
  if (s.persistence !== 's3' || !s.s3) return null;
  const secret = runpodS3Secret(courseId);
  if (!secret) throw new CourseError(400, S3_UNREADABLE);
  return {
    cfg: {
      endpoint: s.s3.endpoint, bucket: s.s3.bucket, region: s.s3.region, accessKeyId: s.s3.accessKeyId, secretAccessKey: secret,
      pathStyle: defaultPathStyle(s.s3.endpoint, s.s3.bucket),
    },
    prefix: s.s3.prefix,
  };
}

const SEG_RE = /^[A-Za-z0-9_-]{1,128}$/;
// 키 조각은 id 모양만 그대로, 그 밖은 지문으로(슬래시·.. 로 다른 교육생 경로를 가리킬 수 없게)
const seg = (s: string) => (SEG_RE.test(s) ? s : 'h' + createHmac('sha256', 'axlab-s3-seg').update(s).digest('hex').slice(0, 32));

export const workspaceKey = (prefix: string, courseId: string, userId: string) => `${prefix}/${seg(courseId)}/${seg(userId)}/workspace.tar.gz`;
const sharedKey = (prefix: string, courseId: string, name: string) => `${prefix}/${seg(courseId)}/shared/${name}`;

const sharedVersion = (m: Pick<MaterialsInfo, 'version' | 'sha256'>) => `v${m.version}-${m.sha256.slice(0, 12)}`;

function materialsFor(courseId: string): MaterialsInfo | null {
  if (courseFeatures(courseId)?.practice === false) return null;
  return currentMaterials(courseId);
}

// ── S3 올리기 ───────────────────────────────────────────────────────────────

const READY_TRUST_MS = 60_000;
const UPLOAD_CACHE_MAX = 500;

interface Upload {
  state: 'uploading' | 'ready' | 'failed';
  at: number;
  promise: Promise<void>;
}
const uploads = new Map<string, Upload>(); // 넣은 순서 = 오래 안 쓴 순서(LRU)

/** 시험용 — 올린 키 기억을 비운다(서버 재시작 흉내) */
export function resetDeliveryCacheForTests(): void {
  uploads.clear();
}

/** 시험용 — 지금 진행 중인 올리기가 다 끝날 때까지 */
export async function uploadsIdleForTests(): Promise<void> {
  await Promise.all([...uploads.values()].map((u) => u.promise));
}

const uploadId = (cfg: S3Config, key: string) => `${cfg.endpoint}|${cfg.bucket}|${cfg.accessKeyId}|${key}`;
function remember(id: string, u: Upload): void {
  uploads.delete(id);
  uploads.set(id, u);
  while (uploads.size > UPLOAD_CACHE_MAX) uploads.delete(uploads.keys().next().value!);
}

type Body = { data: Buffer } | { open: () => { stream: Readable; length: number } | null };

async function headOk(cfg: S3Config, key: string, size: number): Promise<boolean> {
  try {
    const r = await s3Request(presign(cfg, 'HEAD', key, 300), 'HEAD');
    return r.status === 200 && Number(r.headers['content-length']) === size;
  } catch {
    return false;
  }
}

function startUpload(cfg: S3Config, key: string, size: number, body: Body): Upload {
  const u: Upload = { state: 'uploading', at: Date.now(), promise: Promise.resolve() };
  u.promise = (async () => {
    if (await headOk(cfg, key, size)) return;
    let src: { data: Buffer } | { stream: Readable; length: number };
    if ('data' in body) src = body;
    else {
      const o = body.open();
      if (!o) throw new Error('source changed');
      src = o;
    }
    const put = await s3Request(presign(cfg, 'PUT', key, 3600), 'PUT', src);
    if (put.status < 200 || put.status >= 300) throw new Error(`S3 PUT ${s3ErrorCode(put)}`);
  })().then(
    () => {
      u.state = 'ready';
      u.at = Date.now();
    },
    (e: Error) => {
      u.state = 'failed';
      u.at = Date.now();
      log.warn('runpod s3 upload failed', { key, error: e.message });
    },
  );
  remember(uploadId(cfg, key), u);
  return u;
}

/**
 * 키가 S3 에 있게 한다. wait=false 면 올리는 중일 때 기다리지 않는다. 결과 = 지금 상태.
 * ready 는 60초 안이면 믿고, 지나면 HEAD 로 다시 확인한다(없어졌으면 다시 올린다). failed 는 다음 부를 때 다시 시도.
 */
async function ensureObject(cfg: S3Config, key: string, size: number, body: Body, wait: boolean): Promise<Upload['state']> {
  const id = uploadId(cfg, key);
  let u = uploads.get(id);
  if (u?.state === 'ready') {
    if (Date.now() - u.at < READY_TRUST_MS) {
      remember(id, u);
      return 'ready';
    }
    if (await headOk(cfg, key, size)) {
      u.at = Date.now();
      remember(id, u);
      return 'ready';
    }
    u = undefined;
  }
  if (!u || u.state === 'failed') u = startUpload(cfg, key, size, body);
  if (wait) await u.promise;
  return u.state;
}

/** 지금 상태만(네트워크 없음) — 화면용 */
const peekUpload = (cfg: S3Config, key: string): DeliveryItemState => uploads.get(uploadId(cfg, key))?.state ?? 'pending';

interface SharedItem {
  key: string;
  size: number;
  body: Body;
}

/** S3 로 보낼 것들(자료·pyproject·uv.lock) — 키·크기·내용 */
function sharedItems(courseId: string, prefix: string): { materials: (SharedItem & { m: MaterialsInfo }) | null; py: SharedItem[] } {
  const m = materialsFor(courseId);
  const materials = m
    ? {
        m,
        key: sharedKey(prefix, courseId, `materials-${m.sha256}.tar.gz`),
        size: m.size,
        body: {
          open: () => {
            const s = materialsStream(courseId);
            // 사이에 새 버전이 올라왔으면 이번 키에 다른 내용을 넣지 않는다
            if (!s || s.sha256 !== m.sha256) {
              void s?.stream.cancel();
              return null;
            }
            return { stream: Readable.fromWeb(s.stream as NodeWebReadableStream<Uint8Array>), length: s.size };
          },
        },
      }
    : null;
  const p = practicePyproject(courseId);
  const py: SharedItem[] = [];
  if (p) {
    const data = Buffer.from(p.pyproject, 'utf8');
    py.push({ key: sharedKey(prefix, courseId, `pyproject-${p.version}.toml`), size: data.length, body: { data } });
    if (p.uvLock !== null) {
      const lock = Buffer.from(p.uvLock, 'utf8');
      py.push({ key: sharedKey(prefix, courseId, `uv-${p.version}.lock`), size: lock.length, body: { data: lock } });
    }
  }
  return { materials, py };
}

/** 자료·pyproject 가 바뀌었거나 S3 로 바꿨을 때 미리 올리기 시작(기다리지 않음, 던지지 않음). S3 보존이 아니면 아무것도 안 함 */
export function kickDeliveryUpload(courseId: string): void {
  let s3: ReturnType<typeof courseS3>;
  try {
    s3 = courseS3(courseId);
  } catch {
    return;
  }
  if (!s3) return;
  const { materials, py } = sharedItems(courseId, s3.prefix);
  for (const it of [...(materials ? [materials] : []), ...py]) void ensureObject(s3.cfg, it.key, it.size, it.body, false);
}

async function s3Env(courseId: string, userId: string, s3: { cfg: S3Config; prefix: string }): Promise<DeliveryEnv> {
  const { cfg, prefix } = s3;
  const env: DeliveryEnv = { mode: 's3', status: { shared: 'none', pyproject: 'none' } };
  const { materials, py } = sharedItems(courseId, prefix);
  if (materials) {
    const st = await ensureObject(cfg, materials.key, materials.size, materials.body, materials.size <= inlineMax);
    env.status.shared = st;
    if (st === 'ready') {
      env.WS_SHARED_URL = presign(cfg, 'GET', materials.key, DELIVERY_EXPIRES_SEC);
      env.WS_SHARED_VERSION = sharedVersion(materials.m);
    }
  }
  if (py.length) {
    const states = await Promise.all(py.map((it) => ensureObject(cfg, it.key, it.size, it.body, true)));
    // pyproject 와 uv.lock 은 함께만(락 없이 보내면 다른 해석으로 깔린다)
    const bad = states.find((s) => s !== 'ready');
    env.status.pyproject = bad ?? 'ready';
    if (!bad) {
      env.WS_PYPROJECT_URL = presign(cfg, 'GET', py[0].key, DELIVERY_EXPIRES_SEC);
      if (py[1]) env.WS_UVLOCK_URL = presign(cfg, 'GET', py[1].key, DELIVERY_EXPIRES_SEC);
    }
  }
  const ws = workspaceKey(prefix, courseId, userId);
  env.WS_RESTORE_URL = presign(cfg, 'GET', ws, DELIVERY_EXPIRES_SEC);
  env.WS_UPLOAD_URL = presign(cfg, 'PUT', ws, DELIVERY_EXPIRES_SEC);
  env.WS_RESTORE_FRESH_CODES = RESTORE_FRESH_CODES;
  return env;
}

// ── 공개 주소 서명 토큰 ─────────────────────────────────────────────────────────

interface TokenPayload {
  c: string; // courseId
  u: string; // userId
  k: FetchKind;
  v: string; // 버전
  e: number; // 만료(ms)
}

let tokenKeyCache: { secret: string; key: Buffer } | null = null;
function tokenKey(): Buffer {
  const secret = resolveSecret();
  if (tokenKeyCache?.secret !== secret) tokenKeyCache = { secret, key: Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'axlab:runpod-fetch:v1', 32)) };
  return tokenKeyCache.key;
}

const b64u = (b: Buffer) => b.toString('base64url');
const mac = (body: string) => createHmac('sha256', tokenKey()).update(body, 'utf8').digest();

export function signFetchToken(p: { courseId: string; userId: string; kind: FetchKind; version: string; now?: number }): string {
  const payload: TokenPayload = { c: p.courseId, u: p.userId, k: p.kind, v: p.version, e: (p.now ?? Date.now()) + DELIVERY_EXPIRES_SEC * 1000 };
  const body = b64u(Buffer.from(JSON.stringify(payload), 'utf8'));
  return `${body}.${b64u(mac(body))}`;
}

/** 서명·만료 확인(버전 비교는 openFetch 가). 틀리면 null */
export function verifyFetchToken(token: string, now = Date.now()): TokenPayload | null {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  // 문자열로 비교 — base64url 마지막 글자의 남는 비트만 다른 꼴(같은 바이트로 풀림)도 거부한다
  const got = Buffer.from(parts[1], 'utf8');
  const want = Buffer.from(b64u(mac(parts[0])), 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let p: TokenPayload;
  try {
    p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as TokenPayload;
  } catch {
    return null;
  }
  if (!p || typeof p.c !== 'string' || typeof p.u !== 'string' || typeof p.v !== 'string' || typeof p.e !== 'number') return null;
  if (p.k !== 'shared' && p.k !== 'pyproject' && p.k !== 'uvlock') return null;
  if (now >= p.e) return null;
  return p;
}

const PRIVATE_NAME_RE = /(^|\.)(localhost|local|lan|internal|home\.arpa)$/i;

/** 공개 주소 모드를 쓸 수 있나: AXLAB_PUBLIC_URL 이 https 이고 RunPod 에서 닿을 모양(사설 IP·내부 이름 아님) */
function publicOrigin(): { url: URL } | { reason: DeliveryReason } {
  const u = publicUrl(process.env);
  if (!u) return { reason: 'no_public_url' };
  if (u.protocol !== 'https:') return { reason: 'public_url_not_https' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) ? isBlockedAddress(host) : PRIVATE_NAME_RE.test(host) || !host.includes('.')) return { reason: 'public_url_private' };
  return { url: u };
}

// 이전 버전 보관(공개 주소 모드): runpod-fetch/<course>/<kind>-<version>. 내줄 때마다 mtime 을 새로 해 두고, 지금 버전이 아니면 24시간 뒤 지운다.
const VERSION_RE = /^[A-Za-z0-9-]{1,64}$/;
const retainDir = (courseId: string) => join(dataDir(), 'runpod-fetch', seg(courseId));
const retainPath = (courseId: string, kind: FetchKind, version: string) => join(retainDir(courseId), `${kind}-${version}`);

function retain(courseId: string, kind: FetchKind, version: string, fill: (path: string) => void): void {
  if (!VERSION_RE.test(version)) return;
  try {
    const p = retainPath(courseId, kind, version);
    if (existsSync(p)) {
      const t = new Date();
      utimesSync(p, t, t);
      return;
    }
    mkdirSync(retainDir(courseId), { recursive: true });
    fill(p);
  } catch (e) {
    log.warn('runpod fetch retain failed', { courseId, kind, error: (e as Error).message });
  }
}

function retainMaterials(courseId: string, version: string): void {
  retain(courseId, 'shared', version, (p) => {
    const f = currentMaterialsFile(courseId);
    if (!f || sharedVersion(f) !== version) return;
    try {
      linkSync(f.path, p); // 같은 디스크면 공간을 더 쓰지 않는다 — materials.ts 가 원본을 지워도 남는다
    } catch {
      copyFileSync(f.path, p);
    }
    const t = new Date();
    utimesSync(p, t, t);
  });
}

/** 지금 버전이 아니고 마지막으로 내준 지 24시간 지난 보관본 지우기(던지지 않음) */
function sweepRetained(courseId: string, now = Date.now()): void {
  const dir = retainDir(courseId);
  if (!existsSync(dir)) return;
  const m = materialsFor(courseId);
  const py = practicePyproject(courseId);
  const keep = new Set<string>();
  if (m) keep.add(`shared-${sharedVersion(m)}`);
  if (py) keep.add(`pyproject-${py.version}`).add(`uvlock-${py.version}`);
  try {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (!keep.has(n) && now - statSync(p).mtimeMs >= PUBLIC_RETAIN_MS) unlinkSync(p);
    }
  } catch (e) {
    log.warn('runpod fetch sweep failed', { courseId, error: (e as Error).message });
  }
}

function publicEnv(courseId: string, userId: string, base: URL): DeliveryEnv {
  const url = (kind: FetchKind, version: string) => new URL(`/api/runpod/fetch/${signFetchToken({ courseId, userId, kind, version })}`, base).toString();
  const env: DeliveryEnv = { mode: 'public', status: { shared: 'none', pyproject: 'none' } };
  sweepRetained(courseId);
  const m = materialsFor(courseId);
  if (m) {
    const v = sharedVersion(m);
    retainMaterials(courseId, v);
    env.WS_SHARED_URL = url('shared', v);
    env.WS_SHARED_VERSION = v;
    env.status.shared = 'ready';
  }
  const py = practicePyproject(courseId);
  if (py) {
    retain(courseId, 'pyproject', py.version, (p) => writeFileSync(p, py.pyproject, 'utf8'));
    env.WS_PYPROJECT_URL = url('pyproject', py.version);
    if (py.uvLock !== null) {
      const lock = py.uvLock;
      retain(courseId, 'uvlock', py.version, (p) => writeFileSync(p, lock, 'utf8'));
      env.WS_UVLOCK_URL = url('uvlock', py.version);
    }
    env.status.pyproject = 'ready';
  }
  return env;
}

/** 보관본(지금 버전이 아님)을 24시간 안이면 연다 */
function openRetained(courseId: string, kind: FetchKind, version: string): { stream: ReadableStream<Uint8Array>; size: number } | null {
  if (!VERSION_RE.test(version)) return null;
  const p = retainPath(courseId, kind, version);
  try {
    const st = statSync(p);
    if (Date.now() - st.mtimeMs >= PUBLIC_RETAIN_MS) return null;
    return { stream: Readable.toWeb(createReadStream(p)) as unknown as ReadableStream<Uint8Array>, size: st.size };
  } catch {
    return null;
  }
}

/**
 * 서명 주소로 받기(GET /api/runpod/fetch/<token>). 공개 주소 모드가 아니거나, 서명·만료가 틀리거나, 과정이 RunPod 가 아니거나,
 * 버전이 지금도 아니고 24시간 보관본도 없으면 404(무엇이 틀렸는지 알리지 않는다). 권한 확인은 토큰 자체.
 */
export function openFetch(token: string): Response {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  if (!('url' in publicOrigin())) return notFound();
  const p = verifyFetchToken(token);
  if (!p) return notFound();
  const c = getDb().select({ labBackend: courses.labBackend }).from(courses).where(eq(courses.id, p.c)).get();
  if (c?.labBackend !== 'runpod') return notFound();
  const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
  const type = p.k === 'shared' ? 'application/gzip' : 'text/plain; charset=utf-8';
  if (p.k === 'shared') {
    const m = materialsFor(p.c);
    if (!m) return notFound(); // 자료를 지웠거나 실습 기능을 껐으면 이전 버전도 내주지 않는다
    if (sharedVersion(m) === p.v) {
      const s = materialsStream(p.c);
      if (s && sharedVersion(s) === p.v) return new Response(s.stream, { headers: { ...headers, 'content-type': type, 'content-length': String(s.size) } });
      void s?.stream.cancel();
    }
  } else {
    const py = practicePyproject(p.c);
    if (py?.version === p.v) {
      const text = p.k === 'pyproject' ? py.pyproject : py.uvLock;
      if (text === null) return notFound();
      return new Response(text, { headers: { ...headers, 'content-type': type } });
    }
  }
  const old = openRetained(p.c, p.k, p.v);
  if (!old) return notFound();
  return new Response(old.stream, { headers: { ...headers, 'content-type': type, 'content-length': String(old.size) } });
}

// ── 파드 env·화면 상태 ─────────────────────────────────────────────────────────

/**
 * 파드 env 에 넣을 주소들(권한 확인 없음 — pods.ts 가 열기 권한을 본 뒤 부른다). WS_* 만 파드 env 로, status 는 열기 응답·화면용.
 * S3 비밀 키를 풀 수 없으면 CourseError 400. S3 올리기 실패·진행 중은 던지지 않고 status 로.
 */
export async function deliveryUrls(courseId: string, userId: string): Promise<DeliveryEnv> {
  const s3 = courseS3(courseId);
  if (s3) return s3Env(courseId, userId, s3);
  const pub = publicOrigin();
  if ('url' in pub) return publicEnv(courseId, userId, pub.url);
  return { mode: 'none', status: { shared: 'none', pyproject: 'none' } };
}

export interface DeliveryStatus {
  mode: DeliveryMode;
  /** none 모드일 때 까닭 */
  reason?: DeliveryReason | 's3_unreadable';
  shared: DeliveryItemState;
  pyproject: DeliveryItemState;
  /** S3 가 아닐 때 쓸 공개 주소 경로 — 'ok' 또는 못 쓰는 까닭(화면이 저장 전 보존 방식으로 안내를 미리 고른다) */
  publicUrl: 'ok' | DeliveryReason;
}

/** 화면 안내용(주소·네트워크 없음): 모드·까닭·항목 상태. S3 항목은 이 서버가 기억하는 올리기 상태(모르면 pending) */
export function deliveryStatus(courseId: string): DeliveryStatus {
  const pub0 = publicOrigin();
  return { ...deliveryStatusOnly(courseId), publicUrl: 'url' in pub0 ? 'ok' : pub0.reason };
}

function deliveryStatusOnly(courseId: string): Omit<DeliveryStatus, 'publicUrl'> {
  const s = runpodSettingsFor(courseId);
  const hasMaterials = !!materialsFor(courseId);
  const hasPy = !!practicePyproject(courseId);
  if (s.persistence === 's3' && s.s3) {
    let s3: ReturnType<typeof courseS3>;
    try {
      s3 = courseS3(courseId);
    } catch {
      return { mode: 's3', reason: 's3_unreadable', shared: hasMaterials ? 'failed' : 'none', pyproject: hasPy ? 'failed' : 'none' };
    }
    const { materials, py } = sharedItems(courseId, s3!.prefix);
    const pyStates = py.map((it) => peekUpload(s3!.cfg, it.key));
    return {
      mode: 's3',
      shared: materials ? peekUpload(s3!.cfg, materials.key) : 'none',
      pyproject: !py.length ? 'none' : (pyStates.find((x) => x !== 'ready') ?? 'ready'),
    };
  }
  const pub = publicOrigin();
  if ('url' in pub) return { mode: 'public', shared: hasMaterials ? 'ready' : 'none', pyproject: hasPy ? 'ready' : 'none' };
  return { mode: 'none', reason: pub.reason, shared: 'none', pyproject: 'none' };
}

/** 화면용 — 강사·보조강사 */
export function getDeliveryStatus(viewer: Viewer, courseId: string): DeliveryStatus {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  return deliveryStatus(courseId);
}

/** 과정 설정 S3 연결 시험 — 강사만. draft(화면의 고치는 중인 S3 칸)를 주면 그 값으로(빠진 칸·빈 비밀 키는 저장된 값), 없으면 저장된 설정. 결과에는 단계·오류 코드만 */
export async function testCourseS3(viewer: Viewer, courseId: string, draft?: unknown): Promise<S3TestResult> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (draft !== undefined && draft !== null) {
    const d = await resolveS3Draft(courseId, draft);
    return testS3({ endpoint: d.endpoint, bucket: d.bucket, region: d.region, accessKeyId: d.accessKeyId, secretAccessKey: d.secretAccessKey, pathStyle: defaultPathStyle(d.endpoint, d.bucket) }, d.prefix);
  }
  const s3 = courseS3(courseId);
  if (!s3) throw new CourseError(400, S3_NOT_CONFIGURED);
  return testS3(s3.cfg, s3.prefix);
}
