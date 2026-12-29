// 실습 터널 허브 — 연결된 client(자리) 레지스트리와 공개 API. 연결별 스트림 처리는 ./connection.ts, 헤더 거르기는 ./headers.ts,
// 프레임 규약은 ./protocol.ts.
// 보안: 인증된 device 연결만 받는다(authenticate 주입 — 기본은 모두 거부). 토큰은 Authorization: Bearer 로만,
// Origin 이 붙은(브라우저) 연결은 403. 같은 자리의 새 연결은 이전 연결을 끊는다(4000 후 즉시 소켓 종료).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { CHOSEN_PROTOCOL, Connection, type ConnHost, type DeviceAuth, type Limits, type UpgradeReq } from './connection';
import { labBasePath, plainError, rejectSocket } from './headers';
import {
  CLOSE,
  MAX_CONN_INFLIGHT,
  MAX_CONTROL_BYTES,
  MAX_FRAME_BYTES,
  MAX_STREAMS,
  MAX_WS_MESSAGE_BYTES,
  MAX_WS_STREAMS,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  REQUEST_IDLE_MS,
  STATS_MIN_INTERVAL_MS,
  STREAM_WINDOW,
  encodeControl,
  type CourseFrame,
  type FrameHeaders,
  type Seat,
} from './protocol';
import { log } from '../log';

export { stripHopByHop, LAB_COOKIE_PREFIX, labBasePath } from './headers';
export type { DeviceAuth } from './connection';
export type TunnelConfig = { labOrigin: string | null; ide: string | null };
export type StatsListener = (deviceId: string, stats: Record<string, unknown>) => void;
/** 자리 연결이 붙었다(online=true)·떨어졌다(false). 교체(같은 자리 새 연결)는 떨어짐 → 붙음 순서로 같은 틱에 온다. */
export type PresenceListener = (deviceId: string, online: boolean) => void;
/** 자리의 착석이 바뀌었다(sendSeat — 연결이 없어도 알린다). seat=null 이면 착석 끝. */
export type SeatListener = (deviceId: string, seat: Seat | null) => void;
/** 브라우저로 보낼 응답 머리글을 마지막으로 고친다(실습 프록시의 보안 머리글) */
export type HeaderDecorator = (headers: FrameHeaders) => FrameHeaders;

export interface HubOptions extends Partial<Limits> {
  /** device 토큰 → device. 기본: 모두 거부(Task 3 이 devices.verifyToken 을 연결) */
  authenticate?: (token: string) => Promise<DeviceAuth | null>;
  /** 연결 직후 client 에 보낼 설정(cfg 프레임) */
  config?: (device: DeviceAuth) => TunnelConfig;
  /** 연결 직후(cfg 다음) client 에 보낼 지금 착석 — 재연결해도 client 가 누가 앉았는지 안다. 없으면 seat 프레임을 보내지 않는다 */
  seat?: (device: DeviceAuth) => Seat | null;
  /** 앉은 자리에 보낼 course 프레임(앉은 사람 몫 — env 에 그 사람의 키가 든다). 착석 직후(seat 다음)와 refreshCourse 때 부른다.
   *  null 이면 보내지 않는다. 없으면 course 프레임을 보내지 않는다. */
  course?: (seat: Seat) => CourseFrame | null;
}

// device 토큰은 Authorization: Bearer 로만 받는다 — URL(?token=)은 프록시 접속 로그·기록에 남으므로 받지 않는다
function tokenFrom(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim() || null;
  return null;
}

