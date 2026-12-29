import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { createGzip } from 'node:zlib';
import Busboy from 'busboy';
import { and, eq } from 'drizzle-orm';
import { recordAudit } from './audit';
import { notifyCourseChanged } from './course-frame';
import { CourseError, requireCourseRole } from './courses';
import { dataDir, getDb } from './db';
import { courseMaterials, users } from './db/schema';
import { attachmentName, cleanFileName, maxUploadBytes, TOO_LARGE } from './files';
import { assertQuota, QUOTA_EXCEEDED, quotaRemaining } from './files-quota';
import { log } from './log';
import { assertNoPathConflicts, assertPortablePaths, extractZipFiles, openSafeZip, type ZipMessages } from './safe-zip';
import { courseFeatures } from './features';
import { currentSeat } from './seat-access';
import { tarStream, type TarFile } from './tar';
import type { Viewer } from './viewer';

// 실습 자료(spec F4): 강사가 파일 여러 개 또는 zip 하나를 올리면 서버가 실제 materials.tar.gz 하나로 묶는다.
//  - zip 은 safe-zip.ts 규칙(이름·링크·충돌 거부)으로 풀어 다시 묶는다 — 풀린 크기 1GB·파일 5,000(폴더 항목 빼고) 상한. 여러 파일은 이름(경로 뺀 것)으로.
//  - 교육생 PC(Windows·macOS·Linux)에서 풀 수 있는 이름만: Windows 금지 글자·예약 장치 이름·끝의 점/공백, 대소문자·NFC 만 다른 두 경로 거부.
//    묶음 안 경로는 NFC 로 맞춘다.
//  - 저장 공간: 올린 바이트(zip 은 머리글 합계도)가 남은 과정 공간보다 크면 풀지 않고, 실제로 풀린 바이트가 넘는 순간 멈춘다.
//  - 시작할 때 sweepMaterials: 남은 임시 폴더·DB 가 가리키지 않는 tar.gz 정리.
//  - 묶음: ustar(+PAX) tar(./tar.ts) → gzip, 파일만·0644·mtime = 올린 시각·경로 정렬. sha256·크기·파일 수를 course_materials 에.
//  - 과정마다 최신 하나만(이전 tar.gz 는 지운다). version 은 지워도 이어서 올라간다(client 가 받은 버전과 겹치지 않게).
//  - 저장 공간: tar.gz 크기를 과정 한도(files-quota.ts)에 센다 — 바꾸면 이전 묶음 크기는 빼고.
//  - 권한: 올리기·지우기 = 강사, 정보·내려받기 = 강사·보조강사, client = 그 과정에 지금 앉은 자리의 device 토큰(GET /api/seat/materials).
//  - 새 버전·지우기 뒤 notifyCourseChanged(courseId) — 앉은 자리에 course 프레임을 다시 보낸다(Task 7).

export const MATERIALS_MAX_FILES = 5000;
export const MATERIALS_MAX_BYTES = 1024 * 1024 * 1024;
export const MATERIALS_FILE_NAME = 'materials.tar.gz';
export const MATERIALS_NO_FILES = 'No files';
export const MATERIALS_NONE = 'No materials';
export const MATERIALS_BAD_PATH = 'Materials zip has an unsafe path';
export const MATERIALS_TOO_MANY = 'Too many files';
export const MATERIALS_BAD_ZIP = 'Not a valid zip file';
export const MATERIALS_CONFLICT = 'Duplicate file names';

const ZIP_MSG: ZipMessages = { badPath: MATERIALS_BAD_PATH, tooMany: MATERIALS_TOO_MANY, badZip: MATERIALS_BAD_ZIP, conflict: MATERIALS_CONFLICT, tooLarge: TOO_LARGE };

/** 지금 묶음(client·course 프레임용) */
export interface MaterialsInfo {
  version: number;
  sha256: string;
  size: number;
  fileCount: number;
  createdAt: number;
}

/** 화면용(강사·보조강사) — 올린 사람 이름 포함 */
export interface MaterialsView extends MaterialsInfo {
  by: string;
}

/** 올린 파일: 테스트는 바이트(data), 라우트는 임시 폴더에 받아 둔 파일(path) */
export type MaterialsSource = { name: string; data: Uint8Array } | { name: string; path: string };

type Row = typeof courseMaterials.$inferSelect;

