// 브라우저 소통 소켓(socket.io, 같은 주소·경로 /socket.io). 쿠키 세션으로 인증한다 — 서버는 src/server/socket.ts.
import { io } from 'socket.io-client';
import type { ChatChannelDto, ChatMessageDto } from '@/lib/course/types';
import type { LabMineEvent, SeatUpdate } from '@/lib/seats';

/** 요청 응답 — 성공이면 ok 와 결과, 실패면 error·status(연결 끊김·시간 초과는 status 0) */
export interface ChatAck {
  ok?: boolean;
  error?: string;
  status?: number;
  [k: string]: unknown;
}
export interface ChatReactUpdate {
  channelId: string;
  messageId: string;
  /** 이모지 → 사용자 id 목록 */
  reactions: Record<string, string[]>;
}
export interface ChatErrorEvent {
  event: string;
  error: string;
  status: number;
}
export interface ChatHandlers {
  /** 연결·재연결 때마다 */
  onConnect(): void;
  onMessage(m: ChatMessageDto): void;
  onReact(r: ChatReactUpdate): void;
  onChannel(c: ChatChannelDto): void;
  onError(e: ChatErrorEvent): void;
  /** 과정에서 내보내짐 */
  onRemoved(courseId: string): void;
  /** 실습: 내 착석이 바뀜 · 강사가 보고 있음/다 봄 · (강사) 자리 하나가 바뀜 */
  onLabMine?(e: LabMineEvent): void;
  onLabObserved?(e: LabObservedEvent): void;
  onLabObservedEnd?(e: LabObservedEvent): void;
  onSeatsUpdate?(u: SeatUpdate): void;
}
export interface LabObservedEvent {
  labId: string;
  by: string;
}
export interface ChatClient {
  send(event: 'course:join' | 'msg:send' | 'react:toggle' | 'channel:create' | 'dm:open' | 'seats:watch' | 'lab:mine', body: Record<string, unknown>): Promise<ChatAck>;
  close(): void;
}

const ACK_TIMEOUT_MS = 10_000;

export function connectChat(h: ChatHandlers): ChatClient {
  const s = io({ path: '/socket.io', withCredentials: true });
  s.on('connect', () => h.onConnect());
  s.on('msg:new', (m: ChatMessageDto) => h.onMessage(m));
  s.on('react:update', (r: ChatReactUpdate) => h.onReact(r));
  s.on('channel:new', (c: ChatChannelDto) => h.onChannel(c));
  s.on('chat:error', (e: ChatErrorEvent) => h.onError(e));
  s.on('course:removed', (e: { courseId: string }) => h.onRemoved(e.courseId));
  s.on('lab:mine', (e: LabMineEvent) => h.onLabMine?.(e));
  s.on('lab:observed', (e: LabObservedEvent) => h.onLabObserved?.(e));
  s.on('lab:observed-end', (e: LabObservedEvent) => h.onLabObservedEnd?.(e));
  s.on('seats:update', (u: SeatUpdate) => h.onSeatsUpdate?.(u));
  return {
    send: async (event, body) => {
      if (!s.connected) return { error: 'Disconnected', status: 0 };
      try {
        return (await s.timeout(ACK_TIMEOUT_MS).emitWithAck(event, body)) as ChatAck;
      } catch {
        return { error: 'Timeout', status: 0 };
      }
    },
    close: () => {
      s.removeAllListeners();
      s.disconnect();
    },
  };
}
