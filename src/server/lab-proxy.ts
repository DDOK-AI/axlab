import { STATUS_CODES, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { canOpenLab, currentSeat, isValidLabId, type LabAccess } from './seat-access';
import { publicUrl, splitHost, type LabMode } from './lab-mode';
import { LabObservers } from './lab-observers';
import { LanPorts, type LanPortLedger } from './lan-ports';
import { issueLabSession, labCookieName, LAB_SESSION_TTL_MS, readLabSession, redeemLabTicket, UsedTickets } from './lab-ticket';
import { labBasePath, rejectSocket } from './tunnel/headers';
import type { TunnelHub } from './tunnel/hub';
import type { FrameHeaders } from './tunnel/protocol';
import { log } from './log';

// 실습 출처 프록시 — 교육생 IDE(터널 너머)를 LMS 와 다른 출처, 그것도 자리(lab)마다 다른 출처에서 서빙한다.
// 왜 자리마다: 실습 화면은 교육생 노트북 출력(임의 스크립트)을 그대로 실행한다. 출처를 공유하면 강사가 A·B 를 함께 열었을 때
// A 의 스크립트가 강사의 실습 쿠키로 B 를 읽는다. 출처가 다르면 브라우저가 서로의 응답을 읽지 못하게 막는다.
// - 공개(AXLAB_LAB_DOMAIN): `https://<labId>.<도메인>` — 와일드카드 DNS·인증서, 요청은 본 포트로 와서 Host 로 가른다.
// - LAN: 자리가 붙어 있고 누가 앉아 있는 동안만 포트 하나(AXLAB_LAB_PORT_RANGE, 기본 PORT+100~PORT+999) — ./lan-ports.ts.
//   착석이 끝나면 바로, 앉은 채 연결이 떨어지면 잠시(60초) 뒤 닫는다. 페어링 안 된 익명 자리는 포트를 받지 못한다.
//   놓은 포트는 실습 쿠키 수명(12시간) 동안 다른 자리에 주지 않는다(출처별 브라우저 상태가 남으므로).
// 실습 경로는 어느 출처에서나 /lab/<labId>/ (터널 허브의 basePath — 쿠키 Path 로 자리끼리도 나뉜다).
//
// 요청마다(HTTP·WS 업그레이드 모두):
//   1) Host·경로가 그 자리 것인지(아니면 404)  2) 다른 출처가 보낸 요청이 아닌지(Origin·Sec-Fetch-Site, 아니면 403)
//   3) 실습 쿠키(서명·labId·만료)  4) canOpenLab 을 매번 다시(착석이 바뀌면 바로 403)  5) 자리가 붙어 있는지(아니면 503)
// 입장: ?t=<티켓>(60초·한 번) → 쿠키를 심고 t 를 뺀 같은 경로로 302.
// 응답: X-Frame-Options 제거, CSP 는 IDE 것에서 frame-ancestors 만 빼고 우리 것(LMS 출처 + 'self' — VS Code 웹뷰는 자기 출처의 틀)을 붙인다, nosniff, Referrer-Policy no-referrer.
// 강사·보조강사가 보면 교육생에게 lab:observed / 다 보면 lab:observed-end — ./lab-observers.ts, 20초마다 확인(sweepObservers).
// 열린 브라우저 WS: 착석이 바뀌면 devices 가 허브로 닫고(1008), 그 밖의 권한 변화는 20초마다 canOpenLab 을 다시 봐서 닫는다.

export { labModeFromEnv, type LabMode } from './lab-mode';
export { OBSERVE_INTERVAL_MS } from './lab-observers';

export { LAN_PORT_HOLD_MS, LAN_RELEASE_DELAY_MS } from './lan-ports';
export const WS_RECHECK_MS = 20_000;

function page(status: number, title: string, detail: string): string {
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${status} ${STATUS_CODES[status] ?? ''}</title>
<body style="font-family:system-ui,sans-serif;margin:2rem;color:#333"><h1 style="font-size:1.1rem">${title}</h1><p>${detail}</p></body></html>\n`;
}

const DENIED = page(403, '실습 화면을 열 수 없어요', 'LMS 의 실습 칸에서 다시 열어 주세요. 이 자리에 앉은 사람과 그 과정의 강사만 열 수 있어요.');
/** 403 화면 + LMS 실습 칸에 알림(postMessage — 대상은 frame-ancestors 의 LMS 출처만, 내용은 종류뿐). 실습 칸이 새 티켓을 한 번 받는다(IdePane) */
function deniedPage(frameAncestors: string): string {
  const targets = frameAncestors.split(' ').filter((o) => /^https?:\/\/[a-z0-9.\-:[\]]+$/i.test(o));
  if (!targets.length) return DENIED;
  const json = JSON.stringify(targets).replace(/</g, '\\u003c');
  return DENIED.replace('</body>', `<script>for(const o of ${json})try{parent.postMessage({type:'axlab:lab-denied'},o)}catch(e){}</script></body>`);
}
const NOT_FOUND = page(404, '없는 실습이에요', '주소를 확인해 주세요.');
const OFFLINE =
  page(503, '이 자리의 PC 가 아직 연결되지 않았어요', '교육생 PC 에서 axlab client 가 켜져 있는지 확인해 주세요. 연결되면 이 화면이 저절로 다시 열려요(5초마다 확인).').replace(
    '<meta charset="utf-8">',
    '<meta charset="utf-8"><meta http-equiv="refresh" content="5">',
  );

export interface LabProxyOptions {
  hub: Pick<TunnelHub, 'request' | 'openWs' | 'isOnline' | 'onPresence' | 'onSeat' | 'refreshConfig' | 'closeBrowserStreams' | 'browserViewers'>;
  mode: LabMode;
  /** LMS(본 서버) 포트 — LAN 에서 frame-ancestors 의 LMS 출처 */
  mainPort: number;
  /** LAN 실습 포트를 바인드할 주소(본 서버와 같은 HOST) */
  bindHost?: string;
  /** LAN: client 에 알려 줄 실습 출처의 호스트(cfg labOrigin). 브라우저는 LMS 를 연 호스트 그대로 쓴다 */
  advertiseHost?: string;
  /** LAN: 자리가 떨어진 뒤 포트를 닫기까지(잠깐 끊겼다 다시 붙으면 같은 포트·화면 유지) */
  releaseDelayMs?: number;
  now?: () => number;
  /** 권한 확인(기본 devices.canOpenLab) — 테스트에서 호출 수를 센다 */
  canOpen?: (userId: string, labId: string) => LabAccess | null;
  /** 지금 누가 앉아 있는가(기본 devices.currentSeat) — LAN 포트는 앉은 자리만 */
  isSeated?: (labId: string) => boolean;
  /** 열린 브라우저 WS 의 권한을 다시 보는 주기(기본 20초, 0 이면 타이머 없음 — recheckOpenStreams 를 직접) */
  recheckIntervalMs?: number;
  /** LAN 포트 장부(기본 DB lab_ports) */
  portLedger?: LanPortLedger;
}

export class LabProxy {
  readonly mode: LabMode;
  private readonly used = new UsedTickets();
  private readonly observers: LabObservers;
  private readonly lan?: LanPorts;
  private readonly now: () => number;
  private readonly canOpen: (userId: string, labId: string) => LabAccess | null;
  private readonly isSeated: (labId: string) => boolean;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly originListeners = new Set<(labId: string) => void>();
  private readonly recheckTimer?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly opts: LabProxyOptions) {
    this.mode = opts.mode;
    this.now = opts.now ?? Date.now;
    this.observers = new LabObservers(this.now);
    this.canOpen = opts.canOpen ?? canOpenLab;
    this.isSeated = opts.isSeated ?? ((labId) => currentSeat(labId) !== null);
    if (opts.mode.kind === 'lan') {
      const lan = new LanPorts(
        opts.mode,
        {
          handleRequest: (labId, req, res) => this.handleRequest(labId, req, res),
          handleUpgrade: (labId, req, socket, head) => this.handleUpgrade(labId, req, socket, head),
          isOnline: (labId) => opts.hub.isOnline(labId),
          isSeated: (labId) => this.isSeated(labId),
          refreshConfig: (labId) => void opts.hub.refreshConfig(labId),
          originChanged: (labId) => this.emitOrigin(labId),
        },
        { bindHost: opts.bindHost, releaseDelayMs: opts.releaseDelayMs, now: this.now, ledger: opts.portLedger },
      );
      this.lan = lan;
      this.unsubscribe.push(
        opts.hub.onPresence((id, online) => isValidLabId(id) && lan.onPresence(id, online)),
        opts.hub.onSeat((id, seat) => isValidLabId(id) && lan.onSeat(id, seat !== null)),
      );
    }
    const every = opts.recheckIntervalMs ?? WS_RECHECK_MS;
    if (every > 0) {
      this.recheckTimer = setInterval(() => {
        this.recheckOpenStreams();
        this.sweepObservers();
      }, every);
      this.recheckTimer.unref?.();
    }
  }

  /** 열린 브라우저 WS 마다 canOpenLab 을 다시 보고, 잃었으면 그 사람의 WS 를 닫는다(과정 역할 변화 등 훅을 거치지 않는 변화). 닫은 수. */
  recheckOpenStreams(): number {
    let n = 0;
    for (const [labId, userId] of this.opts.hub.browserViewers()) {
      let ok: LabAccess | null = null;
      try {
        ok = this.canOpen(userId, labId);
      } catch (e) {
        log.error('[lab] recheck', { err: e });
      }
      if (!ok) n += this.opts.hub.closeBrowserStreams(labId, userId);
    }
    return n;
  }

  // ── 출처 ────────────────────────────────────────────────────────────

  /** 이 실습의 출처. LAN 은 포트가 잡혀 있을 때만(자리가 붙어 있을 때). requestHost: LMS 를 연 Host — 브라우저가 쓸 호스트. */
  labOrigin(labId: string, requestHost?: string | null): string | null {
    if (!isValidLabId(labId)) return null;
    const m = this.mode;
    if (m.kind === 'public') return `${m.scheme}//${labId}.${m.domain}${m.portSuffix}`;
    const port = this.lan?.portOf(labId);
    if (!port) return null;
    const host = splitHost(requestHost ?? undefined)?.hostname ?? this.opts.advertiseHost ?? '127.0.0.1';
    return `http://${host}:${port}`;
  }

  /** 실습 출처가 바뀌었다(LAN: 포트가 열려 받을 수 있게 됨·닫힘·옮김) — 자리 대시보드·실습 칸이 새 출처로 다시 열게(seats feed) */
  onOriginChange(cb: (labId: string) => void): () => void {
    this.originListeners.add(cb);
    return () => this.originListeners.delete(cb);
  }

  private emitOrigin(labId: string): void {
    if (this.closed) return;
    for (const cb of this.originListeners) {
      try {
        cb(labId);
      } catch (e) {
        log.error('[lab] origin listener', { err: e });
      }
    }
  }

  /** LAN: 자리의 실습 포트(없으면 null) */
  portOf(labId: string): number | null {
    return this.lan?.portOf(labId) ?? null;
  }

  /** LAN: 포트 바인드가 끝날 때까지(테스트·진단). 바인드하지 못했으면 null. */
  async ready(labId: string): Promise<number | null> {
    return this.lan ? this.lan.ready(labId) : null;
  }

  // 공개: Host 가 `<labId>.<도메인>[:포트]` 면 labId. 도메인 아래가 아니면 undefined(본 서버가 처리), 아래인데 틀리면 null(404).
  private labIdForHost(host: string | undefined): string | null | undefined {
    if (this.mode.kind !== 'public') return undefined;
    const domain = this.mode.domain;
    const hostname = (host ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
    if (hostname !== domain && !hostname.endsWith('.' + domain)) return undefined;
    const label = hostname.slice(0, -(domain.length + 1));
    return !splitHost(host) || !label || label.length > 63 || !isValidLabId(label) ? null : label;
  }

  // 이 요청이 온 출처(브라우저가 보는 실습 출처)
  private ownOrigin(req: IncomingMessage): string {
    const scheme = this.mode.kind === 'public' ? this.mode.scheme : 'http:';
    return `${scheme}//${String(req.headers.host ?? '').toLowerCase()}`;
  }

  // frame-ancestors: LMS 출처(AXLAB_PUBLIC_URL, LAN 은 실습을 연 호스트의 LMS 포트도) + 'self'. VS Code 는 노트북 출력·미리보기(웹뷰)를
  // 같은 출처의 틀로 연다 — 조상 전부를 검사하므로 LMS 밖의 화면이 끼면 여전히 막힌다. 실습 출처는 자리마다 달라 다른 자리는 'self' 가 아니다.
  private frameAncestors(req: IncomingMessage): string {
    const list = new Set<string>();
    const pub = publicUrl(process.env);
    if (pub) list.add(pub.origin);
    if (this.mode.kind === 'lan') {
      const h = splitHost(req.headers.host);
      if (h) list.add(`http://${h.hostname}:${this.opts.mainPort}`);
    }
    return list.size ? ["'self'", ...list].join(' ') : "'none'";
  }

  // 다른 출처(다른 자리의 실습 화면 포함)가 보낸 요청은 거부. 화면 이동(navigate)은 받는다 — LMS 의 iframe 이 여는 길.
  private sameOriginRequest(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin !== undefined && String(origin).toLowerCase() !== this.ownOrigin(req)) return false;
    const site = req.headers['sec-fetch-site'];
    if ((site === 'cross-site' || site === 'same-site') && req.headers['sec-fetch-mode'] !== 'navigate') return false;
    return true;
  }

  // ── 요청 처리 ───────────────────────────────────────────────────────

  /** 공개: 실습 Host 요청이면 처리하고 true(본 서버는 손대지 않는다). LAN 은 늘 false. */
  dispatchRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const labId = this.labIdForHost(req.headers.host);
    if (labId === undefined) return false;
    if (labId === null) {
      this.secure(res, req);
      this.send(res, 404, NOT_FOUND);
    } else this.handleRequest(labId, req, res);
    return true;
  }

  dispatchUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const labId = this.labIdForHost(req.headers.host);
    if (labId === undefined) return false;
    if (labId === null) rejectSocket(socket, 404);
    else this.handleUpgrade(labId, req, socket, head);
    return true;
  }

  // 실습 출처 응답에 늘 붙이는 머리글(오류 화면·리다이렉트 포함)
  private secure(res: ServerResponse, req: IncomingMessage): string {
    const fa = this.frameAncestors(req);
    res.setHeader('content-security-policy', `frame-ancestors ${fa}`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    return fa;
  }

  private send(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...extra });
    res.end(body);
  }

  // 경로가 이 자리 것인지 + 다른 출처 요청이 아닌지 → 실패면 상태 코드.
  // 경로는 받은 그대로(정규화 전) 본다 — `/lab/<다른 자리>/../<이 자리>/` 같은 경로도 이 자리 접두가 아니면 404.
  private slashlessTarget(labId: string, raw: string): string | null {
    if (!isValidLabId(labId)) return null;
    const q = raw.indexOf('?');
    const bare = q < 0 ? raw : raw.slice(0, q);
    const query = q < 0 ? '' : raw.slice(q);
    // Location 에 그대로 실을 수 있는 글자만(보이는 ASCII — 그 밖이면 404)
    return bare === labBasePath(labId).slice(0, -1) && /^[\x21-\x7e]*$/.test(query) ? labBasePath(labId) + query : null;
  }

  private precheck(labId: string, req: IncomingMessage): { status: number } | { url: URL } {
    const raw = req.url ?? '/';
    if (!isValidLabId(labId) || !raw.startsWith(labBasePath(labId))) return { status: 404 };
    let url: URL;
    try {
      url = new URL(raw, 'http://lab.invalid');
    } catch {
      return { status: 400 };
    }
    if (!this.sameOriginRequest(req)) return { status: 403 };
    return { url };
  }

  // 쿠키 → 사람, 그리고 지금 그 사람이 이 자리를 열 수 있는지(매 요청 — 착석이 바뀌면 바로 막힌다)
  private authorize(labId: string, req: IncomingMessage): { userId: string; role: LabAccess } | null {
    const s = readLabSession(req.headers.cookie, labId, this.now());
    if (!s) return null;
    const role = this.canOpen(s.userId, labId);
    return role ? { userId: s.userId, role } : null;
  }

  handleRequest(labId: string, req: IncomingMessage, res: ServerResponse): void {
    const fa = this.secure(res, req);
    // `/lab/<id>`(끝 / 없음) → `/lab/<id>/`: 실습 쿠키 Path 밖이라 client 까지 가지 못한다 — 여기서 보낸다(질의 그대로, 티켓 포함)
    const slashless = this.slashlessTarget(labId, req.url ?? '/');
    if (slashless) return this.send(res, 302, '', { location: slashless });
    const pre = this.precheck(labId, req);
    if ('status' in pre) return this.send(res, pre.status, pre.status === 404 ? NOT_FOUND : DENIED);
    const { url } = pre;

    // 입장: 티켓 → 쿠키, t 를 뺀 같은 경로로
    if (url.searchParams.has('t')) {
      // 돌아갈 곳은 정규화한 경로 — `/lab/<id>/..//evil.example` 같은 점 세그먼트로 이 자리 밖(다른 호스트)으로 보내지 않게(티켓을 쓰기 전에)
      if (!url.pathname.startsWith(labBasePath(labId))) return this.send(res, 404, NOT_FOUND);
      const t = redeemLabTicket(url.searchParams.get('t'), labId, this.used, this.now());
      if (!t || (req.method !== 'GET' && req.method !== 'HEAD') || !this.canOpen(t.userId, labId)) return this.send(res, 403, deniedPage(fa));
      url.searchParams.delete('t');
      const secure = this.mode.kind === 'public' && this.mode.scheme === 'https:' ? '; Secure' : '';
      const cookie = `${labCookieName(labId)}=${issueLabSession(labId, t.userId, this.now())}; Path=${labBasePath(labId)}; Max-Age=${LAB_SESSION_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`;
      return this.send(res, 302, '', { location: url.pathname + url.search, 'set-cookie': cookie });
    }

    const who = this.authorize(labId, req);
    if (!who) return this.send(res, 403, deniedPage(fa));
    if (!this.opts.hub.isOnline(labId)) return this.send(res, 503, OFFLINE, { 'retry-after': '5' });
    if (who.role === 'staff') this.observe(labId, who.userId);
    this.rewriteOrigin(labId, req);
    this.opts.hub.request(labId, req, res, labBasePath(labId), (h) => labResponseHeaders(h, fa));
  }

  handleUpgrade(labId: string, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {});
    const pre = this.precheck(labId, req);
    if ('status' in pre) return rejectSocket(socket, pre.status);
    const who = this.authorize(labId, req);
    if (!who) return rejectSocket(socket, 403);
    if (!this.opts.hub.isOnline(labId)) return rejectSocket(socket, 503);
    if (who.role === 'staff') this.observe(labId, who.userId);
    this.rewriteOrigin(labId, req);
    this.opts.hub.openWs(labId, req, socket, head, who.userId);
  }

  // 확인을 마친 Origin(= 이 실습 출처)을 client 에 알려 준 표준 출처(cfg labOrigin)로 — IDE 의 allow_origin 과 맞게.
  // (LAN 은 같은 자리도 브라우저마다 다른 IP 로 열 수 있다)
  private rewriteOrigin(labId: string, req: IncomingMessage): void {
    if (req.headers.origin === undefined) return;
    const canonical = this.labOrigin(labId);
    if (canonical) req.headers.origin = canonical;
  }

  private observe(labId: string, viewerUserId: string): void {
    this.observers.observe(labId, viewerUserId);
  }

  /** 다 본 강사를 교육생에게 알린다(lab:observed-end) — WS 재확인 타이머(20초)가 함께 부른다. 알린 수. */
  sweepObservers(): number {
    return this.observers.sweep(this.opts.hub.browserViewers());
  }

  close(): void {
    this.closed = true;
    for (const u of this.unsubscribe) u();
    clearInterval(this.recheckTimer);
    this.lan?.close();
  }
}

