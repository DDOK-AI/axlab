// LMS 화면을 다른 출처가 틀(iframe)에 넣지 못하게 한다(클릭재킹). next.config.ts 의 headers() 가 쓴다.
// - 기본: 같은 출처만(frame-ancestors 'self' + X-Frame-Options SAMEORIGIN) — LMS 는 자기 화면만 틀에 넣는다
//   (실습 iframe 은 LMS 가 다른 출처를 넣는 반대 방향이라 무관).
// - /pair·/login: 아무도 못 넣는다('none' + DENY) — 한 번의 클릭이 자리 페어링·로그인이다.
// - 교안 파일(/api/courses/<id>/deck/…)은 제외: 자기 샌드박스 CSP(src/server/deck.ts DECK_HEADERS)를 그대로 쓰고 과정 화면 iframe 에 들어간다.
// Next 규칙: 같은 경로에 같은 머리글이 여러 규칙으로 맞으면 뒤의 것이 이긴다 — 엄격한 규칙을 뒤에 둔다.
export const FRAME_SELF = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
];
export const FRAME_NONE = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
];

export function frameHeaders() {
  return [
    { source: '/:path((?!api/courses/[^/]+/deck/).*)', headers: FRAME_SELF },
    { source: '/pair', headers: FRAME_NONE },
    { source: '/login', headers: FRAME_NONE },
  ];
}
