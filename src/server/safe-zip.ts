import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { CourseError } from './courses';

// 올린 zip 을 안전하게 푸는 공통 규칙 — HTML 교안(deck.ts)과 실습 자료(materials.ts)가 함께 쓴다.
//  - yauzl strict: 역슬래시 이름 거부, 머리글이 밝힌 크기와 실제 풀린 크기가 다르면 오류(크기 속임 차단)
//  - '..'·절대 경로·드라이브 문자·제어 문자·심볼릭 링크 거부, 같은 경로 두 번·파일과 폴더가 같은 이름이면 거부
//  - 항목 수 상한, 풀린 크기 상한(머리글 합계로 먼저, 쓰는 동안 실제 바이트로 다시)
// 오류 문구는 부르는 쪽이 정한다(화면이 문구로 안내를 고른다).

export interface ZipMessages {
  badPath: string;
  tooMany: string;
  badZip: string;
  conflict: string;
  tooLarge: string;
}

export interface ZipLimits {
  /** 파일 항목 수 상한(폴더 항목·macOS 부산물은 세지 않는다) */
  maxEntries: number;
  maxBytes: number;
}

export interface OpenedZip {
  zip: yauzl.ZipFile;
  /** 풀 파일(폴더 항목·macOS 부산물 뺌) — 이름 검사를 지난 것만 */
  files: yauzl.Entry[];
  close(): void;
}

function openZip(path: string, msg: ZipMessages): Promise<yauzl.ZipFile> {
  return new Promise((ok, fail) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true, decodeStrings: true }, (err, zip) =>
      err || !zip ? fail(new CourseError(400, msg.badZip)) : ok(zip),
    );
  });
}

// 상한은 파일 항목(폴더 항목·macOS 부산물 뺌)만 센다. 폴더 항목까지 합친 전체는 그 4배 + 1,000 에서 끊는다(목록만으로 메모리를 채우지 않게)
function readEntries(zip: yauzl.ZipFile, maxFiles: number, msg: ZipMessages): Promise<yauzl.Entry[]> {
  return new Promise((ok, fail) => {
    const out: yauzl.Entry[] = [];
    let files = 0;
    zip.on('entry', (e: yauzl.Entry) => {
      out.push(e);
      if (!e.fileName.endsWith('/') && !zipJunk(e.fileName)) files++;
      if (files > maxFiles || out.length > maxFiles * 4 + 1000) {
        fail(new CourseError(400, msg.tooMany));
        return;
      }
      zip.readEntry();
    });
    zip.on('end', () => ok(out));
    // yauzl 은 '..'·절대 경로 이름을 여기서 오류로 낸다
    zip.on('error', (e: Error) => fail(/relative path|absolute path|characters in fileName/i.test(e.message) ? new CourseError(400, msg.badPath) : new CourseError(400, msg.badZip)));
    zip.readEntry();
  });
}

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** zip·tar 안 이름 검사(yauzl 검사에 더해): 빈 이름·절대 경로·드라이브·역슬래시·'..'·제어 문자면 true */
export function unsafeName(name: string): boolean {
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('\\') || CONTROL.test(name)) return true;
  return name.split('/').some((seg) => seg === '..');
}

/** macOS 압축 부산물은 건너뛴다 */
export const zipJunk = (name: string) => name.startsWith('__MACOSX/') || name.split('/').pop() === '.DS_Store';

/** zip 을 열어 이름·링크·항목 수·(머리글) 풀린 크기를 검사한다. 닫기는 부르는 쪽(close) */
export async function openSafeZip(path: string, limits: ZipLimits, msg: ZipMessages): Promise<OpenedZip> {
  const zip = await openZip(path, msg);
  try {
    const entries = await readEntries(zip, limits.maxEntries, msg);
    let total = 0;
    const files: yauzl.Entry[] = [];
    for (const e of entries) {
      if (unsafeName(e.fileName)) throw new CourseError(400, msg.badPath);
      if (((e.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK) throw new CourseError(400, msg.badPath);
      if (e.fileName.endsWith('/') || zipJunk(e.fileName)) continue;
      total += e.uncompressedSize;
      if (total > limits.maxBytes) throw new CourseError(413, msg.tooLarge);
      files.push(e);
    }
    return { zip, files, close: () => zip.close() };
  } catch (e) {
    zip.close();
    throw e;
  }
}

/** 같은 경로 두 번, 또는 파일 'a' 와 폴더 'a/…' 가 함께 있으면 풀 수 없다 — 쓰기 전에 거부 */
export function assertNoPathConflicts(rels: string[], msg: Pick<ZipMessages, 'conflict'>): void {
  const seen = new Set<string>();
  for (const rel of rels) {
    if (seen.has(rel)) throw new CourseError(400, msg.conflict);
    seen.add(rel);
  }
  for (const rel of seen) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join('/'))) throw new CourseError(400, msg.conflict);
  }
}