const row = (courseId: string): Row | undefined => getDb().select().from(courseMaterials).where(eq(courseMaterials.courseId, courseId)).get();
const live = (r: Row | undefined): r is Row & { storagePath: string } => !!r?.storagePath;
const infoOf = (r: Row): MaterialsInfo => ({ version: r.version, sha256: r.sha256, size: r.size, fileCount: r.fileCount, createdAt: r.createdAt });

function absPath(storagePath: string): string {
  const root = resolve(dataDir(), 'files');
  const p = resolve(dataDir(), storagePath);
  const rel = relative(root, p);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Bad storage path');
  return p;
}

function unlinkQuiet(p: string): void {
  try {
    unlinkSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

const stagingDir = () => join(dataDir(), 'tmp', 'materials-' + randomUUID());

// 임시 폴더 지우기는 던지지 않는다(정리 실패가 응답을 바꾸지 않게 — 로그만)
function removeQuiet(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    log.warn('materials staging cleanup failed', { error: (e as Error).message });
  }
}

// ── 조회 ───────────────────────────────────────────────────────────────────

/** 과정의 지금 실습 자료(없으면 null). 권한 확인 없음 — 서버 안(course 프레임 조립)에서 쓴다 */
export function currentMaterials(courseId: string): MaterialsInfo | null {
  const r = row(courseId);
  return live(r) ? infoOf(r) : null;
}

/** 지금 묶음 파일의 절대 경로(없으면 null). 권한 확인 없음 — RunPod 공개 주소 전달이 이전 버전을 잠시 남겨 둘 때(하드 링크) 쓴다 */
export function currentMaterialsFile(courseId: string): (MaterialsInfo & { path: string }) | null {
  const r = row(courseId);
  return live(r) ? { ...infoOf(r), path: absPath(r.storagePath) } : null;
}

/** 화면용 — 그 과정 강사·보조강사만(아니면 403) */
export function getMaterialsFor(viewer: Viewer, courseId: string): MaterialsView | null {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const r = row(courseId);
  if (!live(r)) return null;
  const u = getDb().select({ name: users.name }).from(users).where(eq(users.id, r.uploadedBy)).get();
  return { ...infoOf(r), by: r.uploadedBy === viewer.userId ? '나' : (u?.name ?? '') };
}

export interface MaterialsStream extends MaterialsInfo {
  stream: ReadableStream<Uint8Array>;
}

/** 지금 묶음 파일을 연다(없으면 null). 권한 확인 없음 — 아래 openMaterialsFor·openSeatMaterials 가 부른다 */
export function materialsStream(courseId: string): MaterialsStream | null {
  // 행을 읽은 뒤 파일을 열기 전에 새 버전이 올라와 이전 파일이 지워질 수 있다(ENOENT) — 행을 다시 읽어 한 번 더
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = row(courseId);
    if (!live(r)) return null;
    let fd: number;
    try {
      // 먼저 연다 — 새 버전이 올라와 파일이 지워져도 연 내용은 끝까지 보낸다
      fd = openSync(absPath(r.storagePath), 'r');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && attempt === 0) continue;
      log.warn('materials open failed', { courseId, error: (e as Error).message });
      return null;
    }
    return { ...infoOf(r), stream: Readable.toWeb(createReadStream('', { fd })) as unknown as ReadableStream<Uint8Array> };
  }
  return null;
}

