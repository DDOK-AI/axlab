import { describe, expect, it } from 'vitest';
import { LAB_COOKIE_PREFIX, RESPONSE_DROP, SET_COOKIE_MAX, SET_COOKIE_MAX_BYTES, isServerCookie, labBasePath, requestHeadersForClient, responseHeadersForBrowser } from '@/server/tunnel/headers';

const BASE = labBasePath('dev-a');

describe('터널 헤더 거르기', () => {
  it('서버 소유 쿠키 이름(대소문자 무관)', () => {
    for (const n of ['better-auth.session_token', '__Secure-better-auth.session_token', '__Host-x', '__secure-y', 'AXLAB_LAB_dev', `${LAB_COOKIE_PREFIX}_abc`]) expect(isServerCookie(n), n).toBe(true);
    for (const n of ['_xsrf', 'username-localhost-8888', 'code-server-session', 'better-authx']) expect(isServerCookie(n), n).toBe(false);
  });

  it('요청: 인증·전달 헤더 제거, Cookie 는 IDE 쿠키만', () => {
    const out = requestHeadersForClient({
      cookie: 'better-auth.session_token=S; _xsrf=x;  username-a=u ; __Host-h=1',
      authorization: 'Bearer t',
      'proxy-authorization': 'x',
      'x-axlab-peer': '1',
      'x-forwarded-host': 'h',
      forwarded: 'for=1',
      'x-real-ip': '1',
      'x-client-ip': '1',
      'x-cluster-client-ip': '1',
      'true-client-ip': '1',
      'x-original-forwarded-for': '1',
      'cf-ipcountry': 'KR',
      accept: 'text/html',
    });
    expect(out).toEqual({ cookie: '_xsrf=x; username-a=u', accept: 'text/html' });
    expect(requestHeadersForClient({ cookie: 'better-auth.session_token=S' })).toEqual({});
  });

  it('WS 요청은 핸드셰이크 헤더도 뺀다(하위 프로토콜은 둔다)', () => {
    const out = requestHeadersForClient({ 'sec-websocket-key': 'k', 'sec-websocket-version': '13', 'sec-websocket-extensions': 'permessage-deflate', 'sec-websocket-protocol': 'p', upgrade: 'websocket', connection: 'Upgrade' }, true);
    expect(out).toEqual({ 'sec-websocket-protocol': 'p' });
  });

  it('응답: 서버 쿠키 Set-Cookie 버림, 나머지는 Domain 제거(host-only)·Path 는 실습 경로 아래로, 다 버리면 헤더 없음', () => {
    const out = responseHeadersForBrowser(
      {
        'set-cookie': ['better-auth.session_token=e; Path=/', '_xsrf=y; Domain=lab.example; Path=/', 'k=v;Domain;Secure', 'axlab_lab_x=f'],
        'content-type': 'text/html',
        'transfer-encoding': 'chunked',
      },
      BASE,
    );
    expect(out).toEqual({ 'set-cookie': [`_xsrf=y; Path=${BASE}`, `k=v; Secure; Path=${BASE}`], 'content-type': 'text/html' });
    expect(responseHeadersForBrowser({ 'set-cookie': '__Host-a=1; Path=/' }, BASE)).toEqual({});
  });

  it('이름 없는 Set-Cookie 는 버린다(브라우저가 값을 이름=값으로 보내 LMS 세션을 바꿔칠 수 있다)', () => {
    const lines = ['=better-auth.session_token=STUDENT; Path=/api', ' =x', 'better-auth.session_token', 'novalue; Path=/', '  = ; Path=/'];
    expect(responseHeadersForBrowser({ 'set-cookie': lines }, BASE)).toEqual({});
  });

  it('Path: / 와 다른 실습 경로는 이 실습 경로로, 이 실습 아래 경로는 그대로, 없으면 추가', () => {
    const out = responseHeadersForBrowser(
      { 'set-cookie': ['a=1; Path=/', 'b=2; path=/lab/dev-b/', 'c=3; Path=/lab/dev-a/api/', 'd=4', 'e=5; Path=/lab/dev-a', 'f=6; Path=/lab/dev-a/x; Path=/'] },
      BASE,
    );
    expect(out['set-cookie']).toEqual([`a=1; Path=${BASE}`, `b=2; Path=${BASE}`, 'c=3; Path=/lab/dev-a/api/', `d=4; Path=${BASE}`, `e=5; Path=${BASE}`, 'f=6; Path=/lab/dev-a/x']);
  });

  it(`Set-Cookie 는 응답당 ${SET_COOKIE_MAX} 줄, 줄마다 ${SET_COOKIE_MAX_BYTES} 바이트까지`, () => {
    const big = 'big=' + 'x'.repeat(SET_COOKIE_MAX_BYTES);
    const many = Array.from({ length: 30 }, (_, i) => `c${i}=v`);
    const out = responseHeadersForBrowser({ 'set-cookie': [big, ...many] }, BASE);
    expect(out['set-cookie']).toEqual(many.slice(0, SET_COOKIE_MAX).map((l) => `${l}; Path=${BASE}`));
  });
  it('응답: 사이트·출처 전체에 미치는 머리글은 버린다(Clear-Site-Data 는 강사의 LMS 쿠키까지 지운다 — 이름 대소문자 무관)', () => {
    const danger = {
      'Clear-Site-Data': '"cookies"',
      'service-worker-allowed': '/',
      nel: '{"report_to":"x","max_age":1}',
      'report-to': '{"group":"x"}',
      'reporting-endpoints': 'x="https://evil.example"',
      'alt-svc': 'h3=":443"',
      etag: '"e"',
    };
    expect(responseHeadersForBrowser(danger, BASE)).toEqual({ etag: '"e"' });
    expect([...RESPONSE_DROP].sort()).toEqual(['alt-svc', 'clear-site-data', 'nel', 'report-to', 'reporting-endpoints', 'service-worker-allowed']);
  });
});
