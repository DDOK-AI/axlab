import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import PairScreen from '@/components/pair/PairScreen';
import { SEAT_REMOTE_ACCESS_NOTICE } from '@/lib/seats';

// 페어 화면: 앉기 버튼 옆에 착석 고지(강사·보조강사가 이 PC 의 실습 환경을 내 계정 권한으로 열 수 있음)
const base = {
  code: 'ABCD2345',
  device: { name: '3번 자리', hostname: 'pc-03', os: 'macOS', seatedElsewhere: false },
  problem: null,
  viewerName: '김교육',
  loginHref: '/login',
};
const render = (p: Partial<Parameters<typeof PairScreen>[0]>) => renderToStaticMarkup(createElement(PairScreen, { ...base, courses: [], ...p }));

test('앉을 수 있으면 앉기 버튼과 함께 착석 고지를 보여 준다', () => {
  const html = render({ courses: [{ id: 'c1', title: '파이썬 기초' }] });
  expect(html).toContain('이 자리에 앉기');
  expect(html).toContain(SEAT_REMOTE_ACCESS_NOTICE);
  expect(html.indexOf(SEAT_REMOTE_ACCESS_NOTICE)).toBeLessThan(html.indexOf('이 자리에 앉기'));
});

test('앉을 과정이 없거나 코드가 틀리면(버튼 없음) 고지도 없다', () => {
  expect(render({})).not.toContain(SEAT_REMOTE_ACCESS_NOTICE);
  expect(render({ problem: 'invalid', courses: [{ id: 'c1', title: '파이썬 기초' }] })).not.toContain(SEAT_REMOTE_ACCESS_NOTICE);
});
