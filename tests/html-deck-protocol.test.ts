import { expect, test } from 'vitest';
import { DECK_SANDBOX, parseDeckState } from '@/components/course/learn/HtmlDeck';

// 교안 → 앱 메시지 검사(docs/html-decks.md). 모양이 틀리면 무시한다.
test('axlab:state 만 받는다 — 정수 쪽 1..total, total ≤ 10000', () => {
  expect(parseDeckState({ type: 'axlab:state', page: 2, total: 10 })).toEqual({ page: 2, total: 10 });
  for (const bad of [
    null, 'axlab:state', 42, [], {},
    { type: 'axlab:goto', page: 1, total: 1 },
    { type: 'axlab:state', page: 0, total: 3 },
    { type: 'axlab:state', page: 4, total: 3 },
    { type: 'axlab:state', page: 1.5, total: 3 },
    { type: 'axlab:state', page: '1', total: 3 },
    { type: 'axlab:state', page: 1, total: 10001 },
    { type: 'axlab:state', page: 1 },
  ]) expect(parseDeckState(bad)).toBeNull();
});

test('iframe sandbox 에 allow-same-origin 이 없다', () => {
  expect(DECK_SANDBOX.split(' ').sort()).toEqual(['allow-forms', 'allow-popups', 'allow-scripts']);
});

test('←/→ 를 넘기지 않는 곳: 입력·라디오·선택 상자·탭·메뉴·목록·라디오 그룹·슬라이더', async () => {
  const { ARROW_OWNERS } = await import('@/components/course/learn/HtmlDeck');
  const owners = ARROW_OWNERS.split(',');
  for (const sel of ['input', 'select', 'textarea', '[role="tablist"]', '[role="menu"]', '[role="menubar"]', '[role="listbox"]', '[role="radiogroup"]', '[role="slider"]', '[role="separator"]']) {
    expect(owners).toContain(sel);
  }
  expect(owners).not.toContain('button');
});
