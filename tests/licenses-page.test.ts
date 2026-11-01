import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { parseNoticesMarkdown } from '@/lib/notices-md';

// '오픈소스 라이선스' 화면: 앱 위치의 LICENSE·NOTICE·THIRD_PARTY_NOTICES.md 를 읽어 그린다(네트워크 없음).
describe('parseNoticesMarkdown', () => {
  test('생성기가 쓰는 모양(주석·제목·목록·표·코드 블록)', () => {
    const md = [
      '<!-- 숨김 -->',
      '<!-- axlab-third-party-manifest',
      '{"npm":[]}',
      '-->',
      '# 제목',
      '',
      '문단 `코드` 입니다.',
      '- 항목 하나',
      '- 항목 둘',
      '',
      '| 이름 | 원문 |',
      '|---|---|',
      '| a\\|b | [abc](#license-abc) |',
      '',
      '### license-abc',
      '',
      '```text',
      'MIT License',
      '<script>',
      '```',
    ].join('\n');
    expect(parseNoticesMarkdown(md)).toEqual([
      { type: 'h', level: 1, text: '제목' },
      { type: 'p', text: '문단 `코드` 입니다.' },
      { type: 'list', items: ['항목 하나', '항목 둘'] },
      { type: 'table', head: ['이름', '원문'], rows: [['a|b', '[abc](#license-abc)']] },
      { type: 'h', level: 3, text: 'license-abc' },
      { type: 'code', text: 'MIT License\n<script>' },
    ]);
  });
});

test('페이지: AXLAB 라이선스와 서드파티 고지를 그린다(HTML 은 글자로)', async () => {
  const Page = (await import('@/app/licenses/page')).default;
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain('오픈소스 라이선스');
  expect(html).toContain('Apache License');
  expect(html).toContain('주식회사 똑똑한청년들');
  expect(html).toContain('better-auth');
  expect(html).toContain('id="license-');
  expect(html).toContain('href="#license-');
  expect(html).not.toContain('axlab-third-party-manifest');
  expect(html).not.toMatch(/<script/);
});
