import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { isIP } from 'node:net';

// LMS 쿠키 던지기 방어(심층) — server.ts 가 Next 앞에서, socket.ts 가 핸드셰이크에서 쓴다.
// 실습 화면(교육생 노트북 = 임의 스크립트)은 LMS 와 같은 사이트다(LAN: 같은 IP 의 다른 포트, 공개: 같은 상위 도메인의 하위 도메인).
// 쿠키는 포트를 가리지 않고, 하위 도메인은 `Domain=<상위>` 로 LMS 에 가는 쿠키를 심을 수 있다. 그래서:
// 1) LMS 인증 쿠키 이름(better-auth.* · __Secure-better-auth.* · __Host-better-auth.*)이 Cookie 에 두 번 이상 오면
//    누군가 다른 Path·Domain 으로 끼워 넣은 것 → 그 이름을 요청 경로의 모든 상위 경로 × 도메인 변형(host-only + LMS 호스트의 상위 도메인들)으로
//    지우는 Set-Cookie 를 붙인다. 겹친 이름이 **이 서버가 세션으로 읽는 이름**이면 이 요청은 로그아웃 상태로(인증 쿠키를 Cookie 에서 지움) 처리한다.
//    - http: 세션 이름은 better-auth.* — 진짜 자리(host-only, Path=/)는 지우지 않는다(다음 요청부터 진짜 세션 하나만 남는다).
//    - https: 세션 이름은 __Host-better-auth.* 뿐(하위 도메인은 __Host- 를 심을 수 없다). 다른 이름이 겹쳐도 세션은 그대로 두고
//      그 이름만 모든 자리(host-only·Path=/ 포함 — LMS 가 심지 않는 이름)에서 지운다 — 실습 하위 도메인이 강사를 계속 로그아웃시키지 못하게.
// 2) Cookie 가 16KB 를 넘으면(쿠키 폭탄 → 431 잠김) Next 로 넘기지 않고, LMS 소유가 아닌 이름을 같은 방식으로 지우는 작은 화면(큰 쿠키부터).
// 지우는 Set-Cookie 는 머리글 바이트 예산(SET_COOKIE_BUDGET) 안에서만 — 앞단 프록시의 응답 머리글 한도(흔히 32KB, nginx 기본 4–8KB 는 늘려야 함)를 넘지 않게.
// 경로는 요청 경로의 모든 상위(깊이 제한 없음 — 깊은 경로에 심은 쿠키는 그 경로에서만 보이므로 그 경로에서 지운다), 깊은 것부터.
// 남는 위험(LAN): 같은 이름·host-only·Path=/ 로 덮어쓰기(세션 바꿔치기)는 구분할 수 없고, 쿠키 통 넘침으로 진짜 쿠키가 밀려날 수 있다.
// http 에서는 __Host- 를 쓸 수 없다(공개 https 는 __Host- 이름 — src/server/auth.ts).

export const COOKIE_HEADER_LIMIT = 16 * 1024;
/** LMS·실습 서버의 요청 머리글 한도(Node 기본 16KB 보다 크게 — 쿠키 폭탄이 와도 정리 화면까지는 닿게) */
export const MAX_HEADER_SIZE = 64 * 1024;
/** 지우는 Set-Cookie 줄들의 머리글 바이트 예산(`Set-Cookie: ` + 값 + CRLF 의 합) */
export const SET_COOKIE_BUDGET = 12 * 1024;
const lineBytes = (l: string) => 'Set-Cookie: '.length + l.length + 2;
const RESET_MARK = 'axlab_cookie_reset';

const AUTH_PREFIXES = ['better-auth.', '__secure-better-auth.', '__host-better-auth.'];
// LMS 경로로 와도 되는 이름(그 밖은 LMS 가 심지 않았다)
const OWNED_PREFIXES = [...AUTH_PREFIXES, 'axlab_lab'];
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export const isAuthCookieName = (name: string) => AUTH_PREFIXES.some((p) => name.toLowerCase().startsWith(p));
const isOwned = (name: string) => OWNED_PREFIXES.some((p) => name.toLowerCase().startsWith(p));

function cookiePairs(header: string | undefined): Array<{ name: string; raw: string }> {
  if (!header) return [];
  return header
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((raw) => {
      const eq = raw.indexOf('=');
      return { name: (eq < 0 ? '' : raw.slice(0, eq)).trim(), raw };
    });
}

