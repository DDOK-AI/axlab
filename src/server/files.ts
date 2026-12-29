import { kstMonthDay, kstStamp } from '@/lib/time';
import { closeSync, createReadStream, fstatSync, createWriteStream, mkdirSync, openSync, readFileSync, readSync, unlinkSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import Busboy from 'busboy';
import { and, asc, desc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { fmtSize, kindOf } from '@/lib/course/data';
import type { CsSlide, FileItem, FilesView } from '@/lib/course/types';
import { auditIf, type AuditBy } from './audit';
import { josa } from '@/lib/josa';
import { CourseError, type CourseRole } from './courses';
import { dataDir, getDb } from './db';
import { featureBlockedForRole, requireFeatureForRole } from './features';
import { deckDir, deckEntryUrl, installHtmlDeck, installZipDeck, removeDeckDir } from './deck';
import { decodeUtf8, detectPreview, PREVIEW_HEAD_BYTES, type PreviewType } from './file-preview';
import { assertQuota, QUOTA_EXCEEDED, quotaRemaining } from './files-quota';
import { hasInkLoss, inkLossCounts, requireInkLossConfirmed, type InkLoss } from './ink';
import { annotations, channelMembers, channels, courseMembers, courses, files, messages, users, type SlideKind } from './db/schema';

export type { FilesView };

// 자료·교안 파일. 디스크: AXLAB_DATA_DIR/files/<courseId>/<fileId> — 원래 이름은 DB 에만 둔다.
// 폴더(원본 FileItem.folder): slides(교안) · data(자료) · submit(과제 제출) · ref(참고).
//  - 올리기·지우기: instructor 또는 perms 에 files 가 있는 assistant. 그 외 소속은 submit 에만 올린다(지우기는 못 함).
//  - 목록·내려받기: 소속 전원. 단 learner 는 남의 submit 파일을 보지 못한다(스태프는 전부 본다).
//    소통 메시지에 첨부된 파일은 그 채널을 보는 사람도 내려받는다(목록에는 없다).
//  - 기능 끄기(src/server/features.ts): 자료가 꺼지면 학습자는 목록·올리기·내려받기 403(교안 파일은 교안 기능을 따른다).
//  - 저장 공간 한도(src/server/files-quota.ts): 학습자는 과정마다 사람당 합계, 과정은 전체 합계 — 넘으면 413 'Storage quota exceeded'.
//  - 교안: 과정마다 하나(folder 'slides', courses.slideFileId·slideKind) — PDF, 또는 HTML(.html·.zip, src/server/deck.ts). 새로 올리면 이전 교안 파일을 지운다.

export const FOLDERS = ['slides', 'data', 'submit', 'ref'] as const;
export type Folder = (typeof FOLDERS)[number];
const isFolder = (v: unknown): v is Folder => typeof v === 'string' && (FOLDERS as readonly string[]).includes(v);

const NAME_MAX = 200;
export const TOO_LARGE = 'File too large';
export const NOT_PDF = 'Only PDF files can be used as slides';
export const NOT_DECK = 'Slides must be a PDF, an HTML file or a zip with index.html';

// 파일 하나의 크기 상한(바이트). AXLAB_MAX_UPLOAD_MB, 기본 200.
export function maxUploadMb(): number {
  const n = Number(process.env.AXLAB_MAX_UPLOAD_MB);
  return Number.isFinite(n) && n > 0 ? n : 200;
}
export const maxUploadBytes = () => Math.floor(maxUploadMb() * 1024 * 1024);

type FileRow = typeof files.$inferSelect;

// ── 권한 ───────────────────────────────────────────────────────────────────

function memberOf(courseId: string, userId: string) {
  return getDb()
    .select()
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
}

function isManager(m: ReturnType<typeof memberOf>): boolean {
  return m?.role === 'instructor' || (m?.role === 'assistant' && (m.perms ?? []).includes('files'));
}

function requireMember(courseId: string, userId: string) {
  const m = memberOf(courseId, userId);
  if (!m) throw new CourseError(403, 'Forbidden');
  return m;
}

// 자료를 올리고 지울 수 있는 사람(교안 포함). 아니면 403.
export function requireFileManager(courseId: string, userId: string): CourseRole {
  const m = memberOf(courseId, userId);
  if (!m || !isManager(m)) throw new CourseError(403, 'Forbidden');
  return m.role;
}

// 올릴 폴더 결정: 안 정하면 관리자는 data, 그 외는 submit. 일반 업로드로 slides 는 못 쓴다(교안은 saveSlideDeck).
export function uploadFolderFor(courseId: string, userId: string, raw: unknown): Folder {
  const m = requireMember(courseId, userId);
  requireFeatureForRole(courseId, m.role, 'files');
  const manager = isManager(m);
  const folder = raw === undefined || raw === null || raw === '' ? (manager ? 'data' : 'submit') : raw;
  if (!isFolder(folder) || folder === 'slides') throw new CourseError(400, 'Invalid folder');
  if (folder !== 'submit' && !manager) throw new CourseError(403, 'Forbidden');
  return folder;
}

// ── 경로 ───────────────────────────────────────────────────────────────────

function courseDir(courseId: string): string {
  return join(dataDir(), 'files', courseId);
}

// storagePath(데이터 폴더 기준 상대 경로) → 절대 경로. files/ 밖을 가리키면 거부.
function absPath(storagePath: string): string {
  const root = resolve(dataDir(), 'files');
  const p = resolve(dataDir(), storagePath);
  const rel = relative(root, p);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Bad storage path');
  return p;
}

function unlinkQuiet(p: string) {
  try {
    unlinkSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

// 표시 이름: 경로 부분·제어 문자를 지우고 길이를 자른다(디스크 이름과는 무관).
export function cleanFileName(raw: unknown): string {
  let s = typeof raw === 'string' ? raw : '';
  s = s.split(/[\\/]/).pop() ?? '';
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (s === '.' || s === '..') s = '';
  if (s.length > NAME_MAX) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : '';
    s = s.slice(0, NAME_MAX - ext.length) + ext;
  }
  return s || 'file';
}

// ── 저장 ───────────────────────────────────────────────────────────────────

// 업로드 원본: File(테스트·Web) 또는 Node 스트림(multipart 파서)
export interface UploadSource {
  name: string;
  stream(): ReadableStream<Uint8Array> | Readable;
}

function toNodeStream(src: UploadSource): Readable {
  const s = src.stream();
  return s instanceof Readable ? s : Readable.fromWeb(s as unknown as NodeWebReadableStream<Uint8Array>);
}

// 스트림을 디스크에 쓴다. 상한을 넘거나 검사(check)에 걸리거나 스트림이 끊기면 쓰던 파일을 지우고 던진다.
// overMessage: 상한을 넘었을 때 413 의 문구(파일 상한이면 TOO_LARGE, 저장 공간 한도가 더 작으면 QUOTA_EXCEEDED)
async function writeStream(src: Readable, path: string, max: number, check?: (head: Buffer) => void, overMessage: string = TOO_LARGE): Promise<number> {
  let size = 0;
  let head = Buffer.alloc(0);
  let checked = !check;
  async function* guard(source: AsyncIterable<Buffer | Uint8Array>) {
    for await (const chunk of source) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += b.length;
      if (size > max) throw new CourseError(413, overMessage);
      if (!checked && check) {
        head = Buffer.concat([head, b]).subarray(0, 8);
        if (head.length >= 5) {
          check(head);
          checked = true;
        }
      }
      yield b;
    }
    if (!checked && check) check(head);
  }
  const out = createWriteStream(path, { flags: 'wx' });
  try {
    await pipeline(src, guard, out);
  } catch (e) {
    src.destroy();
    // 파일 열기가 늦게 끝나면 지운 뒤에 빈 파일이 생긴다 — 닫힐 때까지 기다렸다가 지운다
    if (!out.closed) await once(out, 'close').catch(() => {});
    unlinkQuiet(path);
    throw e;
  }
  return size;
}

// KST(src/lib/time.ts)
const stampOf = (ms: number): string => kstStamp(ms);

const ROLE_SUFFIX: Record<CourseRole, string> = { instructor: ' 강사', assistant: ' 보조강사', learner: '' };

function ownerLabel(ownerId: string, viewerId: string, name: string | null, role: CourseRole | null): string {
  if (ownerId === viewerId) return '나';
  return (name ?? '') + (role ? ROLE_SUFFIX[role] : '');
}

function toItem(r: FileRow, viewerId: string, ownerName: string | null, ownerRole: CourseRole | null): FileItem {
  return {
    id: r.id,
    name: r.name,
    folder: r.folder ?? undefined,
    kind: r.kind,
    owner: ownerLabel(r.ownerId, viewerId, ownerName, ownerRole),
    date: stampOf(r.createdAt),
    size: fmtSize(r.size),
  };
}

function itemFor(r: FileRow, viewerId: string): FileItem {
  const db = getDb();
  const u = db.select({ name: users.name }).from(users).where(eq(users.id, r.ownerId)).get();
  const m = memberOf(r.courseId, r.ownerId);
  return toItem(r, viewerId, u?.name ?? null, m?.role ?? null);
}

async function storeFile(courseId: string, ownerId: string, folder: Folder, file: UploadSource, check?: (head: Buffer) => void): Promise<FileRow> {
  // 저장 공간 한도: 이미 꽉 찼으면 받지 않고, 남은 공간이 파일 상한보다 작으면 그만큼에서 끊는다
  const remaining = quotaRemaining(courseId, ownerId);
  if (remaining <= 0) {
    toNodeStream(file).destroy();
    throw new CourseError(413, QUOTA_EXCEEDED);
  }
  const fileMax = maxUploadBytes();
  const max = Math.min(fileMax, remaining);
  const id = crypto.randomUUID();
  const dir = courseDir(courseId);
  mkdirSync(dir, { recursive: true });
  const storagePath = join('files', courseId, id);
  const path = absPath(storagePath);
  const name = cleanFileName(file.name);
  const size = await writeStream(toNodeStream(file), path, max, check, max < fileMax ? QUOTA_EXCEEDED : TOO_LARGE);
  try {
    // 쓰는 동안 다른 업로드가 끝났을 수 있다 — 넣기 직전에 같은 트랜잭션에서 다시 확인(단일 프로세스·동기 SQLite)
    return getDb().transaction((tx) => {
      assertQuota(tx, courseId, ownerId, size);
      return tx.insert(files).values({ id, courseId, folder, name, kind: kindOf(name), size, storagePath, ownerId }).returning().get();
    });
  } catch (e) {
    unlinkQuiet(path);
    throw e;
  }
}

// 권한 확인(uploadFolderFor·requireFileManager)은 부르는 쪽에서 한다.
export async function saveUpload(courseId: string, ownerId: string, folder: Folder, file: UploadSource, by?: AuditBy): Promise<FileItem> {
  const row = await storeFile(courseId, ownerId, folder, file);
  auditIf(by, { courseId, action: 'files.upload', targetType: 'file', targetId: row.id, summary: `자료 "${row.name}"${josa(row.name, '을/를')} 올렸어요`, meta: { folder, size: row.size } });
  return itemFor(row, ownerId);
}

// ── 목록·열기 ──────────────────────────────────────────────────────────────

const canSee = (r: FileRow, viewerId: string, role: CourseRole) => role !== 'learner' || r.folder !== 'submit' || r.ownerId === viewerId;

export function listFiles(courseId: string, viewerId: string): FilesView {
  const m = requireMember(courseId, viewerId);
  requireFeatureForRole(courseId, m.role, 'files');
  const db = getDb();
  // 공개 범위(canSee)와 순서를 SQL 에서: 학습자는 남의 submit 을 빼고(폴더 없음은 보인다), 최신 순·같은 시각은 넣은 순서
  const visible =
    m.role === 'learner' ? and(eq(files.courseId, courseId), or(isNull(files.folder), ne(files.folder, 'submit'), eq(files.ownerId, viewerId))) : eq(files.courseId, courseId);
  const rows = db
    .select({ f: files, ownerName: users.name, ownerRole: courseMembers.role })
    .from(files)
    .leftJoin(users, eq(users.id, files.ownerId))
    .leftJoin(courseMembers, and(eq(courseMembers.courseId, files.courseId), eq(courseMembers.userId, files.ownerId)))
    .where(visible)
    .orderBy(desc(files.createdAt), asc(sql`${files}.rowid`))
    .all();
  return {
    files: rows.map((r) => toItem(r.f, viewerId, r.ownerName, r.ownerRole)),
    canManage: isManager(m),
    maxMb: maxUploadMb(),
  };
}

// 소통 메시지에 첨부된 파일은 그 채널을 보는 사람에게도 보인다(학습자 첨부는 submit 폴더라 — src/server/chat.ts).
// 공개 채널이면 과정 소속 전원, DM 이면 두 참여자. 첨부 메시지가 몇 개든 한 문장(EXISTS 와 같은 뜻: limit 1).
function attachedVisible(fileId: string, viewerId: string): boolean {
  return !!getDb()
    .select({ one: sql<number>`1` })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, viewerId)))
    .where(and(eq(messages.fileId, fileId), or(ne(channels.kind, 'dm'), sql`${channelMembers.userId} is not null`)))
    .limit(1)
    .get();
}

