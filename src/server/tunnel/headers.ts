// 터널을 지나는 헤더 거르기 — 허브가 유일한 관문이다.
// 브라우저 → 교육생 PC: 홉 단위·서버 인증 정보(Authorization·프록시·x-axlab-*·전달 IP 헤더)를 빼고,
//   Cookie 에서는 서버 소유 쿠키(LMS 세션·실습 티켓 쿠키·__Host-/__Secure- 접두)를 뺀다. IDE 쿠키(_xsrf, username-* …)는 둔다.
//   쿠키는 포트를 가리지 않으므로(LAN 모드: LMS 와 실습 출처가 같은 호스트) 이 거르기가 없으면 강사 세션 쿠키가 교육생 PC 로 간다.
// 교육생 PC → 브라우저: 홉 단위 헤더를 빼고, Set-Cookie 는 이름 없는 것·서버 소유 이름은 버리고, 나머지는 Domain 을 지워 host-only 로,
//   Path 를 그 실습의 기준 경로(/lab/<labId>/) 아래로 묶는다 — IDE 쿠키가 LMS(쿠키 폭탄 → 431)나 다른 자리로 가지 않게.
//   응답당 SET_COOKIE_MAX 줄, 줄마다 SET_COOKIE_MAX_BYTES 까지(넘는 것은 버림).
//   출처·사이트 전체에 미치는 머리글(RESPONSE_DROP)은 버린다 — Clear-Site-Data: "cookies" 는 등록 도메인(LAN 은 IP) 전체의 쿠키를 지워
//   강사가 보기만 해도 LMS 에서 로그아웃된다(__Host- 쿠키 포함). Service-Worker-Allowed 는 서비스 워커 범위를 실습 경로 밖으로 넓힌다.
// 브라우저 쪽 오류 응답(HTTP 상태·WS 닫힘 코드)도 여기 둔다.
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FrameHeaders } from './protocol';

/** 실습 출처 세션 쿠키 이름 접두(Task 4 가 `axlab_lab_<labId>` 로 쓴다) — client 가 읽거나 덮어쓸 수 없다 */
export const LAB_COOKIE_PREFIX = 'axlab_lab';

// 홉 단위 헤더(RFC 9110 §7.6.1)
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'http2-settings']);
// WebSocket 핸드셰이크 헤더 — 각 구간이 자기 것을 새로 만든다(sec-websocket-protocol 은 넘긴다)
export const WS_HANDSHAKE: ReadonlySet<string> = new Set(['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-accept']);
// 교육생 PC 로 넘기지 않는 요청 헤더(서버 인증·접속 정보)
const REQUEST_DROP = new Set(['authorization', 'forwarded', 'x-real-ip', 'true-client-ip', 'x-client-ip', 'x-cluster-client-ip', 'x-original-forwarded-for']);
const REQUEST_DROP_PREFIX = ['proxy-', 'x-axlab-', 'x-forwarded-', 'cf-'];
// 서버 소유 쿠키 이름 접두(소문자 비교)
const SERVER_COOKIE_PREFIX = ['better-auth.', '__secure-better-auth.', '__host-', '__secure-', LAB_COOKIE_PREFIX];
/** client 응답에서 버리는 머리글 — 출처·사이트 전체 상태(쿠키 지우기·서비스 워커 범위·보고 끝점·대체 서비스)를 건드린다 */
export const RESPONSE_DROP: ReadonlySet<string> = new Set(['clear-site-data', 'service-worker-allowed', 'nel', 'report-to', 'reporting-endpoints', 'alt-svc']);
export const SET_COOKIE_MAX = 20;
export const SET_COOKIE_MAX_BYTES = 4096;

/** 실습의 기준 경로 — 실습 화면은 이 아래에서만 서빙된다 */
export const labBasePath = (labId: string): string => `/lab/${labId}/`;

export function isServerCookie(name: string): boolean {
  const n = name.trim().toLowerCase();
  return SERVER_COOKIE_PREFIX.some((p) => n.startsWith(p));
}

