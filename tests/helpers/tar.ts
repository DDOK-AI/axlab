import { gunzipSync } from 'node:zlib';

// 테스트용 작은 tar 읽기(ustar + PAX 'x' path) — 서버 작성기(src/server/tar.ts)와 따로 짜서 왕복을 확인한다.
export interface TarRead {
  path: string;
  type: string;
  mode: number;
  mtime: number;
  data: Buffer;
  /** ustar name 칸 그대로(PAX 를 모르는 도구가 볼 이름) */
  rawName: string;
}

const str = (b: Buffer) => {
  const z = b.indexOf(0);
  return b.subarray(0, z < 0 ? b.length : z).toString('utf8');
};
const oct = (b: Buffer) => parseInt(str(b).trim() || '0', 8);

export function readTar(buf: Buffer): TarRead[] {
  const out: TarRead[] = [];
  let off = 0;
  let pax: Record<string, string> = {};
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    // 체크섬: 칸을 공백으로 보고 더한 값
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (sum !== oct(h.subarray(148, 156))) throw new Error('bad checksum at ' + off);
    if (h.subarray(257, 263).toString('latin1') !== 'ustar\0') throw new Error('not ustar');
    const size = oct(h.subarray(124, 136));
    const type = String.fromCharCode(h[156]);
    const data = Buffer.from(buf.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      let s = data.toString('utf8');
      pax = {};
      while (s.length) {
        const sp = s.indexOf(' ');
        const len = Number(s.slice(0, sp));
        const rec = Buffer.from(s, 'utf8').subarray(0, len).toString('utf8');
        if (Buffer.byteLength(rec, 'utf8') !== len || !rec.endsWith('\n')) throw new Error('bad pax record');
        const kv = rec.slice(sp + 1, -1);
        const eq = kv.indexOf('=');
        pax[kv.slice(0, eq)] = kv.slice(eq + 1);
        s = Buffer.from(s, 'utf8').subarray(len).toString('utf8');
      }
      continue;
    }
    const rawName = str(h.subarray(0, 100));
    const prefix = str(h.subarray(345, 500));
    out.push({ path: pax.path ?? (prefix ? prefix + '/' + rawName : rawName), type, mode: oct(h.subarray(100, 108)), mtime: oct(h.subarray(136, 148)), data, rawName });
    pax = {};
  }
  return out;
}

export const readTarGz = (gz: Buffer | Uint8Array) => readTar(gunzipSync(gz));