function visibleRow(courseId: string, fileId: string, viewerId: string): FileRow {
  const m = requireMember(courseId, viewerId);
  const r = getDb()
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.courseId, courseId)))
    .get();
  if (!r || !(canSee(r, viewerId, m.role) || attachedVisible(r.id, viewerId))) throw new CourseError(404, 'File not found');
  // 기능 끄기(학습자만): 교안 파일은 교안 기능을, 그 밖의 파일(메시지 첨부 포함)은 자료 기능을 따른다
  const deck = getDb().select({ id: courses.slideFileId }).from(courses).where(eq(courses.id, courseId)).get()?.id === r.id;
  requireFeatureForRole(courseId, m.role, deck ? 'slides' : 'files');
  return r;
}

// 소속이 아니면 403, 다른 과정 파일·보이지 않는 파일은 404 (메시지 첨부 확인용).
export function requireVisibleFile(courseId: string, fileId: string, viewerId: string): { id: string; name: string; size: number } {
  const r = visibleRow(courseId, fileId, viewerId);
  return { id: r.id, name: r.name, size: r.size };
}

export interface OpenedFile {
  stream: ReadableStream<Uint8Array>;
  name: string;
  size: number;
  type: string;
}

function open(r: FileRow): OpenedFile {
  const path = absPath(r.storagePath);
  const node = createReadStream(path);
  return {
    stream: Readable.toWeb(node) as unknown as ReadableStream<Uint8Array>,
    name: r.name,
    size: r.size,
    type: r.kind === 'PDF' ? 'application/pdf' : 'application/octet-stream',
  };
}