/** 묶음 응답(강사 확인용·client 공통): tar.gz 그대로, 버전·sha256 머리글 */
export function materialsResponse(m: MaterialsStream): Response {
  return new Response(m.stream, {
    headers: {
      'content-type': 'application/gzip',
      'content-length': String(m.size),
      'content-disposition': attachmentName(MATERIALS_FILE_NAME),
      'x-axlab-materials-version': String(m.version),
      'x-axlab-materials-sha256': m.sha256,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
}

/** 강사·보조강사 확인용 내려받기. 자료가 없으면 404 */
export function openMaterialsFor(viewer: Viewer, courseId: string): MaterialsStream {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  const s = materialsStream(courseId);
  if (!s) throw new CourseError(404, MATERIALS_NONE);
  return s;
}

/**
 * client 내려받기: device 토큰으로 찾은 자리(deviceId)에 지금 앉은 과정의 자료. 착석이 없으면 403,
 * courseId 를 주었는데 앉은 과정과 다르면 403, 자료가 없거나 그 과정의 실습 기능이 꺼져 있으면 404.
 * (토큰 확인은 라우트가 devices.ts deviceFromRequest 로 — 없으면 401)
 */
export function openSeatMaterials(deviceId: string, courseId?: string | null): MaterialsStream {
  const seat = currentSeat(deviceId);
  if (!seat || (courseId && courseId !== seat.courseId)) throw new CourseError(403, 'Forbidden');
  if (courseFeatures(seat.courseId)?.practice === false) throw new CourseError(404, MATERIALS_NONE);
  const s = materialsStream(seat.courseId);
  if (!s) throw new CourseError(404, MATERIALS_NONE);
  return s;
}

// ── 올리기 ─────────────────────────────────────────────────────────────────

const isZipSource = (src: MaterialsSource[]): boolean => {
  if (src.length !== 1 || !/\.zip$/i.test(src[0].name)) return false;
  const s = src[0];
  let head: Buffer;
  if ('data' in s) head = Buffer.from(s.data.subarray(0, 4));
  else {
    head = Buffer.alloc(4);
    const fd = openSync(s.path, 'r');
    try {
      readSync(fd, head, 0, 4, 0);
    } finally {
      closeSync(fd);
    }
  }
  return head.toString('latin1') === 'PK\x03\x04';
};

async function* bytes(data: Uint8Array) {
  yield Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

// 묶음 안 경로 검사: 정확히 같은 경로·파일/폴더 겹침(영어 문구) → Windows 금지 이름·대소문자/NFC 겹침(한국어 문구, 두 이름)
function checkPaths(paths: string[]): void {
  assertNoPathConflicts(paths, ZIP_MSG);
  assertPortablePaths(paths);
}

const sourceSize = (s: MaterialsSource) => ('data' in s ? s.data.byteLength : statSync(s.path).size);

// 여러 파일: 이름(경로 뺀 것)이 묶음 안 경로(NFC 로 맞춤). 같은 이름 두 번이면 400, 합계 1GB·5,000개 상한
function plainEntries(src: MaterialsSource[]): TarFile[] {
  if (src.length > MATERIALS_MAX_FILES) throw new CourseError(400, MATERIALS_TOO_MANY);
  const names = src.map((s) => cleanFileName(s.name));
  checkPaths(names);
  const out: TarFile[] = src.map((s, i) => {
    const path = names[i].normalize('NFC');
    if ('data' in s) return { path, size: s.data.byteLength, open: () => bytes(s.data) };
    return { path, size: statSync(s.path).size, open: () => createReadStream(s.path) };
  });
  if (out.reduce((n, f) => n + f.size, 0) > MATERIALS_MAX_BYTES) throw new CourseError(413, TOO_LARGE);
  return out;
}

// zip 하나: 임시 폴더에 안전하게 풀고 그 파일들을 묶는다(묶음 안 경로는 NFC 로 맞춤).
// room = 이 업로드가 쓸 수 있는 과정 저장 공간 — 머리글 합계가 넘으면 풀지 않고, 실제로 풀린 바이트가 넘는 순간 멈춘다
async function zipEntries(src: MaterialsSource, staging: string, room: number): Promise<TarFile[]> {
  let zipPath: string;
  if ('data' in src) {
    zipPath = join(staging, 'upload.zip');
    await pipeline(Readable.from(bytes(src.data)), createWriteStream(zipPath, { flags: 'wx' }));
  } else zipPath = src.path;
  const z = await openSafeZip(zipPath, { maxEntries: MATERIALS_MAX_FILES, maxBytes: MATERIALS_MAX_BYTES }, ZIP_MSG);
  try {
    // 'a//b'·'./a' 같은 이름은 풀 수는 있어도 묶음 안 경로가 모호하다 — 거부
    if (z.files.some((e) => e.fileName.split('/').some((seg) => seg === '' || seg === '.'))) throw new CourseError(400, MATERIALS_BAD_PATH);
    checkPaths(z.files.map((e) => e.fileName));
    if (z.files.reduce((n, e) => n + e.uncompressedSize, 0) > room) throw new CourseError(413, QUOTA_EXCEEDED);
    const dest = join(staging, 'x');
    const cap = Math.min(MATERIALS_MAX_BYTES, room);
    const rels = await extractZipFiles(z, dest, '', cap, cap < MATERIALS_MAX_BYTES ? { ...ZIP_MSG, tooLarge: QUOTA_EXCEEDED } : ZIP_MSG);
    return rels.map((rel) => {
      const p = join(dest, ...rel.split('/'));
      return { path: rel.normalize('NFC'), size: statSync(p).size, open: () => createReadStream(p) };
    });
  } finally {
    z.close();
  }
}

// tar → gzip → 파일. sha256·크기를 쓰면서 센다. 실패하면 쓰던 파일을 지운다
async function writeArchive(entries: TarFile[], out: string, mtimeSec: number): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  async function* tap(source: AsyncIterable<Buffer>) {
    for await (const chunk of source) {
      hash.update(chunk);
      size += chunk.length;
      yield chunk;
    }
  }
  const ws = createWriteStream(out, { flags: 'wx' });
  try {
    await pipeline(tarStream(entries, mtimeSec), createGzip({ level: 6 }), tap, ws);
  } catch (e) {
    if (!ws.closed) await once(ws, 'close').catch(() => {});
    unlinkQuiet(out);
    throw e;
  }
  return { sha256: hash.digest('hex'), size };
}

/**
 * 실습 자료를 올린다(강사만): .zip 하나면 풀어서, 아니면 파일들을 그대로 materials.tar.gz 로 묶어 지금 자료를 바꾼다.
 * 돌려주는 값 = 새 묶음 정보. 감사 materials.upload, 그 뒤 notifyCourseChanged.
 */
export async function uploadMaterials(
  viewer: Viewer,
  courseId: string,
  src: MaterialsSource[],
  opts: { ip?: string; now?: number } = {},
): Promise<{ version: number; sha256: string; size: number; fileCount: number }> {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (!src.length) throw new CourseError(400, MATERIALS_NO_FILES);
  const before = row(courseId);
  // 남은 과정 저장 공간(바꿀 이전 묶음 크기는 돌려받는다)이 올린 바이트보다 작으면 풀거나 묶지 않는다 — 최종 확인은 넣기 직전 트랜잭션에서
  const room = quotaRemaining(courseId, viewer.userId) + (live(before) ? before.size : 0);
  if (room <= 0 || src.reduce((n, s) => n + sourceSize(s), 0) > room) throw new CourseError(413, QUOTA_EXCEEDED);

  const now = opts.now ?? Date.now();
  const staging = stagingDir();
  mkdirSync(staging, { recursive: true });
  const id = randomUUID();
  const storagePath = join('files', courseId, 'materials-' + id + '.tar.gz');
  const out = absPath(storagePath);
  try {
    const zip = isZipSource(src);
    const entries = zip ? await zipEntries(src[0], staging, room) : plainEntries(src);
    if (!entries.length) throw new CourseError(400, MATERIALS_NO_FILES);
    mkdirSync(join(dataDir(), 'files', courseId), { recursive: true });
    const { sha256, size } = await writeArchive(entries, out, now / 1000);
    let old: Row | undefined;
    let version: number;
    try {
      ({ old, version } = getDb().transaction((tx) => {
        const prev = tx.select().from(courseMaterials).where(eq(courseMaterials.courseId, courseId)).get();
        assertQuota(tx, courseId, viewer.userId, size - (live(prev) ? prev.size : 0));
        const v = (prev?.version ?? 0) + 1;
        const values = { courseId, version: v, storagePath, sha256, size, fileCount: entries.length, uploadedBy: viewer.userId, createdAt: now };
        tx.insert(courseMaterials).values(values).onConflictDoUpdate({ target: courseMaterials.courseId, set: values }).run();
        return { old: prev, version: v };
      }));
    } catch (e) {
      unlinkQuiet(out);
      throw e;
    }
    // 바꾼 뒤 이전 파일 지우기가 실패해도 올리기는 성공이다(로그만 — 남은 파일은 시작할 때 sweepMaterials 가 지운다)
    if (live(old) && old.storagePath !== storagePath) {
      try {
        unlinkQuiet(absPath(old.storagePath));
      } catch (e) {
        log.warn('materials old archive unlink failed', { courseId, error: (e as Error).message });
      }
    }
    const fileCount = entries.length;
    recordAudit({
      actor: viewer,
      ip: opts.ip,
      courseId,
      action: 'materials.upload',
      targetType: 'materials',
      targetId: String(version),
      summary: `실습 자료(파일 ${fileCount}개)를 묶어 올렸어요 (버전 ${version})`,
      meta: { version, size, fileCount, from: zip ? 'zip' : 'files' },
    });
    log.info('materials uploaded', { courseId, version, size, fileCount });
    notifyCourseChanged(courseId);
    // RunPod S3 보존 과정이면 새 자료를 미리 S3 로(기다리지 않음 — runpod/delivery.ts). 순환 import 를 피해 늦게 부른다
    void import('./runpod/delivery').then((d) => d.kickDeliveryUpload(courseId)).catch(() => {});
    return { version, sha256, size, fileCount };
  } finally {
    removeQuiet(staging);
  }
}

export const MATERIALS_CHANGED = 'Materials changed';

/**
 * 지금 실습 자료를 지운다(강사만). 행은 남겨 version 을 잇는다. 없으면 404.
 * version 을 주면(화면이 보고 있던 버전) 그 사이 새 버전이 올라왔을 때 409 — 다른 사람이 올린 새 자료를 지우지 않게.
 * 지우기는 읽은 그 파일(storagePath)일 때만 바꾸는 조건부 UPDATE.
 */
export function removeMaterials(viewer: Viewer, courseId: string, opts: { ip?: string; version?: number } = {}): void {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  const r = getDb().transaction((tx) => {
    const cur = tx.select().from(courseMaterials).where(eq(courseMaterials.courseId, courseId)).get();
    if (!live(cur)) throw new CourseError(404, MATERIALS_NONE);
    if (opts.version !== undefined && opts.version !== cur.version) throw new CourseError(409, MATERIALS_CHANGED);
    const done = tx
      .update(courseMaterials)
      .set({ storagePath: null, size: 0, fileCount: 0, sha256: '' })
      .where(and(eq(courseMaterials.courseId, courseId), eq(courseMaterials.storagePath, cur.storagePath)))
      .run();
    if (!done.changes) throw new CourseError(409, MATERIALS_CHANGED);
    return cur;
  });
  try {
    unlinkQuiet(absPath(r.storagePath));
  } catch (e) {
    log.warn('materials archive unlink failed', { courseId, error: (e as Error).message });
  }
  recordAudit({
    actor: viewer,
    ip: opts.ip,
    courseId,
    action: 'materials.delete',
    targetType: 'materials',
    targetId: String(r.version),
    summary: `실습 자료(버전 ${r.version})를 지웠어요`,
    meta: { version: r.version },
  });
  notifyCourseChanged(courseId);
}

// ── 시작할 때 정리 ─────────────────────────────────────────────────────────

/**
 * 비정상 종료로 남은 것을 지운다: 임시 폴더 tmp/materials-* 와, 어느 course_materials 행도 가리키지 않는 files/<과정>/materials-*.tar.gz
 * (tar.gz 를 다 쓴 뒤 DB 에 넣기 전에 꺼진 경우). minAgeMs 보다 오래된 것만 — 시작할 때는 0(진행 중인 업로드가 없다).
 * 지운 개수를 돌려준다. 던지지 않는다.
 */
export function sweepMaterials(opts: { now?: number; minAgeMs?: number } = {}): number {
  const now = opts.now ?? Date.now();
  const minAge = opts.minAgeMs ?? 0;
  const old = (p: string) => {
    try {
      return now - statSync(p).mtimeMs >= minAge;
    } catch {
      return false;
    }
  };
  let removed = 0;
  try {
    const tmp = join(dataDir(), 'tmp');
    if (existsSync(tmp)) {
      for (const n of readdirSync(tmp)) {
        const p = join(tmp, n);
        if (n.startsWith('materials-') && old(p)) {
          removeQuiet(p);
          removed++;
        }
      }
    }
    const files = join(dataDir(), 'files');
    if (existsSync(files)) {
      const referenced = new Set(
        getDb()
          .select({ p: courseMaterials.storagePath })
          .from(courseMaterials)
          .all()
          .map((r) => r.p)
          .filter((p): p is string => !!p)
          .map((p) => resolve(dataDir(), p)),
      );
      for (const course of readdirSync(files, { withFileTypes: true })) {
        if (!course.isDirectory()) continue;
        const dir = join(files, course.name);
        for (const n of readdirSync(dir)) {
          const p = join(dir, n);
          if (/^materials-.*\.tar\.gz$/.test(n) && !referenced.has(resolve(p)) && old(p)) {
            unlinkQuiet(p);
            removed++;
          }
        }
      }
    }
  } catch (e) {
    log.warn('materials sweep failed', { error: (e as Error).message });
  }
  if (removed) log.info('materials swept', { removed });
  return removed;
}

// ── multipart 받기 ─────────────────────────────────────────────────────────

export interface ReceivedMaterials {
  sources: MaterialsSource[];
  cleanup(): void;
}

/**
 * 요청 본문(multipart/form-data)의 파일들을 임시 폴더에 흘려 쓴다(메모리에 올리지 않는다). 파일 5,000개,
 * 합계 AXLAB_MAX_UPLOAD_MB(파일 하나 업로드와 같은 상한) — 넘으면 413. 받은 뒤 cleanup() 은 부르는 쪽이 꼭 부른다.
 */
export function receiveMaterials(req: Request): Promise<ReceivedMaterials> {
  const type = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data/i.test(type) || !req.body) return Promise.reject(new CourseError(400, 'Expected multipart/form-data'));
  const max = maxUploadBytes();
  const len = Number(req.headers.get('content-length'));
  // 파트마다 머리글·경계가 붙는다 — 여유 2MB
  if (Number.isFinite(len) && len > max + 2 * 1024 * 1024) return Promise.reject(new CourseError(413, TOO_LARGE));
  const dir = stagingDir();
  mkdirSync(dir, { recursive: true });
  const cleanup = () => removeQuiet(dir);
  return new Promise<ReceivedMaterials>((done, reject) => {
    let bb: Busboy.Busboy;
    try {
      bb = Busboy({ headers: { 'content-type': type }, defParamCharset: 'utf8', limits: { files: MATERIALS_MAX_FILES + 1, fileSize: max + 1, fields: 10, parts: MATERIALS_MAX_FILES + 20 } });
    } catch {
      cleanup();
      reject(new CourseError(400, 'Invalid multipart body'));
      return;
    }
    const body = Readable.fromWeb(req.body as unknown as NodeWebReadableStream<Uint8Array>);
    const sources: MaterialsSource[] = [];
    const writes: Promise<void>[] = [];
    const active = new Set<Readable>();
    let total = 0;
    let failed: unknown = null;
    const fail = (e: unknown) => {
      if (failed) return;
      const err = e instanceof CourseError ? e : new CourseError(400, 'Invalid multipart body');
      failed = err;
      body.unpipe(bb);
      body.destroy();
      // 쓰던 파일 스트림을 끊고, 쓰기가 모두 끝난 뒤에 임시 폴더를 지운다(열리는 중인 파일이 지운 뒤에 생기지 않게)
      for (const s of active) s.destroy(err);
      void Promise.allSettled(writes).then(() => {
        cleanup();
        reject(err);
      });
    };
    bb.on('file', (_field, stream, info) => {
      if (failed) {
        stream.resume();
        return;
      }
      if (sources.length >= MATERIALS_MAX_FILES) {
        stream.resume();
        fail(new CourseError(400, MATERIALS_TOO_MANY));
        return;
      }
      const path = join(dir, String(sources.length));
      sources.push({ name: info.filename ?? '', path });
      async function* guard(src: AsyncIterable<Buffer>) {
        for await (const chunk of src) {
          total += chunk.length;
          if (total > max) throw new CourseError(413, TOO_LARGE);
          yield chunk;
        }
      }
      active.add(stream);
      const out = createWriteStream(path, { flags: 'wx' });
      writes.push(
        pipeline(stream, guard, out)
          // 파일 열기가 늦게 끝나면 실패 뒤에 빈 파일이 생긴다 — 닫힐 때까지 기다린다
          .catch(async (e) => {
            if (!out.closed) await once(out, 'close').catch(() => {});
            fail(e);
          })
          .finally(() => active.delete(stream)),
      );
    });
    bb.on('error', fail);
    bb.on('close', () => {
      void Promise.all(writes).then(() => {
        if (failed) return;
        if (!sources.length) {
          cleanup();
          reject(new CourseError(400, MATERIALS_NO_FILES));
          return;
        }
        done({ sources, cleanup });
      });
    });
    body.on('error', fail);
    body.pipe(bb);
  });
}
