import type { IncomingMessage } from 'node:http';

// 커스텀 서버(server.ts)가 요청마다 붙이는 접속 주소 헤더 — 소켓의 실제 상대 주소다.
// 클라이언트가 같은 이름으로 보낸 값은 지우고 덮어쓴다(clientIp 가 믿을 수 있게).
// server.ts 없이(next start·next dev 단독) 띄우면 아무도 지우지 않으므로, server.ts 가 표시(markPeerHeaderSet)를 남겼을 때만 믿는다.
export const PEER_HEADER = 'x-axlab-peer';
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

export function setPeerHeader(req: IncomingMessage): void {
  delete req.headers[PEER_HEADER];
  // rawHeaders 에 남은 클라이언트 값도 지운다(rawHeaders 로 헤더를 만드는 코드가 있어도 덮어쓴 값만 보이게)
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    const k = raw[i].toLowerCase();
    if (k === PEER_HEADER) raw.splice(i, 2);
  }
  const peer = normalizePeer(req.socket?.remoteAddress);
  if (peer) {
    req.headers[PEER_HEADER] = peer;
    raw.push(PEER_HEADER, peer);
  }
}

// 요청 IP. 전달 헤더는 누구나 붙일 수 있으므로 AXLAB_TRUST_PROXY=true(앞에 Cloudflare/Traefik 같은 프록시가 있을 때)일 때만 읽는다.
// 어느 헤더를 믿을지는 AXLAB_TRUST_PROXY_HEADER 로 정한다(2026-11-08 보안 점검 — 정하지 않으면 cf-connecting-ip 를 먼저 읽어서,
// Cloudflare 가 아닌 nginx·Traefik·Caddy 뒤에서는 누구나 이 헤더를 위조해 IP 별 로그인·입장 시도 제한을 피할 수 있었다):
//   cf-connecting-ip : Cloudflare 가 붙인 값만(없으면 'local')        — Cloudflare 가 맨 앞이라 클라이언트 값이 덮이는 구성
//   x-forwarded-for  : 맨 오른쪽 값(마지막 프록시가 붙인 값)만         — 그 밖의 프록시 1단
//   (비움)           : 예전처럼 cf-connecting-ip → x-forwarded-for     — 시작 때 경고(deployWarnings)
// 프록시가 없으면 커스텀 서버(server.ts)가 붙인 소켓 주소(x-axlab-peer — 클라이언트 값은 서버가 지운다).
// server.ts 로 띄우지 않았으면(표시 없음) 그 헤더도 클라이언트 값일 수 있어 쓰지 않는다 → 'local'.
export const TRUST_PROXY_HEADERS = ['cf-connecting-ip', 'x-forwarded-for'] as const;
const lastForwarded = (h: Headers): string => {
  const xff = h.get('x-forwarded-for')?.split(',').map((x) => x.trim()).filter(Boolean);
  return xff?.length ? xff[xff.length - 1] : 'local';
};
export function clientIp(h: Headers): string {
  if (process.env.AXLAB_TRUST_PROXY?.trim().toLowerCase() !== 'true') {
    return (peerHeaderTrusted() && h.get(PEER_HEADER)?.trim()) || 'local';
  }
  const which = process.env.AXLAB_TRUST_PROXY_HEADER?.trim().toLowerCase();
  if (which === 'cf-connecting-ip') return h.get('cf-connecting-ip')?.trim() || 'local';
  if (which === 'x-forwarded-for') return lastForwarded(h);
  return h.get('cf-connecting-ip')?.trim() || lastForwarded(h);
}