export interface OpenedPreview {
  type: PreviewType;
  name: string;
  body: ReadableStream<Uint8Array> | Uint8Array;
  size: number;
}

// 미리보기(?preview=1): 안전한 종류(src/server/file-preview.ts)면 열고, 아니면 null — 부르는 쪽이 내려받기로 돌린다.
// 권한은 openFile 과 같다(소속 403, 보이지 않는 파일 404).
export function openPreview(courseId: string, fileId: string, viewerId: string): OpenedPreview | null {
  const r = visibleRow(courseId, fileId, viewerId);
  const path = absPath(r.storagePath);
  const head = Buffer.alloc(PREVIEW_HEAD_BYTES);
  let n = 0;
  let diskSize = 0;
  try {
    const fd = openSync(path, 'r');
    try { diskSize = fstatSync(fd).size; n = readSync(fd, head, 0, PREVIEW_HEAD_BYTES, 0); } finally { closeSync(fd); }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new CourseError(404, 'File not found');
    throw e;
  }
  const type = detectPreview(r.name, head.subarray(0, n), diskSize);
  if (!type) return null;
  if (type === 'text/plain') {
    const text = decodeUtf8(readFileSync(path));
    if (text === null) return null;
    const body = new TextEncoder().encode(text);
    return { type, name: r.name, body, size: body.length };
  }
  return { type, name: r.name, body: Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>, size: diskSize };
}