/** 두 번 이상 온 LMS 인증 쿠키 이름 */
export function duplicateAuthCookies(header: string | undefined): string[] {
  const seen = new Map<string, number>();
  for (const { name } of cookiePairs(header)) if (isAuthCookieName(name)) seen.set(name, (seen.get(name) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([k]) => k);
}

/** 이 서버(Better Auth)가 세션으로 읽는 이름의 접두 — 정확한 대소문자만(src/server/auth.ts: https `__Host-better-auth.*`, http `better-auth.*`) */
function sessionPrefix(): string {
  return publicHttps().https ? '__Host-better-auth.' : 'better-auth.';
}

/** 겹치면 이 요청을 로그아웃 상태로 볼 이름 — 이 서버가 세션으로 읽는 이름만(대소문자 변형·다른 접두는 남이 심은 것). socket.ts 도 같은 규칙 */
export function signOutDuplicates(header: string | undefined): string[] {
  const prefix = sessionPrefix();
  return duplicateAuthCookies(header).filter((n) => n.startsWith(prefix));
}

/** 쿠키 Path 속성의 길이 상한(브라우저는 1024 바이트 넘는 속성 값을 버린다) — 그보다 긴 상위 경로는 쿠키 자리가 될 수 없다 */
const MAX_COOKIE_PATH = 1024;

/** 요청 경로에 실릴 수 있는 쿠키 Path: '/', '/a', '/a/', '/a/b', '/a/b/' …(깊이 제한 없음, 길이는 MAX_COOKIE_PATH 까지 — 줄 수는 바이트 예산이 막는다) */
export function pathPrefixes(pathname: string): string[] {
  const out = ['/'];
  let p = '';
  for (const seg of pathname.split('/')) {
    if (!seg) continue;
    p += '/' + seg;
    if (p.length + 1 > MAX_COOKIE_PATH) break;
    out.push(p, p + '/');
  }
  return out;
}

/** 지울 도메인 변형: host-only(null) + Domain=<호스트와 그 상위 도메인(두 마디 이상)>. IP·한 마디 호스트는 host-only 만 */
export function domainVariants(hostnames: string[]): Array<string | null> {
  const out = new Set<string | null>([null]);
  for (const h of hostnames) {
    const host = h.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || isIP(host) || !host.includes('.')) continue;
    const labels = host.split('.');
    for (let i = 0; i <= labels.length - 2; i++) out.add(labels.slice(i).join('.'));
  }
  return [...out];
}

function publicHttps(): { https: boolean; hostname: string | null } {
  try {
    const u = new URL(process.env.AXLAB_PUBLIC_URL?.trim() || '');
    return { https: u.protocol === 'https:', hostname: u.hostname };
  } catch {
    return { https: false, hostname: null };
  }
}

/**
 * names 를 경로 상위들 × 도메인 변형으로 지우는 Set-Cookie 줄들(머리글 바이트 budget 안 — 모든 이름의 Path=/ 먼저, 그다음 깊은 경로부터).
 * keepLegit: host-only·Path=/ 자리는 남긴다(그 이름이 이 서버가 심는 진짜 자리일 때)
 */
export function expireLines(names: string[], pathname: string, hostnames: string[], keepLegit: boolean, budget = SET_COOKIE_BUDGET): string[] {
  const pub = publicHttps();
  const paths = pathPrefixes(pathname).reverse();
  const domains = domainVariants(pub.hostname ? [...hostnames, pub.hostname] : hostnames);
  const out: string[] = [];
  let bytes = 0;
  const push = (l: string) => {
    if (bytes + lineBytes(l) > budget) return false;
    bytes += lineBytes(l);
    out.push(l);
    return true;
  };
  // 이름마다 Path=/ × 도메인 변형을 먼저(모든 이름), 그다음 깊은 경로부터 — 깊은 주소에서도 예산이 얕은 자리를 굶기지 않게
  const deeper = paths.filter((p) => p !== '/');
  for (const pass of [['/'], deeper])
    for (const name of names) {
      if (!TOKEN.test(name)) continue;
      if (name.startsWith('__Host-')) {
        // __Host-(정확한 대소문자 — 브라우저가 속성을 강제하는 접두)는 host-only·Path=/ 에만 있을 수 있다 — 그 자리가 진짜 자리
        if (pass === deeper || keepLegit) continue;
        if (!push(`${name}=; Max-Age=0; Path=/; Secure`)) return out;
        continue;
      }
      const secure = pub.https || name.toLowerCase().startsWith('__secure-') ? '; Secure' : '';
      for (const path of pass)
        for (const domain of domains) {
          if (keepLegit && domain === null && path === '/') continue;
          if (!push(`${name}=; Max-Age=0; Path=${path}${domain ? `; Domain=${domain}` : ''}${secure}`)) return out;
        }
    }
  return out;
}

function hostnameOf(req: IncomingMessage): string[] {
  const host = String(req.headers.host ?? '').toLowerCase();
  if (!/^[a-z0-9.\-:[\]]+$/.test(host)) return [];
  return [host.replace(/:\d+$/, '')];
}

function setCookieHeader(req: IncomingMessage, value: string | null): void {
  if (value === null) delete req.headers.cookie;
  else req.headers.cookie = value;
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) if (raw[i].toLowerCase() === 'cookie') raw.splice(i, 2);
  if (value !== null) raw.push('Cookie', value);
}