/** 홉 단위 헤더(+ Connection 에 적힌 이름)를 뺀 사본. 이름은 소문자. */
export function stripHopByHop(h: IncomingHttpHeaders | FrameHeaders, extra?: ReadonlySet<string>): FrameHeaders {
  const listed = new Set<string>();
  for (const [k, v] of Object.entries(h))
    if (k.toLowerCase() === 'connection') for (const x of [v].flat()) if (typeof x === 'string') for (const n of x.split(',')) listed.add(n.trim().toLowerCase());
  const out: FrameHeaders = {};
  for (const [k, v] of Object.entries(h)) {
    const name = k.toLowerCase();
    if (v === undefined || HOP_BY_HOP.has(name) || listed.has(name) || extra?.has(name)) continue;
    out[name] = Array.isArray(v) ? v.map(String) : String(v);
  }
  return out;
}

function filterCookie(v: string | string[]): string | null {
  const kept = [v]
    .flat()
    .flatMap((x) => x.split(';'))
    .map((p) => p.trim())
    .filter((p) => p && !isServerCookie(p.split('=')[0]));
  return kept.length ? kept.join('; ') : null;
}

/** 브라우저 요청 → client 로 보낼 헤더 */
export function requestHeadersForClient(h: IncomingHttpHeaders, ws = false): FrameHeaders {
  const out = stripHopByHop(h, ws ? WS_HANDSHAKE : undefined);
  for (const name of Object.keys(out)) {
    if (REQUEST_DROP.has(name) || REQUEST_DROP_PREFIX.some((p) => name.startsWith(p))) delete out[name];
  }
  if (out.cookie !== undefined) {
    const c = filterCookie(out.cookie);
    if (c === null) delete out.cookie;
    else out.cookie = c;
  }
  return out;
}

// Set-Cookie 한 줄 → 버릴 것이면 null, 아니면 Domain 을 지우고 Path 를 basePath 아래로 묶은 줄.
// 이름 없는 쿠키(`=better-auth.session_token=X`, `=` 없는 첫 조각)는 브라우저가 값 전체를 `이름=값` 처럼 보내므로 버린다.
function filterSetCookie(line: string, basePath: string): string | null {
  if (Buffer.byteLength(line) > SET_COOKIE_MAX_BYTES) return null;
  const [pair, ...attrs] = line.split(';');
  const eq = pair.indexOf('=');
  if (eq < 0) return null;
  const name = pair.slice(0, eq).trim();
  if (!name || isServerCookie(name)) return null;
  let path = basePath;
  const kept = attrs.filter((a) => {
    const m = /^\s*(domain|path)\s*(?:=(.*))?$/i.exec(a);
    if (!m) return true;
    const v = (m[2] ?? '').trim();
    if (m[1].toLowerCase() === 'path' && v.startsWith(basePath)) path = v;
    return false;
  });
  return [pair, ...kept.map((a) => a.trim()).filter(Boolean)].map((p, i) => (i ? ' ' + p : p)).join(';') + `; Path=${path}`;
}

/** client 응답 → 브라우저로 보낼 헤더. basePath 는 그 실습의 기준 경로(`/lab/<labId>/`) */
export function responseHeadersForBrowser(h: FrameHeaders, basePath: string): FrameHeaders {
  const out = stripHopByHop(h, RESPONSE_DROP);
  if (out['set-cookie'] !== undefined) {
    const kept = [out['set-cookie']]
      .flat()
      .map((l) => filterSetCookie(l, basePath))
      .filter((x): x is string => x !== null)
      .slice(0, SET_COOKIE_MAX);
    if (kept.length) out['set-cookie'] = kept;
    else delete out['set-cookie'];
  }
  return out;
}

export function rejectSocket(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  // 응답을 다 보낸 뒤 닫는다(ws 의 abortHandshake 와 같은 방식)
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function plainError(res: ServerResponse, status: number): void {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`${status} ${STATUS_CODES[status] ?? ''}\n`);
}

// 브라우저로 보낼 수 있는 닫힘 코드(1005 '코드 없음'은 1000, 그 밖의 예약 코드는 1011)
export function sendableCode(code: number): number {
  if (code === 1005) return 1000;
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999) ? code : 1011;
}