// 소속이 아니면 403, 다른 과정 파일·보이지 않는 파일은 404.
export function openFile(courseId: string, fileId: string, viewerId: string): OpenedFile {
  return open(visibleRow(courseId, fileId, viewerId));
}

// 권한 확인(requireFileManager)은 부르는 쪽에서 한다.
// by 가 있을 때만 감사 기록(교안 바꾸기·실패 정리 같은 서버 안 호출은 기록하지 않는다).
// 지울 파일이 판서가 있는 교안이면 opts.confirmInkLoss 가 true 여야 한다(아니면 409 + 개수). 서버 안 호출(바꾸기·실패 정리)은 purgeFile 로 확인 없이.
export function deleteFile(courseId: string, fileId: string, by?: AuditBy, opts: { confirmInkLoss?: boolean; inkBy?: AuditBy } = {}): void {
  const loss = requireInkLossConfirmed(courseId, fileId, opts.confirmInkLoss === true);
  purgeFile(courseId, fileId, by);
  if (loss) auditInkLoss(courseId, fileId, loss, 'delete', opts.inkBy ?? by);
}

function auditInkLoss(courseId: string, fileId: string, loss: InkLoss, reason: 'replace' | 'delete', by?: AuditBy) {
  auditIf(by, {
    courseId, action: 'ink.cleared_by_deck_replace', targetType: 'file', targetId: fileId,
    summary: (reason === 'replace' ? '교안을 바꾸면서' : '교안을 지우면서') + ` 판서를 지웠어요(공유 ${loss.sharedStrokes}획, 개인 필기 ${loss.personalPeople}명)`,
    meta: { reason, ...loss },
  });
}

