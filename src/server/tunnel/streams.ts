// 터널 연결의 계약·스트림 모양 — 허브(./hub.ts)가 구현하는 ConnHost, 연결별 한도, 스트림 상태. 상태 기계는 ./connection.ts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { RawData, WebSocket, WebSocketServer } from 'ws';
import type { Connection } from './connection';
import type { FrameHeaders } from './protocol';

export type DeviceAuth = { deviceId: string };
export interface Limits {
  pingIntervalMs: number;
  requestIdleMs: number;
  maxStreams: number;
  maxWsStreams: number;
  window: number;
  highWaterMark: number; // 터널 송신 버퍼가 넘으면 원 소켓을 멈추고, low 아래면 다시 흘린다
  lowWaterMark: number;
  maxConnInflight: number;
  statsMinIntervalMs: number;
}
export interface ConnHost {
  readonly limits: Limits;
  readonly counters: { ignoredFrames: number; protocolErrors: number };
  readonly browserWss: WebSocketServer;
  emitStats(deviceId: string, stats: Record<string, unknown>): void;
  /** 이 자리의 stats 를 지금 받아도 되면 0(받은 것으로 센다), 아니면 기다릴 ms(자리마다 최소 간격) */
  takeStatsSlot(deviceId: string): number;
  detach(conn: Connection): void;
}

export const CHOSEN_PROTOCOL = Symbol('axlab.tunnel.protocol');
export type UpgradeReq = IncomingMessage & { [CHOSEN_PROTOCOL]?: string };

export const toBuffer = (d: RawData): Buffer => (Buffer.isBuffer(d) ? d : Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d));

/** 대기열 항목: 바디 조각(WS 는 메시지 하나 또는 그 조각, text 면 텍스트 메시지, more 면 뒤에 같은 메시지의 조각이 더 있다) 또는 END(HTTP 요청 바디 끝) */
export type Out = { payload: Buffer; text: boolean; more?: boolean } | typeof END;
export const END = Symbol('end');

export interface StreamBase {
  id: number;
  sendWindow: number; // server→client 로 credit 없이 더 보낼 수 있는 바이트
  queue: Out[];
  inflight: number; // client→server 로 받았지만 아직 credit 으로 돌려주지 않은 바이트
  pendingCredit: number; // 소비했지만 아직 credit 으로 안 보낸 바이트(묶어서 보낸다)
  idle?: NodeJS.Timeout;
}
export interface HttpStream extends StreamBase {
  kind: 'http';
  req: IncomingMessage;
  res: ServerResponse;
  responded: boolean;
  basePath: string; // 이 실습의 기준 경로 — Set-Cookie Path 를 이 아래로 묶는다
  decorate?: (h: FrameHeaders) => FrameHeaders; // 브라우저로 보내기 직전 머리글 고치기(실습 프록시 보안 머리글)
  undrained: number; // res.write 가 false 를 돌려준 뒤 drain 을 기다리는 바이트(그동안 credit 을 미룬다)
}
export interface WsStream extends StreamBase {
  kind: 'ws';
  req: UpgradeReq;
  socket: Duplex;
  head: Buffer;
  browser?: WebSocket;
  owner?: string; // 이 WS 를 연 사람(실습 프록시가 권한을 다시 볼 때·착석이 끝날 때 골라 닫는다)
  nextText: boolean; // 다음 바이너리 프레임이 텍스트 메시지인가(직전 ws-msg binary:false)
  nextMore: boolean; // 다음 바이너리 프레임 뒤에 같은 메시지의 조각이 더 오는가(직전 ws-msg more:true)
  partial: { text: boolean; bytes: number } | null; // 받는 중인 조각 메시지
}
export type Stream = HttpStream | WsStream;
