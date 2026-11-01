import { buffer } from 'node:stream/consumers';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { asciiName, tarStream, type TarFile } from '@/server/tar';
import { readTar, readTarGz } from './helpers/tar';

// 최소 ustar(+PAX) 작성기: 파일만·0644·정한 mtime·경로 정렬·긴 이름/한글은 PAX path. 테스트 쪽 별도 읽기로 왕복.
const file = (path: string, text: string): TarFile => {
  const data = Buffer.from(text, 'utf8');
  return { path, size: data.length, open: async function* () { yield data; } };
};
const build = (files: TarFile[], mtime = 1_793_000_000) => buffer(tarStream(files, mtime));

test('왕복: 정렬 순서·내용·mode 0644·mtime·형식 0, 512 바이트 블록 + 끝 두 블록', async () => {
  const tar = await build([file('b.txt', 'B'), file('a/x.py', 'print(1)\n'), file('a.csv', ''), file('big.bin', 'z'.repeat(1300))]);
  expect(tar.length % 512).toBe(0);
  expect(tar.subarray(tar.length - 1024).every((b) => b === 0)).toBe(true);
  const got = readTar(tar);
  expect(got.map((e) => e.path)).toEqual(['a.csv', 'a/x.py', 'b.txt', 'big.bin']);
  expect(got.map((e) => e.data.toString())).toEqual(['', 'print(1)\n', 'B', 'z'.repeat(1300)]);
  for (const e of got) {
    expect(e.type).toBe('0');
    expect(e.mode).toBe(0o644);
    expect(e.mtime).toBe(1_793_000_000);
  }
});

test('100바이트 넘는 경로·ASCII 아닌 경로는 PAX path, 100바이트 딱 맞으면 ustar 그대로', async () => {
  const long = 'deep/'.repeat(30) + 'notebook.ipynb';
  const exact = 'x'.repeat(96) + '.txt';
  const ko = '실습/데이터.csv';
  const got = readTar(await build([file(long, 'L'), file(exact, 'E'), file(ko, '가')]));
  const by = Object.fromEntries(got.map((e) => [e.path, e]));
  expect(by[long].data.toString()).toBe('L');
  expect(by[long].rawName.length).toBeLessThanOrEqual(100);
  expect(by[exact].rawName).toBe(exact);
  expect(by[ko].data.toString()).toBe('가');
  expect(by[ko].rawName).toMatch(/^[\x20-\x7e]+$/);
});

test('같은 입력이면 같은 바이트(순서 무관)', async () => {
  const a = await build([file('b', '2'), file('a', '1')]);
  const b = await build([file('a', '1'), file('b', '2')]);
  expect(a.equals(b)).toBe(true);
  expect(readTarGz(gzipSync(a)).length).toBe(2);
});

test('안전하지 않은 경로·겹치는 경로·크기 불일치는 던진다', async () => {
  for (const p of ['../x', '/etc/x', 'a/../../x', 'a\\b', 'C:x', '', 'a/', 'a//b', './a'])
    await expect(build([file(p, 'x')])).rejects.toThrow();
  await expect(build([file('a', '1'), file('a', '2')])).rejects.toThrow();
  const liar: TarFile = { path: 'a', size: 5, open: async function* () { yield Buffer.from('abc'); } };
  await expect(build([liar])).rejects.toThrow('File changed while archiving');
});

test('ustar 대체 이름은 잘라도 .. 조각·맨 앞 / 가 생기지 않는다(PaxHeader 이름 포함)', async () => {
  const tricky = 'foo../' + 'y'.repeat(97); // 뒤 100자 = '../yyy…'
  expect(asciiName(tricky).split('/')).not.toContain('..');
  expect(asciiName(tricky).startsWith('/')).toBe(false);
  const slash = 'a/'.repeat(60) + 'b'; // 잘린 앞이 '/' 로 시작
  expect(asciiName(slash).startsWith('/')).toBe(false);
  expect(asciiName('x/../y')).toBe('x/_/y');
  const got = readTar(await build([file(tricky, 'T'), file('dots/' + '..z'.repeat(40), 'Z')]));
  for (const e of got) expect(e.rawName.split('/').some((seg) => seg === '..' || seg === '')).toBe(false);
  expect(got.map((e) => e.data.toString()).sort()).toEqual(['T', 'Z']);
});