function purgeFile(courseId: string, fileId: string, by?: AuditBy): void {
  const db = getDb();
  const r = db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.courseId, courseId)))
    .get();
  if (!r) throw new CourseError(404, 'File not found');
  db.transaction((tx) => {
    // 메시지 첨부는 FK 가 없다 — 지운 파일을 가리키지 않게 비운다
    tx.update(messages).set({ fileId: null }).where(eq(messages.fileId, r.id)).run();
    tx.update(courses).set({ slideFileId: null, slideKind: null }).where(and(eq(courses.id, courseId), eq(courses.slideFileId, r.id))).run();
    // 지워지는(또는 바뀌어 지워지는) 교안의 판서도 함께 — 공유·개인 모두
    tx.delete(annotations).where(and(eq(annotations.courseId, courseId), eq(annotations.deckFileId, r.id))).run();
    tx.delete(files).where(eq(files.id, r.id)).run();
  });
  unlinkQuiet(absPath(r.storagePath));
  // HTML 교안이면 풀어 둔 폴더도
  removeDeckDir(courseId, r.id);
  auditIf(by, { courseId, action: 'files.delete', targetType: 'file', targetId: r.id, summary: `자료 "${r.name}"${josa(r.name, '을/를')} 지웠어요`, meta: { folder: r.folder } });
}

// ── 교안(PDF 또는 HTML) ────────────────────────────────────────────────────

function slideRow(courseId: string): FileRow | null {
  const db = getDb();
  const c = db.select({ slideFileId: courses.slideFileId }).from(courses).where(eq(courses.id, courseId)).get();
  if (!c?.slideFileId) return null;
  return db.select().from(files).where(eq(files.id, c.slideFileId)).get() ?? null;
}

function slideKindOf(courseId: string): SlideKind {
  return getDb().select({ k: courses.slideKind }).from(courses).where(eq(courses.id, courseId)).get()?.k === 'html' ? 'html' : 'pdf';
}

