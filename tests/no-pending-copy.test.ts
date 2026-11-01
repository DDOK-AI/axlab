import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// 화면에 '준비 중' 막다른 길을 두지 않는다(v1 정리). 아직 없는 기능은 메뉴에서 빼거나 사실대로 쓴다.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test('src 에 "준비 중" 문구가 없다', () => {
  const hits = walk(join(__dirname, '..', 'src')).filter((p) => readFileSync(p, 'utf8').includes('준비 중'));
  expect(hits).toEqual([]);
});
