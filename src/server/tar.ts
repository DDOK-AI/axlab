import { Readable } from 'node:stream';
import { unsafeName } from './safe-zip';

// 최소 tar 작성기(POSIX ustar + PAX 확장 머리글) — 실습 자료 묶음(materials.ts) 전용, 의존성 없음.
//  - 파일만(폴더 항목 없음 — 풀 때 상위 폴더는 풀기 도구가 만든다), mode 0644, uid/gid 0, mtime 은 부르는 쪽이 정한 한 값.
//  - 경로가 100바이트를 넘거나 ASCII 가 아니면 PAX 'x' 머리글(path=…, UTF-8)을 앞에 붙인다 — ustar name 칸은 ASCII 로 줄인 이름.
//  - 순서는 경로 정렬(같은 입력이면 같은 바이트).
// gzip 은 부르는 쪽이 node:zlib 로 감싼다.

export interface TarFile {
  /** 묶음 안 경로('a/b.txt' — '/' 구분, 상대 경로) */
  path: string;
  size: number;
  /** 내용 — size 바이트를 정확히 내야 한다 */
  open(): AsyncIterable<Buffer | Uint8Array>;
}

const BLOCK = 512;
const NAME_MAX = 100;
// ustar size 칸(11자리 8진수)의 상한 — 넘으면 PAX size 가 필요한데 실습 자료 상한(1GB)보다 훨씬 크다
const USTAR_SIZE_MAX = 0o77777777777;
export const TAR_BAD_PATH = 'Unsafe path in archive';

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, '0') + '\0';
}

function header(name: string, size: number, mtime: number, type: '0' | 'x'): Buffer {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, NAME_MAX, 'utf8');
  h.write(octal(0o644, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii'); // uid
  h.write(octal(0, 8), 116, 'ascii'); // gid
  h.write(octal(size, 12), 124, 'ascii');
  h.write(octal(mtime, 12), 136, 'ascii');
  h.fill(0x20, 148, 156); // 체크섬 칸은 계산할 때 공백 8개로 본다
  h.write(type, 156, 'ascii');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

const pad = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

// PAX 레코드 "<길이> path=<값>\n" — 길이는 자기 자신의 자릿수까지 센다
function paxRecord(key: string, value: string): Buffer {
  const body = ' ' + key + '=' + value + '\n';
  const bodyLen = Buffer.byteLength(body, 'utf8');
  let len = bodyLen + 1;
  while (String(len).length + bodyLen !== len) len = String(len).length + bodyLen;
  return Buffer.from(len + body, 'utf8');
}

// ustar name 칸에 넣을 ASCII 이름(PAX 를 모르는 도구용 — 경로 모양은 유지). 뒤 100자로 자르면 '..'·빈 조각(맨 앞 '/')이
// 생길 수 있다 — 그런 조각은 '_' 로 바꿔 경로 밖을 가리키지 않게 한다
export function asciiName(path: string): string {
  const a = path.replace(/[^\x20-\x7e]/g, '_');
  const cut = a.length <= NAME_MAX ? a : a.slice(a.length - NAME_MAX);
  return safeSegments(cut);
}

const safeSegments = (p: string) =>
  p
    .split('/')
    .map((seg) => (seg === '' || seg === '.' || seg === '..' ? '_' : seg))
    .join('/');

function checkPath(p: string): void {
  if (unsafeName(p) || p.endsWith('/') || p.split('/').some((s) => s === '' || s === '.')) throw new Error(TAR_BAD_PATH);
}

/** 정렬한 순서로 tar 바이트를 낸다. 경로가 안전하지 않거나 겹치면 던진다. mtime = 초 단위 */
export async function* tarChunks(files: TarFile[], mtimeSec: number): AsyncGenerator<Buffer> {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (let i = 0; i < sorted.length; i++) {
    checkPath(sorted[i].path);
    if (i && sorted[i].path === sorted[i - 1].path) throw new Error(TAR_BAD_PATH);
    if (sorted[i].size > USTAR_SIZE_MAX || sorted[i].size < 0) throw new Error('File too large for tar');
  }
  const mtime = Math.max(0, Math.floor(mtimeSec));
  for (const f of sorted) {
    const needPax = Buffer.byteLength(f.path, 'utf8') > NAME_MAX || /[^\x20-\x7e]/.test(f.path);
    if (needPax) {
      const rec = paxRecord('path', f.path);
      yield header(safeSegments(('PaxHeader/' + asciiName(f.path)).slice(0, NAME_MAX)), rec.length, mtime, 'x');
      yield Buffer.concat([rec, pad(rec.length)]);
    }
    yield header(needPax ? asciiName(f.path) : f.path, f.size, mtime, '0');
    let n = 0;
    for await (const chunk of f.open()) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      n += b.length;
      if (n > f.size) throw new Error('File changed while archiving');
      yield b;
    }
    if (n !== f.size) throw new Error('File changed while archiving');
    yield pad(f.size);
  }
  yield Buffer.alloc(BLOCK * 2);
}

export const tarStream = (files: TarFile[], mtimeSec: number): Readable => Readable.from(tarChunks(files, mtimeSec));