/** 응답 머리글을 쓸 때 Set-Cookie 줄을 덧붙인다(Next 가 setHeader 로 자기 Set-Cookie 를 덮어써도 남게) */
export function appendSetCookieOnWrite(res: ServerResponse, lines: string[]): void {
  if (!lines.length) return;
  const orig = res.writeHead;
  res.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    const idx = args.findIndex((a, i) => i > 0 && a !== null && typeof a === 'object');
    let obj = idx > 0 ? args[idx] : undefined;
    if (Array.isArray(obj)) {
      // 배열 꼴: [[이름, 값], …] 은 평평하게(아래 setHeader 뒤엔 Node 가 평평한 꼴만 받는다)
      if (obj.length && Array.isArray(obj[0])) args[idx] = obj = (obj as unknown[][]).flatMap((p) => [p[0], p[1]]);
      const flat = obj as unknown[];
      // Node 는 배열에 든 이름만 지우고 다시 쓴다 — 배열에 Set-Cookie 가 있을 때만 거기에 덧붙이고, 없으면 setHeader 쪽(앱이 심은 것)에 덧붙인다
      const hasSetCookie = flat.some((v, i) => i % 2 === 0 && String(v).toLowerCase() === 'set-cookie');
      if (hasSetCookie) for (const l of lines) flat.push('Set-Cookie', l);
      else res.setHeader('set-cookie', [...[res.getHeader('set-cookie') ?? []].flat().map(String), ...lines]);
    } else if (obj && Object.keys(obj).some((k) => k.toLowerCase() === 'set-cookie')) {
      const h = obj as OutgoingHttpHeaders;
      const key = Object.keys(h).find((k) => k.toLowerCase() === 'set-cookie')!;
      h[key] = [...[h[key] ?? []].flat().map(String), ...lines];
    } else {
      const cur = res.getHeader('set-cookie');
      res.setHeader('set-cookie', [...[cur ?? []].flat().map(String), ...lines]);
    }
    return (orig as (...a: unknown[]) => ServerResponse).apply(this, args);
  } as typeof res.writeHead;
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const resetPage = (reload: string | null) => `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${
  reload ? `<meta http-equiv="refresh" content="1;url=${esc(reload)}">` : ''
}<title>쿠키 정리</title><body style="font-family:system-ui,sans-serif;margin:2rem;color:#333"><h1 style="font-size:1.1rem">브라우저 쿠키가 너무 많아 정리했어요</h1><p>${
  reload ? '잠시 뒤 다시 열려요.' : '그래도 열리지 않으면 이 사이트의 쿠키를 브라우저 설정에서 지운 뒤 다시 열어 주세요.'
}</p></body></html>\n`;

/**
 * LMS 요청 앞(server.ts, Next 앞)에서 부른다. 응답을 이미 보냈으면 true(Next 로 넘기지 않는다).
 * - Cookie > 16KB: LMS 소유가 아닌 이름을 지우는 431 화면(GET 이면 1초 뒤 한 번 다시 열기).
 * - LMS 인증 쿠키 이름이 겹치면: 응답에 지우는 Set-Cookie 를 붙이고, 세션 이름이 겹친 경우에만 인증 쿠키를 Cookie 에서 뺀다(로그아웃 상태).
 */
export function guardLmsCookies(req: IncomingMessage, res: ServerResponse): boolean {
  const header = req.headers.cookie;
  if (!header) return false;
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://lms.invalid');
  } catch {
    url = new URL('http://lms.invalid/');
  }
  const hosts = hostnameOf(req);
  if (header.length > COOKIE_HEADER_LIMIT) {
    // 큰 쿠키부터(예산 안에서 Cookie 를 가장 많이 줄이게)
    const size = new Map<string, number>();
    for (const p of cookiePairs(header)) if (p.name && !isOwned(p.name)) size.set(p.name, (size.get(p.name) ?? 0) + p.raw.length);
    const junk = [...size].sort((a, b) => b[1] - a[1]).map(([n]) => n);
    const lines = expireLines(junk, url.pathname, hosts, false);
    let reload: string | null = null;
    if ((req.method === 'GET' || req.method === 'HEAD') && !url.searchParams.has(RESET_MARK)) {
      url.searchParams.set(RESET_MARK, '1');
      // 새로고침 주소는 슬래시 하나로 시작해야 한다 — '//host' 모양이면 meta refresh 가 다른 사이트로 간다(열린 리디렉션 방지)
      reload = '/' + (url.pathname + url.search).replace(/^\/+/, '');
    }
    res.writeHead(431, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': lines });
    res.end(resetPage(reload));
    return true;
  }
  const dup = duplicateAuthCookies(header);
  if (!dup.length) return false;
  const signOut = signOutDuplicates(header);
  if (signOut.length) {
    const kept = cookiePairs(header)
      .filter((p) => !isAuthCookieName(p.name))
      .map((p) => p.raw);
    setCookieHeader(req, kept.length ? kept.join('; ') : null);
  }
  // 세션 이름(정확한 대소문자)은 진짜 자리(host-only·Path=/)를 남긴다. 그 밖(대소문자 변형·https 의 접두 없는 이름 등)은 LMS 가 심지 않는다 → 모든 자리를 지운다
  const keep = signOut;
  const foreign = dup.filter((n) => !keep.includes(n));
  const lines = expireLines(keep, url.pathname, hosts, true);
  const used = lines.reduce((n, l) => n + lineBytes(l), 0);
  appendSetCookieOnWrite(res, [...lines, ...expireLines(foreign, url.pathname, hosts, false, SET_COOKIE_BUDGET - used)]);
  return false;
}