export class TunnelHub implements ConnHost {
  private readonly conns = new Map<string, Connection>();
  private readonly statsListeners = new Set<StatsListener>();
  private readonly presenceListeners = new Set<PresenceListener>();
  private readonly seatListeners = new Set<SeatListener>();
  // 자리마다 마지막으로 받은 stats 시각(다시 붙어도 이어서 센다)
  private readonly lastStatsAt = new Map<string, number>();
  readonly limits: Limits;
  /** client 가 모르는·닫힌 스트림 id 로 보낸 프레임 수 / 형식 위반으로 끊은 연결 수 */
  readonly counters = { ignoredFrames: 0, protocolErrors: 0 };
  private readonly tunnelWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MAX_FRAME_BYTES, clientTracking: false });
  // 브라우저 쪽 WS: 프레임보다 큰 메시지는 조각으로 나눠 보낸다(connection.ts)
  readonly browserWss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: MAX_WS_MESSAGE_BYTES,
    clientTracking: false,
    // client 가 고른 하위 프로토콜 — 브라우저가 제시한 것일 때만
    handleProtocols: (protocols, req) => {
      const chosen = (req as UpgradeReq)[CHOSEN_PROTOCOL];
      return chosen !== undefined && protocols.has(chosen) ? chosen : false;
    },
  });

  constructor(private readonly opts: HubOptions = {}) {
    this.limits = {
      pingIntervalMs: opts.pingIntervalMs ?? PING_INTERVAL_MS,
      requestIdleMs: opts.requestIdleMs ?? REQUEST_IDLE_MS,
      maxStreams: opts.maxStreams ?? MAX_STREAMS,
      maxWsStreams: opts.maxWsStreams ?? MAX_WS_STREAMS,
      window: opts.window ?? STREAM_WINDOW,
      highWaterMark: opts.highWaterMark ?? 1024 * 1024,
      lowWaterMark: opts.lowWaterMark ?? 256 * 1024,
      maxConnInflight: opts.maxConnInflight ?? MAX_CONN_INFLIGHT,
      statsMinIntervalMs: opts.statsMinIntervalMs ?? STATS_MIN_INTERVAL_MS,
    };
  }

  /** /tunnel 업그레이드: 토큰(Authorization: Bearer 만) 검증 후 연결을 붙인다. 브라우저(Origin 있음)는 거부. */
  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => {});
    if (req.headers.origin !== undefined) return rejectSocket(socket, 403);
    const token = tokenFrom(req);
    let device: DeviceAuth | null = null;
    if (token) {
      try {
        device = (await this.opts.authenticate?.(token)) ?? null;
      } catch {
        device = null;
      }
    }
    if (!device) return rejectSocket(socket, 401);
    if (socket.destroyed) return;
    this.tunnelWss.handleUpgrade(req, socket, head, (ws) => this.attach(ws, device));
  }

  /** 인증된 터널 연결을 등록한다. 같은 device 의 이전 연결은 즉시 끊는다(진행 중 요청 502·WS 1011). */
  attach(ws: WebSocket, device: DeviceAuth): void {
    this.conns.get(device.deviceId)?.close(CLOSE.replaced, 'replaced', true);
    const conn = new Connection(this, ws, device);
    this.conns.set(device.deviceId, conn);
    // 붙음 알림을 cfg 보다 먼저 — 실습 프록시(LAN)가 포트를 잡아야 cfg 의 labOrigin 이 정해진다
    this.emitPresence(device.deviceId, true);
    this.sendConfig(conn);
    if (this.opts.seat) {
      const seat = this.opts.seat(device);
      conn.seat = seat;
      conn.sendControl({ t: 'seat', seat });
      this.sendCourse(conn);
    }
  }

  // 앉은 자리에만, 그 자리에 지금 앉은 사람의 프레임을. 조립 실패는 그 자리만 건너뛴다(착석·다른 자리는 그대로). 로그엔 크기만.
  private sendCourse(conn: Connection): boolean {
    const seat = conn.seat;
    if (!seat || !this.opts.course) return false;
    let frame: CourseFrame | null;
    try {
      frame = this.opts.course(seat);
    } catch (e) {
      log.error('[tunnel] course frame build failed', { deviceId: conn.device.deviceId, courseId: seat.courseId, error: (e as Error).message });
      return false;
    }
    if (!frame) return false;
    let text = encodeControl(frame);
    let bytes = Buffer.byteLength(text);
    if (bytes > MAX_CONTROL_BYTES && frame.env !== null) {
      // JSON 이스케이프로 상한을 넘을 수 있다 — 프레임은 꼭 보내되 env 는 "지금 줄 수 없음"(client 는 있는 .env 를 그대로 둔다)
      log.error('[tunnel] course frame too large — sent without env', { deviceId: conn.device.deviceId, courseId: seat.courseId, bytes, max: MAX_CONTROL_BYTES });
      text = encodeControl({ ...frame, env: null });
      bytes = Buffer.byteLength(text);
    }
    if (bytes > MAX_CONTROL_BYTES) {
      log.error('[tunnel] course frame too large — not sent', { deviceId: conn.device.deviceId, courseId: seat.courseId, bytes });
      return false;
    }
    conn.sendText(text);
    log.debug('[tunnel] course frame sent', { deviceId: conn.device.deviceId, courseId: seat.courseId, bytes });
    return true;
  }

  /** 그 과정에 앉은 자리마다 course 프레임을 다시 보낸다(과정 설정이 바뀜). 보낸 자리 수. */
  refreshCourse(courseId: string): number {
    let n = 0;
    for (const conn of this.conns.values()) {
      if (conn.seat?.courseId === courseId && this.sendCourse(conn)) n++;
    }
    return n;
  }

  private sendConfig(conn: Connection): void {
    const cfg = this.opts.config?.(conn.device) ?? { labOrigin: null, ide: null };
    conn.sendControl({ t: 'cfg', labOrigin: cfg.labOrigin, ide: cfg.ide, protocol: PROTOCOL_VERSION });
  }

  /** 설정(cfg)을 다시 보낸다(실습 출처가 바뀌었을 때 — 예: LAN 포트를 다시 잡음). client 는 마지막 cfg 를 따른다. 연결이 없으면 false. */
  refreshConfig(deviceId: string): boolean {
    const conn = this.conns.get(deviceId);
    if (!conn) return false;
    this.sendConfig(conn);
    return true;
  }

  /** @internal 연결이 닫혔을 때 — 이미 새 연결로 바뀌었으면 그대로 둔다 */
  detach(conn: Connection): void {
    if (this.conns.get(conn.device.deviceId) !== conn) return;
    this.conns.delete(conn.device.deviceId);
    this.emitPresence(conn.device.deviceId, false);
  }

  onPresence(cb: PresenceListener): () => void {
    this.presenceListeners.add(cb);
    return () => this.presenceListeners.delete(cb);
  }

  private emitPresence(deviceId: string, online: boolean): void {
    for (const cb of this.presenceListeners) {
      try {
        cb(deviceId, online);
      } catch (e) {
        log.error('[tunnel] presence listener', { err: e });
      }
    }
  }

  isOnline(labId: string): boolean {
    return this.conns.has(labId);
  }

  /** 자리의 착석(사람·과정)을 client 에 알리고 착석 리스너(실습 프록시)를 부른다. 연결이 없으면 false. */
  sendSeat(deviceId: string, seat: Seat | null): boolean {
    const conn = this.conns.get(deviceId);
    if (conn) {
      conn.seat = seat;
      conn.sendControl({ t: 'seat', seat });
      this.sendCourse(conn);
    }
    for (const cb of this.seatListeners) {
      try {
        cb(deviceId, seat);
      } catch (e) {
        log.error('[tunnel] seat listener', { err: e });
      }
    }
    return !!conn;
  }

  onSeat(cb: SeatListener): () => void {
    this.seatListeners.add(cb);
    return () => this.seatListeners.delete(cb);
  }

  /** 자리의 브라우저 WS 를 닫는다(userId 를 주면 그 사람 것만) — 착석 끝·권한 잃음. 브라우저 1008, client ws-close. 닫은 수. */
  closeBrowserStreams(labId: string, userId?: string): number {
    return this.conns.get(labId)?.closeBrowserWs(userId) ?? 0;
  }

  /** 브라우저 WS 를 열어 둔 (자리, 사람) 목록 — 실습 프록시가 주기적으로 권한을 다시 본다 */
  browserViewers(): Array<[labId: string, userId: string]> {
    const out: Array<[string, string]> = [];
    for (const [labId, conn] of this.conns) for (const u of conn.browserWsOwners()) out.push([labId, u]);
    return out;
  }

  /** 자리의 터널 연결을 끊는다(자리 폐기 — CLOSE.revoked 면 client 는 다시 붙지 않는다). 연결이 없으면 false. */
  disconnect(deviceId: string, code: number = CLOSE.revoked, reason = 'revoked'): boolean {
    const conn = this.conns.get(deviceId);
    if (!conn) return false;
    conn.close(code, reason);
    return true;
  }

  onStats(cb: StatsListener): () => void {
    this.statsListeners.add(cb);
    return () => this.statsListeners.delete(cb);
  }

  /** @internal 자리마다 stats 최소 간격(STATS_MIN_INTERVAL_MS) */
  takeStatsSlot(deviceId: string, now = Date.now()): number {
    const every = this.limits.statsMinIntervalMs;
    const last = this.lastStatsAt.get(deviceId);
    if (last !== undefined && now - last < every) return every - (now - last);
    // 오래된 기록은 가끔 정리(자리 수만큼만 남는다)
    if (this.lastStatsAt.size > 1000) for (const [d, t] of this.lastStatsAt) if (now - t >= every) this.lastStatsAt.delete(d);
    this.lastStatsAt.set(deviceId, now);
    return 0;
  }

  /** @internal */
  emitStats(deviceId: string, stats: Record<string, unknown>): void {
    for (const cb of this.statsListeners) {
      try {
        cb(deviceId, stats);
      } catch (e) {
        log.error('[tunnel] stats listener', { err: e });
      }
    }
  }

  /** 브라우저 HTTP 요청을 자리로 넘긴다. 자리 없음·끊김·유휴 초과 502, 스트림 초과 503, 경로 형식 400/414.
   *  basePath: 이 실습의 기준 경로 — 응답 Set-Cookie 의 Path 를 그 아래로 묶는다(실습 프록시가 다르면 넘긴다).
   *  decorate: 응답 머리글을 브라우저로 보내기 직전에 고친다(거르기 다음). */
  request(labId: string, req: IncomingMessage, res: ServerResponse, basePath = labBasePath(labId), decorate?: HeaderDecorator): void {
    const conn = this.conns.get(labId);
    if (!conn) return void plainError(res, 502);
    conn.openHttp(req, res, basePath, decorate);
  }

  /** 브라우저 WebSocket 업그레이드를 자리로 넘긴다. client 가 수락(res 101)하면 업그레이드를 마친다.
   *  owner: 연 사람(closeBrowserStreams·browserViewers 가 쓴다). */
  openWs(labId: string, req: IncomingMessage, socket: Duplex, head: Buffer, owner?: string): void {
    socket.on('error', () => {});
    const conn = this.conns.get(labId);
    if (!conn) return rejectSocket(socket, 502);
    conn.openWs(req, socket, head, owner);
  }

  /** 모든 터널 연결을 닫는다(서버 종료) */
  close(): void {
    for (const c of [...this.conns.values()]) c.close(CLOSE.shutdown, 'server shutdown');
  }
}

// Next 번들과 server.ts 가 모듈을 따로 읽어도 같은 허브를 보도록 globalThis 에 둔다(realtime.ts 와 같은 방식)
const g = globalThis as unknown as { __axlabTunnelHub?: TunnelHub };
export function setTunnelHub(hub: TunnelHub | undefined): void {
  g.__axlabTunnelHub = hub;
}
export function getTunnelHub(): TunnelHub | undefined {
  return g.__axlabTunnelHub;
}
