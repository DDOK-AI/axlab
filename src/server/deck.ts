import { createHmac, timingSafeEqual } from 'node:crypto';
import { copyFileSync, createReadStream, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, extname } from 'node:path';
import { Readable } from 'node:stream';
import { and, eq } from 'drizzle-orm';
import { resolveSecret } from './auth';
import { CourseError } from './courses';
import { dataDir, getDb } from './db';
import { courseMembers, courses } from './db/schema';
import { featureBlocked } from './features';
import { extractZipFiles, openSafeZip, type OpenedZip } from './safe-zip';

// HTML 교안: .html 하나 또는 index.html 이 든 .zip. 풀어서 AXLAB_DATA_DIR/files/<과정>/deck-<파일 id>/ 에 둔다(진입점은 늘 index.html).
// 강사가 올린 HTML 은 임의의 스크립트다 — 앱 출처에서 돌리면 쿠키·API 에 닿는다. 그래서
//  - 응답에 CSP `sandbox allow-scripts allow-popups allow-forms`(allow-same-origin 없음) → 교안은 불투명 출처에서 돈다(새 탭으로 열어도).
//  - 화면은 같은 sandbox 속성의 iframe 으로만 보여 준다(src/components/course/learn/HtmlDeck.tsx).
//  - 불투명 출처의 하위 요청(css·js·이미지)에는 세션 쿠키가 붙지 않는다(SameSite) — 그래서 주소에 열쇠(key)를 넣는다:
//    /api/courses/<과정>/deck/<key>/<파일 경로>. key = 사람·교안 파일·만료를 서버 비밀로 서명한 값(12시간).
//    요청마다 그 사람이 아직 과정 소속인지, 교안 기능이 막히지 않았는지, 그 파일이 지금 교안인지 다시 본다.

export const DECK_MAX_ENTRIES = 2000;
export const DECK_KEY_TTL_MS = 12 * 60 * 60 * 1000;
export const DECK_BAD_PATH = 'Deck zip has an unsafe path';
export const DECK_NO_INDEX = 'Deck zip needs index.html at the top or in one top-level folder';
export const DECK_TOO_MANY = 'Deck zip has too many files';
export const DECK_BAD_ZIP = 'Not a valid zip file';
export const DECK_CONFLICT = 'Deck zip has duplicate paths or a file and a folder with the same name';

export function deckDir(courseId: string, fileId: string): string {
  return join(dataDir(), 'files', courseId, 'deck-' + fileId);
}

export function removeDeckDir(courseId: string, fileId: string): void {
  rmSync(deckDir(courseId, fileId), { recursive: true, force: true });
}

// ── 풀기 ───────────────────────────────────────────────────────────────────

export function installHtmlDeck(htmlPath: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  copyFileSync(htmlPath, join(dest, 'index.html'));
}

const ZIP_MSG = { badPath: DECK_BAD_PATH, tooMany: DECK_TOO_MANY, badZip: DECK_BAD_ZIP, conflict: DECK_CONFLICT, tooLarge: 'File too large' };

// zip 을 dest 에 푼다(안전 규칙은 ./safe-zip.ts). 진입점: 맨 위 index.html, 아니면 맨 위 폴더 하나 안의 index.html(그 폴더를 벗긴다).
export async function installZipDeck(zipPath: string, dest: string, maxBytes: number): Promise<void> {
  let z: OpenedZip | null = null;
  try {
    z = await openSafeZip(zipPath, { maxEntries: DECK_MAX_ENTRIES, maxBytes }, ZIP_MSG);
    const names = z.files.map((e) => e.fileName);
    let prefix = '';
    if (!names.includes('index.html')) {
      const tops = new Set(names.map((n) => (n.includes('/') ? n.slice(0, n.indexOf('/') + 1) : '')));
      const only = tops.size === 1 ? [...tops][0] : '';
      if (!only || !names.includes(only + 'index.html')) throw new CourseError(400, DECK_NO_INDEX);
      prefix = only;
    }
    await extractZipFiles(z, dest, prefix, maxBytes, ZIP_MSG);
  } catch (e) {
    rmSync(dest, { recursive: true, force: true });
    throw e;
  } finally {
    z?.close();
  }
}