// HTML 교안이면 보는 사람의 열쇠가 든 iframe 주소(src/server/deck.ts)를 함께 보낸다
function toSlide(r: FileRow, kind: SlideKind, viewerId: string): CsSlide {
  const out: CsSlide = { id: r.id, name: r.name, pages: 0, size: fmtSize(r.size), date: kstMonthDay(new Date(r.createdAt).getTime()), kind };
  if (kind === 'html') out.url = deckEntryUrl(r.courseId, r.id, viewerId);
  return out;
}

// 과정 교안(소속 전원). 없으면 null. 교안 기능이 꺼졌으면 학습자에게는 null.
export function getSlideDeck(courseId: string, viewerId: string): CsSlide | null {
  const m = requireMember(courseId, viewerId);
  if (featureBlockedForRole(courseId, m.role, 'slides')) return null;
  const r = slideRow(courseId);
  return r ? toSlide(r, slideKindOf(courseId), viewerId) : null;
}

const checkPdf = (head: Buffer) => {
  if (head.subarray(0, 5).toString('latin1') !== '%PDF-') throw new CourseError(400, NOT_PDF);
};
const checkZip = (head: Buffer) => {
  if (head.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') throw new CourseError(400, NOT_DECK);
};

// 교안 올리기/바꾸기: .pdf · .html/.htm(하나) · .zip(index.html 이 든 HTML 교안). 권한 확인(requireFileManager)은 부르는 쪽에서 한다.
// HTML·zip 은 deck-<파일 id>/ 에 풀어 둔다(실패하면 올린 파일도 지운다). 바꾸면 이전 교안 파일·풀어 둔 폴더를 지운다.
export async function saveSlideDeck(courseId: string, ownerId: string, file: UploadSource, by?: AuditBy, opts: { confirmInkLoss?: boolean } = {}): Promise<{ slide: CsSlide; file: FileItem; replaced: string | null }> {
  // 지금 교안에 판서가 있는데 확인이 없으면 파일을 받기 전에 409(+개수)
  const cur = slideRow(courseId);
  try {
    if (cur) requireInkLossConfirmed(courseId, cur.id, opts.confirmInkLoss === true);
  } catch (e) {
    toNodeStream(file).destroy();
    throw e;
  }
  const name = cleanFileName(file.name);
  const type = /\.pdf$/i.test(name) ? 'pdf' : /\.html?$/i.test(name) ? 'html' : /\.zip$/i.test(name) ? 'zip' : null;
  if (!type) {
    toNodeStream(file).destroy();
    throw new CourseError(400, NOT_DECK);
  }
  const row = await storeFile(courseId, ownerId, 'slides', file, type === 'pdf' ? checkPdf : type === 'zip' ? checkZip : undefined);
  const kind: SlideKind = type === 'pdf' ? 'pdf' : 'html';
  if (type !== 'pdf') {
    try {
      if (type === 'zip') await installZipDeck(absPath(row.storagePath), deckDir(courseId, row.id), maxUploadBytes());
      else installHtmlDeck(absPath(row.storagePath), deckDir(courseId, row.id));
    } catch (e) {
      purgeFile(courseId, row.id);
      throw e;
    }
  }
  const old = slideRow(courseId);
  getDb().update(courses).set({ slideFileId: row.id, slideKind: kind }).where(eq(courses.id, courseId)).run();
  if (old && old.id !== row.id) {
    // 확인한 뒤 사이에 판서가 더 생겼을 수 있다 — 지우는 시점의 개수로 감사
    const gone = inkLossCounts(courseId, old.id);
    purgeFile(courseId, old.id);
    if (hasInkLoss(gone)) auditInkLoss(courseId, old.id, gone, 'replace', by);
  }
  auditIf(by, { courseId, action: 'slides.upload', targetType: 'file', targetId: row.id, summary: `교안 "${row.name}"${josa(row.name, '을/를')} 올렸어요`, meta: { kind, replaced: !!old } });
  return { slide: toSlide(row, kind, ownerId), file: itemFor(row, ownerId), replaced: old?.id ?? null };
}

// 학습 화면용 교안 PDF(소속 전원, 교안 기능이 꺼졌으면 학습자 403). HTML 교안은 openDeckAsset(src/server/deck.ts).
export function openSlideDeck(courseId: string, viewerId: string): OpenedFile {
  const m = requireMember(courseId, viewerId);
  requireFeatureForRole(courseId, m.role, 'slides');
  const r = slideRow(courseId);
  if (!r || slideKindOf(courseId) !== 'pdf') throw new CourseError(404, 'No slides');
  return open(r);
}

// 교안 지우기(파일도). 권한 확인은 부르는 쪽에서 한다.
export function deleteSlideDeck(courseId: string, by?: AuditBy, opts: { confirmInkLoss?: boolean } = {}): void {
  const r = slideRow(courseId);
  if (!r) throw new CourseError(404, 'No slides');
  deleteFile(courseId, r.id, undefined, { confirmInkLoss: opts.confirmInkLoss, inkBy: by });
  auditIf(by, { courseId, action: 'slides.delete', targetType: 'file', targetId: r.id, summary: `교안 "${r.name}"${josa(r.name, '을/를')} 지웠어요` });
}

// 내려받기 응답 머리글: 원래 이름은 RFC 5987(UTF-8) 로, 화면에 열지 않고 저장하게 한다.
export function attachmentName(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
}

// 미리보기 응답용: inline + 이름(파일 이름은 attachmentName 과 같은 방식으로 이스케이프)
export function inlineName(name: string): string {
  return attachmentName(name).replace(/^attachment;/, 'inline;');
}

// ── multipart 받기 ─────────────────────────────────────────────────────────

// 요청 본문(multipart/form-data)에서 첫 파일을 스트림으로 꺼낸다 — 본문 전체를 메모리에 올리지 않는다.
// 파일 스트림은 상한 + 1 바이트에서 끊긴다(writeStream 이 413 으로 바꾼다). 요청이 끊기면 파일 스트림도 오류로 끝난다.
export function receiveFile(req: Request): Promise<UploadSource> {
  const type = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data/i.test(type) || !req.body) return Promise.reject(new CourseError(400, 'Expected multipart/form-data'));
  const len = Number(req.headers.get('content-length'));
  // 본문 전체가 상한 + 여유(헤더·경계 64KB)보다 크면 읽지 않고 거절
  if (Number.isFinite(len) && len > maxUploadBytes() + 64 * 1024) return Promise.reject(new CourseError(413, TOO_LARGE));
  return new Promise((resolveFile, reject) => {
    let bb: Busboy.Busboy;
    try {
      bb = Busboy({ headers: { 'content-type': type }, defParamCharset: 'utf8', limits: { files: 1, fileSize: maxUploadBytes() + 1, fields: 10, parts: 20 } });
    } catch {
      reject(new CourseError(400, 'Invalid multipart body'));
      return;
    }
    const body = Readable.fromWeb(req.body as unknown as NodeWebReadableStream<Uint8Array>);
    let got: Readable | null = null;
    const fail = (e: unknown) => {
      if (got) got.destroy(e instanceof Error ? e : new Error('Upload aborted'));
      else reject(new CourseError(400, 'Invalid multipart body'));
      body.destroy();
    };
    bb.on('file', (_field, stream, info) => {
      if (got) {
        stream.resume();
        return;
      }
      got = stream;
      // 받는 쪽이 중간에 그만두면(상한 초과·PDF 아님) 나머지 본문은 읽지 않는다
      stream.once('close', () => {
        if (!stream.readableEnded) body.destroy();
      });
      // filename 없는 application/octet-stream 파트도 busboy 는 파일로 준다 — 빈 이름은 cleanFileName 이 'file' 로 바꾼다
      resolveFile({ name: info.filename ?? '', stream: () => stream });
    });
    bb.on('error', fail);
    bb.on('close', () => {
      if (!got) reject(new CourseError(400, 'No file'));
    });
    body.on('error', fail);
    body.pipe(bb);
  });
}