/** IDE 응답 머리글 → 실습 출처 응답 머리글: X-Frame-Options 제거, IDE CSP 의 frame-ancestors 를 빼고 우리 것을 붙인다. */
export function labResponseHeaders(h: FrameHeaders, frameAncestors: string): FrameHeaders {
  const out: FrameHeaders = {};
  const csp: string[] = [];
  for (const [k, v] of Object.entries(h)) {
    if (k === 'x-frame-options' || k === 'x-content-type-options' || k === 'referrer-policy') continue;
    if (k === 'content-security-policy') {
      for (const line of [v].flat()) {
        const kept = line
          .split(';')
          .map((d) => d.trim())
          .filter((d) => d && !/^frame-ancestors(\s|$)/i.test(d));
        if (kept.length) csp.push(kept.join('; '));
      }
      continue;
    }
    out[k] = v;
  }
  csp.push(`frame-ancestors ${frameAncestors}`);
  out['content-security-policy'] = csp;
  out['x-content-type-options'] = 'nosniff';
  out['referrer-policy'] = 'no-referrer';
  return out;
}

/** 공개 모드: 본 서버의 request·upgrade 리스너 앞에 실습 Host 가르기를 둔다(socket.io·Next·/tunnel 보다 먼저). 리스너를 다 붙인 뒤 부른다. */
export function routeLabHostsFirst(server: Server, labs: LabProxy): void {
  if (labs.mode.kind !== 'public') return;
  const reqListeners = server.listeners('request') as RequestListener[];
  server.removeAllListeners('request');
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    if (labs.dispatchRequest(req, res)) return;
    for (const l of reqListeners) l.call(server, req, res);
  });
  const upListeners = server.listeners('upgrade') as Array<(req: IncomingMessage, socket: Duplex, head: Buffer) => void>;
  server.removeAllListeners('upgrade');
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (labs.dispatchUpgrade(req, socket, head)) return;
    for (const l of upListeners) l.call(server, req, socket, head);
  });
}

// 티켓 라우트(Next 번들)와 server.ts 가 같은 프록시를 보도록 globalThis 에(허브와 같은 방식)
const g = globalThis as unknown as { __axlabLabProxy?: LabProxy };
export function setLabProxy(p: LabProxy | undefined): void {
  g.__axlabLabProxy = p;
}
export function getLabProxy(): LabProxy | undefined {
  return g.__axlabLabProxy;
}