// ── 열쇠 ───────────────────────────────────────────────────────────────────

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const sign = (courseId: string, payload: string) =>
  createHmac('sha256', resolveSecret()).update('axlab-deck|' + courseId + '|' + payload).digest('base64url').slice(0, 32);

export function deckKey(courseId: string, fileId: string, userId: string, now: number = Date.now()): string {
  const payload = b64([userId, fileId, String(now + DECK_KEY_TTL_MS)].join('\n'));
  return payload + '.' + sign(courseId, payload);
}

export function verifyDeckKey(key: string, courseId: string, now: number = Date.now()): { userId: string; fileId: string } | null {
  const dot = key.indexOf('.');
  if (dot <= 0) return null;
  const payload = key.slice(0, dot);
  const got = Buffer.from(key.slice(dot + 1));
  const want = Buffer.from(sign(courseId, payload));
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const [userId, fileId, exp] = Buffer.from(payload, 'base64url').toString('utf8').split('\n');
  if (!userId || !fileId || !(Number(exp) > now)) return null;
  return { userId, fileId };
}

// 학습 화면이 iframe 에 넣는 주소(그 사람 열쇠)
export function deckEntryUrl(courseId: string, fileId: string, userId: string): string {
  return '/api/courses/' + encodeURIComponent(courseId) + '/deck/' + deckKey(courseId, fileId, userId) + '/index.html';
}

// ── 보내기 ─────────────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.csv': 'text/csv; charset=utf-8',
};
export const mimeOf = (name: string) => MIME[extname(name).toLowerCase()] ?? 'application/octet-stream';

// 교안 파일 응답 머리글: 불투명 출처 샌드박스(allow-same-origin 없음) · 형식 추측 금지
export const DECK_HEADERS = {
  'content-security-policy': 'sandbox allow-scripts allow-popups allow-forms',
  'x-content-type-options': 'nosniff',
  'cache-control': 'private, no-cache',
  // 주소에 열쇠가 있다 — 교안이 부르는 외부 주소(CDN 등)로 Referer 가 새지 않게
  'referrer-policy': 'no-referrer',
} as const;

const badSeg = (s: string) => !s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0');

// segments = [key, ...경로]. 열쇠가 틀리거나 만료·소속 아님·교안 꺼짐·지금 교안이 아니면 403, 경로가 이상하거나 없으면 404.
export function openDeckAsset(courseId: string, segments: string[]): { stream: ReadableStream<Uint8Array>; size: number; type: string } {
  const [key, ...rest] = segments;
  const who = key ? verifyDeckKey(key, courseId) : null;
  if (!who) throw new CourseError(403, 'Forbidden');
  const db = getDb();
  const m = db
    .select({ role: courseMembers.role })
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, who.userId)))
    .get();
  if (!m || featureBlocked(courseId, who.userId, 'slides')) throw new CourseError(403, 'Forbidden');
  const c = db.select({ fileId: courses.slideFileId, kind: courses.slideKind }).from(courses).where(eq(courses.id, courseId)).get();
  if (!c || c.kind !== 'html' || c.fileId !== who.fileId) throw new CourseError(403, 'Forbidden');

  const path = rest.length ? rest : ['index.html'];
  if (path.some(badSeg)) throw new CourseError(404, 'Not found');
  const root = deckDir(courseId, who.fileId);
  const p = resolve(root, ...path);
  const r = relative(root, p);
  if (!r || r.startsWith('..') || isAbsolute(r)) throw new CourseError(404, 'Not found');
  let st;
  try {
    st = lstatSync(p);
  } catch {
    throw new CourseError(404, 'Not found');
  }
  if (!st.isFile()) throw new CourseError(404, 'Not found');
  return {
    stream: Readable.toWeb(createReadStream(p)) as unknown as ReadableStream<Uint8Array>,
    size: st.size,
    type: mimeOf(p),
  };
}
