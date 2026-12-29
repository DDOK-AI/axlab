import type { Server } from 'socket.io';
import { and, eq } from 'drizzle-orm';
import { getDb } from './db';
import { channels, courseMembers } from './db/schema';

// 실행 중인 소켓 서버(server.ts → attachSocket 이 등록). Next 라우트 번들과 server.ts 가 모듈을 따로 읽어도
// 같은 프로세스면 하나를 보도록 globalThis 에 둔다. 소켓 서버 없이(next 단독·테스트 라우트) 부르면 아무것도 안 한다.
const g = globalThis as unknown as { __axlabIo?: Server };

export function setRealtimeServer(io: Server | undefined): void {
  g.__axlabIo = io;
}

// 과정에서 내보낸 사람: 그 사람의 모든 연결을 과정 방·과정의 모든 채널 방(DM 포함)에서 빼고 course:removed 를 보낸다.
export function evictFromCourse(courseId: string, userId: string): void {
  const io = g.__axlabIo;
  if (!io) return;
  const rooms = [
    'course:' + courseId,
    // 자리 대시보드 방(src/server/seats.ts seatsRoom) — 강사·보조강사였다면 seats:update 를 더 받지 않게
    'seats:' + courseId,
    // 판서 방(src/server/socket.ts slidesRoom) — 공유 판서·진행 중 획·쪽 알림을 더 받지 않게
    'slides:' + courseId,
    ...getDb()
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.courseId, courseId))
      .all()
      .map((c) => 'ch:' + c.id),
  ];
  const mine = io.in('user:' + userId);
  mine.socketsLeave(rooms);
  mine.emit('course:removed', { courseId });
}

// 그 사람의 모든 소켓 연결을 끊는다(비밀번호 초기화 — 옛 세션으로 연 소켓도 더는 쓰지 못하게). 다시 붙으려면 새 로그인이 필요하다.
export function disconnectUser(userId: string): void {
  g.__axlabIo?.in('user:' + userId).disconnectSockets(true);
}

// 과정 학습자의 열린 연결을 방들에서 뺀다(강사·보조강사는 그대로).
function leaveRoomsForLearners(courseId: string, rooms: string[]): void {
  const io = g.__axlabIo;
  if (!io) return;
  const learners = getDb()
    .select({ id: courseMembers.userId })
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.role, 'learner')))
    .all();
  for (const l of learners) io.in('user:' + l.id).socketsLeave(rooms);
}

// 소통 기능을 끈 과정: 학습자의 열린 연결을 과정 방·채널 방(DM 포함)에서 뺀다 — 이미 들어와 있던 학습자도 새 글을 더 받지 않게.
// (다시 켜면 화면을 새로 열 때 course:join 으로 다시 들어온다.) 강사·보조강사는 그대로.
export function leaveChatRoomsForLearners(courseId: string): void {
  if (!g.__axlabIo) return;
  const chs = getDb().select({ id: channels.id }).from(channels).where(eq(channels.courseId, courseId)).all();
  leaveRoomsForLearners(courseId, ['course:' + courseId, ...chs.map((c) => 'ch:' + c.id)]);
}

// 교안 기능을 끈 과정: 학습자의 열린 연결을 판서 방(slides:<id>)에서 뺀다 — 공유 판서·진행 중 획·쪽 알림을 더 받지 않게(다시 켜면 ink:join 으로 다시 들어온다).
export function leaveSlidesRoomForLearners(courseId: string): void {
  leaveRoomsForLearners(courseId, ['slides:' + courseId]);
}

// 교안 기능을 다시 켠 과정: 소속 전원의 연결에 ink:rejoin — 판서 방에서 빠졌던 학습자 화면이 ink:join 을 다시 부른다(이미 방에 있으면 놓친 획만 맞춘다).
export function promptInkRejoin(courseId: string): void {
  const io = g.__axlabIo;
  if (!io) return;
  const members = getDb().select({ id: courseMembers.userId }).from(courseMembers).where(eq(courseMembers.courseId, courseId)).all();
  for (const m of members) io.to('user:' + m.id).emit('ink:rejoin', { courseId });
}

// 그 사람의 모든 연결에 이벤트 하나(예: 실습 프록시 → 교육생에게 lab:observed {labId, by}). 소켓 서버가 없으면 아무것도 안 한다.
export function emitToUser(userId: string, event: string, payload: unknown): void {
  g.__axlabIo?.to('user:' + userId).emit(event, payload);
}

// 방 하나에 이벤트 하나(예: 자리 대시보드 seats:<courseId> 에 seats:update). 소켓 서버가 없으면 아무것도 안 한다.
export function emitToRoom(room: string, event: string, payload: unknown): void {
  g.__axlabIo?.to(room).emit(event, payload);
}
