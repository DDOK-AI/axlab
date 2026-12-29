// 브라우저 소통 소켓(socket.io, 같은 주소·경로 /socket.io). 쿠키 세션으로 인증한다 — 서버는 src/server/socket.ts.
import { io } from 'socket.io-client';
import type { ChatChannelDto, ChatMessageDto } from '@/lib/course/types';
import type { LiveEvent, LiveMsg } from '@/lib/ink/live';
import type { Stroke } from '@/lib/ink/strokes';
import type { LabMineEvent, SeatUpdate } from '@/lib/seats';
import type { LabBackendEvent, RpAlertEvent, RpMineEvent, RpStartAllEvent, RpStartedEvent, RpUpdateEvent } from '@/lib/course/runpod-view';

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
  /** RunPod 실습(src/server/runpod/pods.ts·bulk.ts): (staff) 파드 하나 · 모두 시작 진행 · 알림 / (본인) 내 파드 / (과정) 실습 시작 여부 */
  onRunpodUpdate?(u: RpUpdateEvent): void;
  onRunpodStartAll?(p: RpStartAllEvent): void;
  onRunpodAlert?(a: RpAlertEvent): void;
  onRunpodMine?(e: RpMineEvent): void;
  onRunpodStarted?(e: RpStartedEvent): void;
  /** 과정 실습 방식이 바뀜 */
  onLabBackend?(e: LabBackendEvent): void;
  /** 판서(src/server/socket.ts): 확정 획·지우기·전체 지우기·진행 중 묶음·강사 쪽 */
  onInkStroke?(e: InkStrokeEvent): void;
  onInkErase?(e: InkEraseEvent): void;
  onInkClear?(e: InkClearEvent): void;
  onInkLive?(e: LiveEvent): void;
  onSlidePage?(e: SlidePageEvent): void;
  /** 교안 기능을 다시 켰다 — ink:join 을 다시 부를 것 */
  onInkRejoin?(courseId: string): void;
}
/** 판서 사건 공통: 과정·교안 파일·쪽(0부터)·층(true = 공유 판서) */
export interface InkEventBase {
  courseId: string;
  deckFileId: string | null;
  page: number;
  shared: boolean;
}
export interface InkStrokeEvent extends InkEventBase {
  strokeId: string;
  stroke: Stroke;
}
export interface InkEraseEvent extends InkEventBase {
  strokeIds: string[];
}
export type InkClearEvent = InkEventBase;
export interface SlidePageEvent {
  courseId: string;
  deckFileId: string;
  /** 0부터 */
  page: number;
  sharing: boolean;
}
export interface LabObservedEvent {
  labId: string;
  by: string;
}
export type ChatEvent =
  | 'course:join' | 'msg:send' | 'react:toggle' | 'channel:create' | 'dm:open' | 'seats:watch' | 'lab:mine'
  | 'ink:join' | 'ink:stroke' | 'ink:erase' | 'ink:clear' | 'slide:page';
export interface ChatClient {
  send(event: ChatEvent, body: Record<string, unknown>): Promise<ChatAck>;
  /** 진행 중 획 묶음(응답 없음·휘발성 — 연결이 없거나 바쁘면 버린다) */
  live(body: LiveMsg & { courseId: string }): void;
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
  s.on('runpod:update', (u: RpUpdateEvent) => h.onRunpodUpdate?.(u));
  s.on('runpod:start_all', (p: RpStartAllEvent) => h.onRunpodStartAll?.(p));
  s.on('runpod:alert', (a: RpAlertEvent) => h.onRunpodAlert?.(a));
  s.on('runpod:mine', (e: RpMineEvent) => h.onRunpodMine?.(e));
  s.on('runpod:started', (e: RpStartedEvent) => h.onRunpodStarted?.(e));
  s.on('course:lab_backend', (e: LabBackendEvent) => h.onLabBackend?.(e));
  s.on('ink:stroke', (e: InkStrokeEvent) => h.onInkStroke?.(e));
  s.on('ink:erase', (e: InkEraseEvent) => h.onInkErase?.(e));
  s.on('ink:clear', (e: InkClearEvent) => h.onInkClear?.(e));
  s.on('ink:live', (e: LiveEvent) => h.onInkLive?.(e));
  s.on('slide:page', (e: SlidePageEvent) => h.onSlidePage?.(e));
  s.on('ink:rejoin', (e: { courseId: string }) => h.onInkRejoin?.(e.courseId));
  return {
    send: async (event, body) => {
      if (!s.connected) return { error: 'Disconnected', status: 0 };
      try {
        return (await s.timeout(ACK_TIMEOUT_MS).emitWithAck(event, body)) as ChatAck;
      } catch {
        return { error: 'Timeout', status: 0 };
      }
    },
    live: (body) => {
      if (s.connected) s.volatile.emit('ink:live', body);
    },
    close: () => {
      s.removeAllListeners();
      s.disconnect();
    },
  };
}