/**
 * files 를 dest 아래에 푼다(이름 앞 prefix 를 벗겨서). 실제로 풀린 바이트가 maxBytes 를 넘으면 413.
 * 실패하면 dest 를 통째로 지운다. 돌려주는 값 = 쓴 상대 경로(넣은 순서).
 */
export async function extractZipFiles(z: OpenedZip, dest: string, prefix: string, maxBytes: number, msg: ZipMessages): Promise<string[]> {
  const rels = z.files.map((e) => e.fileName.slice(prefix.length)).filter(Boolean);
  const out: string[] = [];
  try {
    assertNoPathConflicts(rels, msg);
    const root = resolve(dest);
    mkdirSync(root, { recursive: true });
    let written = 0;
    for (const e of z.files) {
      const rel = e.fileName.slice(prefix.length);
      if (!rel) continue;
      const target = resolve(root, rel);
      const r = relative(root, target);
      if (!r || r.startsWith('..') || isAbsolute(r)) throw new CourseError(400, msg.badPath);
      try {
        mkdirSync(dirname(target), { recursive: true });
      } catch {
        throw new CourseError(400, msg.conflict);
      }
      const src = await new Promise<Readable>((ok, fail) => z.zip.openReadStream(e, (err, s) => (err || !s ? fail(new CourseError(400, msg.badZip)) : ok(s))));
      async function* count(source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          written += chunk.length;
          if (written > maxBytes) throw new CourseError(413, msg.tooLarge);
          yield chunk;
        }
      }
      try {
        await pipeline(src, count, createWriteStream(target, { flags: 'wx' }));
      } catch (err) {
        throw err instanceof CourseError ? err : new CourseError(400, msg.badZip);
      }
      out.push(rel);
    }
    return out;
  } catch (e) {
    rmSync(dest, { recursive: true, force: true });
    throw e;
  }
}

// ── 여러 OS 에서 풀 수 있는 이름 ───────────────────────────────────────────
// 실습 자료는 Windows·macOS·Linux 교육생 PC 에 풀린다(spec F4). 서버가 올릴 때 거부해야 강사가 바로 안다.

// Windows 가 경로 조각에 받지 않는 글자(제어 문자 포함)
const WIN_BAD_CHAR = /[<>:"\\|?*\u0000-\u001f]/;
// 예약 장치 이름 — 확장자가 붙어도(nul.txt), 대소문자 무관
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 경로 조각 하나가 Windows 에서 쓸 수 없는 이름이면 true(금지 글자·예약 장치 이름·끝의 점/공백) */
export function windowsBadSegment(seg: string): boolean {
  return WIN_BAD_CHAR.test(seg) || WIN_RESERVED.test(seg) || /[. ]$/.test(seg);
}

/** 대소문자를 가리지 않고 유니코드 정규화(NFC — macOS 는 NFD 로 적는다)를 맞춘 비교 열쇠 */
export const foldPath = (p: string) => p.normalize('NFC').toLowerCase();

export const PATH_WINDOWS_BAD = (p: string) => `Windows에서 쓸 수 없는 이름이 있어요: "${p}"`;
export const PATH_FOLD_CONFLICT = (a: string, b: string) => `대소문자나 글자 조합만 다른 같은 이름이 있어요: "${a}" · "${b}"`;

/**
 * 여러 OS 에서 풀 수 있는지: Windows 금지 이름, 대소문자·NFC 를 맞추면 같아지는 두 경로(파일 'a' 와 폴더 'A/…' 포함).
 * 정확히 같은 경로는 assertNoPathConflicts 가 따로 본다(여기서는 건너뜀). 걸리면 400(한국어 — 두 이름을 적는다).
 */
export function assertPortablePaths(paths: string[]): void {
  for (const p of paths) if (p.split('/').some(windowsBadSegment)) throw new CourseError(400, PATH_WINDOWS_BAD(p));
  // 경로 조각을 앞에서부터 이어 붙인 것마다(a, a/b, a/b/c …) 맞춘 열쇠 하나에 원래 모양 하나만
  const seen = new Map<string, { orig: string; path: string }>();
  for (const p of paths) {
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const orig = parts.slice(0, i).join('/');
      const k = foldPath(orig);
      const prev = seen.get(k);
      if (!prev) seen.set(k, { orig, path: p });
      else if (prev.orig !== orig) throw new CourseError(400, PATH_FOLD_CONFLICT(prev.path, p));
    }
  }
}
