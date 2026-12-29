import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { buildWiki, slug } from '../scripts/build-wiki.mjs';

test('위키 원고의 링크가 모두 살아 있고, 게시본은 위키·저장소 주소를 쓴다', () => {
  const { files, errors } = buildWiki();
  expect(errors).toEqual([]);
  expect(Object.keys(files)).toEqual(expect.arrayContaining(['Home.md', '_Sidebar.md', '_Footer.md']));
  expect(files['README.md']).toBeUndefined();
  for (const [name, text] of Object.entries(files)) expect(text, name).not.toMatch(/\]\((\.\.\/|[^)\s:]+\.md[)#])/);
  expect(files['Home.md']).toContain('https://raw.githubusercontent.com/DDOK-AI/axlab/main/docs/images/lecture.png');
});

test('강사 한 줄의 버전이 package.json 과 같다', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  for (const text of Object.values(buildWiki().files)) for (const m of text.matchAll(/axlab\[server\]==([\w.]+)/g)) expect(m[1]).toBe(version);
});

test('제목 앵커는 GitHub 규칙', () => {
  expect(slug('Docker로 실행')).toBe('docker로-실행');
  expect(slug('1. 준비물 확인')).toBe('1-준비물-확인');
});
