import type { IncomingMessage } from 'node:http';

// 커스텀 서버(server.ts)가 요청마다 붙이는 접속 주소 헤더 — 소켓의 실제 상대 주소다.
// 클라이언트가 같은 이름으로 보낸 값은 지우고 덮어쓴다(clientIp 가 믿을 수 있게).
// server.ts 없이(next start·next dev 단독) 띄우면 아무도 지우지 않으므로, server.ts 가 표시(markPeerHeaderSet)를 남겼을 때만 믿는다.
export const PEER_HEADER = 'x-axlab-peer';
// 같은 방식으로 server.ts 가 붙이는 표시: 소켓이 127.x·::1, 원래 요청에 전달 헤더 없음, Host·Origin 이 글자 그대로 localhost·127.x·[::1] 이면 '1'(isLoopbackRequest).
// Next 는 요청을 넘기며 x-forwarded-* 를 스스로 붙이므로 전달 헤더 검사는 Next 앞(server.ts)에서만 할 수 있다.
export const LOCAL_HEADER = 'x-axlab-local';

const g = globalThis as unknown as { __axlabPeerHeader?: boolean };

// server.ts 가 시작할 때 한 번(이 프로세스의 모든 요청에 setPeerHeader 를 건다는 표시)
export function markPeerHeaderSet(on = true): void {
  g.__axlabPeerHeader = on;
}

export function peerHeaderTrusted(): boolean {
  return g.__axlabPeerHeader === true;
}

// '::ffff:10.0.0.7' → '10.0.0.7'. 없으면 ''.
export function normalizePeer(addr: string | undefined | null): string {
  const a = (addr ?? '').trim();
  return a.toLowerCase().startsWith('::ffff:') && a.includes('.') ? a.slice(7) : a;
}

// 같은 PC 의 Caddy·nginx 같은 리버스 프록시가 바깥 요청을 127.0.0.1 로 넘기는 경우를 가려낸다
const FORWARD_HEADERS = new Set(['forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'x-client-ip', 'x-original-forwarded-for']);
const isForwardHeader = (k: string) => FORWARD_HEADERS.has(k) || k.startsWith('x-forwarded-');
const isLoopbackAddr = (p: string) => p === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p);
// Host·Origin 이 글자 그대로 이 PC 일 때만 — DNS 리바인딩(남의 도메인을 127.0.0.1 로 돌려 브라우저로 보내는 요청)을 막는다
const LOOPBACK_HOST_RE = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d{1,5})?$/;
export const isLoopbackHost = (host: string | null | undefined) => LOOPBACK_HOST_RE.test((host ?? '').trim().toLowerCase());
// allowMissing(기본 true): 같은 출처 GET(내비게이션)은 Origin 이 없다. 상태를 바꾸는 요청의 판단에는 false 로 — Origin 이 꼭 있어야 한다.
export function isLoopbackOrigin(origin: string | null | undefined, opts: { allowMissing?: boolean } = {}): boolean {
  if (origin === undefined || origin === null) return opts.allowMissing ?? true;
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && isLoopbackHost(u.host);
  } catch {
    return false;
  }
}

export function setPeerHeader(req: IncomingMessage): void {
  const forwarded = Object.keys(req.headers).some(isForwardHeader);
  delete req.headers[PEER_HEADER];
  delete req.headers[LOCAL_HEADER];
  // rawHeaders 에 남은 클라이언트 값도 지운다(rawHeaders 로 헤더를 만드는 코드가 있어도 덮어쓴 값만 보이게)
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    const k = raw[i].toLowerCase();
    if (k === PEER_HEADER || k === LOCAL_HEADER) raw.splice(i, 2);
  }
  const peer = normalizePeer(req.socket?.remoteAddress);
  if (peer) {
    req.headers[PEER_HEADER] = peer;
    raw.push(PEER_HEADER, peer);
  }
  const origin = req.headers.origin;
  if (peer && isLoopbackAddr(peer) && !forwarded && isLoopbackHost(req.headers.host) && isLoopbackOrigin(Array.isArray(origin) ? origin[0] : origin)) {
    req.headers[LOCAL_HEADER] = '1';
    raw.push(LOCAL_HEADER, '1');
  }
}

// 요청 IP. 전달 헤더는 누구나 붙일 수 있으므로 AXLAB_TRUST_PROXY=true(앞에 Cloudflare/Traefik 같은 프록시가 있을 때)일 때만 읽는다:
// cf-connecting-ip → x-forwarded-for 의 맨 오른쪽 값(마지막 프록시가 붙인 값). 아니면 'local'.
// 프록시가 없으면 커스텀 서버(server.ts)가 붙인 소켓 주소(x-axlab-peer — 클라이언트 값은 서버가 지운다).
// server.ts 로 띄우지 않았으면(표시 없음) 그 헤더도 클라이언트 값일 수 있어 쓰지 않는다 → 'local'.
export function clientIp(h: Headers): string {
  if (process.env.AXLAB_TRUST_PROXY?.trim().toLowerCase() !== 'true') {
    return (peerHeaderTrusted() && h.get(PEER_HEADER)?.trim()) || 'local';
  }
  const cf = h.get('cf-connecting-ip')?.trim();
  if (cf) return cf;
  const xff = h.get('x-forwarded-for')?.split(',').map((x) => x.trim()).filter(Boolean);
  return xff?.length ? xff[xff.length - 1] : 'local';
}

// 이 PC(서버를 띄운 컴퓨터)의 브라우저에서 온 요청인지 — 첫 설정 코드를 생략할 때만 쓴다(src/server/setup.ts).
// 프록시 신뢰가 꺼져 있고, server.ts 가 표시를 붙였을 때(peerHeaderTrusted — 아니면 클라이언트 값일 수 있다)
// 그 표시(LOCAL_HEADER: 소켓 127.x·::1 + 원래 요청에 전달 헤더 없음)가 있으면 true.
// 공개 주소(AXLAB_PUBLIC_URL 이 이 PC 가 아닌 주소)로 운영하면 늘 false — 같은 PC 의 프록시가 전달 헤더 없이 넘겨도 코드가 필요하다.
// requireOrigin: 상태를 바꾸는 요청(POST /api/setup)은 Origin 이 loopback 출처로 꼭 있어야 true — 브라우저는 POST 에 Origin 을 붙이므로
// Origin 없는 POST 는 브라우저 밖(같은 PC 의 다른 프로그램·프록시)에서 온 것으로 보고 코드를 요구한다. 화면(GET /setup)은 Origin 없이도 판단.
export function isLoopbackRequest(h: Headers, opts: { requireOrigin?: boolean } = {}): boolean {
  if (process.env.AXLAB_TRUST_PROXY?.trim().toLowerCase() === 'true') return false;
  const pub = process.env.AXLAB_PUBLIC_URL?.trim();
  if (pub) {
    try {
      if (!isLoopbackHost(new URL(pub).host)) return false;
    } catch {
      return false;
    }
  }
  return peerHeaderTrusted() && h.get(LOCAL_HEADER) === '1' && isLoopbackHost(h.get('host')) && isLoopbackOrigin(h.get('origin'), { allowMissing: !opts.requireOrigin });
}
