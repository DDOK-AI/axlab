import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { auditBy } from './audit';
import { getAuth } from './auth';
import { createChannel, createMsgLimiter, listChannels, openDm, requireChatMember, sendMessage, toggleReaction, type MsgLimiter } from './chat';
import { CourseError } from './courses';
import { signOutDuplicates } from './cookie-guard';
import { classifyDomainError } from './errors';
import { INK_LIVE_RATE_MAX, addStroke, canSendLive, clearPage, createInkLimiter, currentDeck, eraseStrokes, joinInk, setSlidePage, validateLive, type InkLimiter } from './ink';
import { originAllowed } from './origin-guard';
import { setRealtimeServer } from './realtime';
import { listCourseSeats, myLab, requireSeatsViewer, seatsRoom } from './seats';
import { labBackendOf } from './runpod/settings';
import { log } from './log';
import type { Viewer } from './viewer';

// 실시간 소통(socket.io). 같은 포트, 경로 /socket.io. 핸드셰이크 쿠키의 세션으로 사람을 정한다(없으면 연결 거부).
// 방: user:<id>(그 사람의 모든 연결) · course:<id>(소속 확인 후) · ch:<channelId>(볼 수 있는 채널).
// 이벤트(클→서, 마지막 인자 ack({ ok, ... } | { error, status })):
//   course:join {courseId} · msg:send {channelId, text, parentId?, fileId?} · react:toggle {messageId, emoji}
//   channel:create {courseId, name, desc, posting} · dm:open {courseId, userId}
//   seats:watch {courseId} → { seats }(강사·보조강사만 — seats:<courseId> 방에 들어가 seats:update 를 받는다, 그 밖 403)
//   lab:mine {courseId} → { lab }(내 착석 — 다시 연결됐을 때 놓친 lab:mine 을 맞춘다)
// (서→클): msg:new · react:update · channel:new · chat:error {event, error, status}(실패한 요청마다)
//   · course:removed {courseId}(과정에서 내보내짐 — 그 과정 방에서 이미 빠졌다)
//   · seats:update {courseId, seat | removed}(자리 하나 — src/server/seats.ts) · lab:mine · lab:observed {labId, by} · lab:observed-end {labId, by}
//
// 판서(src/server/ink.ts — 권한·검증은 도메인 함수). 방 slides:<courseId> 는 ink:join 으로(소통 기능과 무관하게 교안 기능으로 정한다).
// page 는 0부터. 사람마다(모든 탭 합쳐) 응답 있는 판서 이벤트 초당 40개, ink:live 초당 30개 — 따로 센다(넘치면 버린다 — 응답 있는 이벤트는 429, chat:error 는 보내지 않는다).
//   ink:join {courseId, page?} → { canWriteShared, deckFileId, slide: {deckFileId, page, sharing} | null, ink: {shared, mine…} | null }
//   ink:stroke {courseId, page, shared, strokeId, stroke, aspect} → { strokeId, stroke } · ink:erase {courseId, page, shared, strokeIds(≤200)} → { erased: id[] }
//   ink:clear {courseId, page, shared} → { cleared } · slide:page {courseId, page, sharing} → { slide }(공유 판서 작성자만 — 서버가 기억해 늦게 온 사람에게 준다)
//   ink:live {courseId, page, sid, seq, start, tool, color, size, d} | {courseId, page, sid, cancel:true} — 응답 없음, 휘발성, 공유 판서 작성자만(그 밖은 조용히 버림)
// (서→클): 공유 판서는 slides:<courseId>, 개인 필기는 본인 user:<id> 방에만(보낸 연결 제외)
//   ink:stroke {courseId, deckFileId, page, shared, strokeId, stroke} · ink:erase {courseId, deckFileId, page, shared, strokeIds}
//   · ink:clear {courseId, deckFileId, page, shared} · ink:live {...묶음, courseId, deckFileId, by}(휘발성) · slide:page {courseId, deckFileId, page, sharing}
//   · ink:rejoin {courseId}(교안 기능을 다시 켬 — 본인 user: 방으로, 화면은 ink:join 을 다시 부른다)

type Ack = (res: Record<string, unknown>) => void;
type SocketData = { userId: string; viewer: Viewer };

const userRoom = (id: string) => 'user:' + id;
const courseRoom = (id: string) => 'course:' + id;
const chRoom = (id: string) => 'ch:' + id;
export const slidesRoom = (id: string) => 'slides:' + id;
const courseIdOf = (b: Record<string, unknown>): string => (typeof b.courseId === 'string' ? b.courseId : '');

function toHeaders(h: Record<string, string | string[] | undefined>): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x) => out.append(k, x));
    else out.set(k, v);
  }
  return out;
}

// 핸드셰이크 출처 검사(다른 사이트가 피해자 쿠키로 소켓을 여는 것을 막는다 — polling·websocket 모두). 규칙은 HTTP 라우트와 같다(origin-guard.ts).
export function isAllowedOrigin(req: Pick<IncomingMessage, 'headers'>): boolean {
  const h = req.headers;
  return originAllowed({ origin: h.origin, host: h.host, forwardedProto: String(h['x-forwarded-proto'] ?? '') });
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export interface AttachOptions {
  /** 테스트용: 보내기 빈도 제한 */
  limiter?: MsgLimiter;
  /** 테스트용: 판서 이벤트 빈도 제한(응답 있는 것) */
  inkLimiter?: InkLimiter;
  /** 테스트용: 진행 중 묶음 빈도 제한 */
  liveLimiter?: InkLimiter;
}

export function attachSocket(httpServer: HttpServer, opts: AttachOptions = {}): Server {
  const io = new Server(httpServer, {
    path: '/socket.io',
    // 다른 경로의 upgrade(Next 개발 HMR)는 Next 가 처리한다 — socket.io 가 끊지 않게
    destroyUpgrade: false,
    serveClient: false,
    // 판서 획·묶음 상한(64KB — src/server/ink.ts INK_MAX_BYTES)을 넘는 것을 연결을 끊지 않고 400 으로 거절하도록 봉투 몫 16KB 를 더 둔다
    maxHttpBufferSize: 80 * 1024,
    allowRequest: (req, cb) => {
      const ok = isAllowedOrigin(req);
      cb(ok ? null : 'Forbidden origin', ok);
    },
  });
  const limiter = opts.limiter ?? createMsgLimiter();
  const inkLimiter = opts.inkLimiter ?? createInkLimiter();
  const liveLimiter = opts.liveLimiter ?? createInkLimiter(Date.now, INK_LIVE_RATE_MAX);
  const pruneT = setInterval(() => {
    limiter.prune();
    inkLimiter.prune();
    liveLimiter.prune();
  }, 60_000);
  pruneT.unref?.();
  io.engine.on('close', () => clearInterval(pruneT));
  // 과정에서 내보낼 때(src/server/roster.ts removeMember → evictFromCourse) 쓰도록 등록
  setRealtimeServer(io);

  // 핸드셰이크 인증: 쿠키 → Better Auth 세션
  io.use(async (socket, next) => {
    try {
      // 세션 쿠키 이름(정확한 대소문자)이 겹치면(같은 사이트 실습 화면이 끼워 넣은 쿠키) 로그아웃 상태로 본다 — HTTP 쪽(cookie-guard)과 같은 규칙
      if (signOutDuplicates(socket.request.headers.cookie).length) return next(new Error('Unauthorized'));
      const s = await getAuth().api.getSession({ headers: toHeaders(socket.request.headers) });
      if (!s?.user) return next(new Error('Unauthorized'));
      const u = s.user as { id: string; name: string; isAnonymous?: boolean | null };
      (socket.data as SocketData).userId = u.id;
      (socket.data as SocketData).viewer = { userId: u.id, name: u.name, kind: u.isAnonymous ? 'anonymous' : 'account' };
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const userId = (socket.data as SocketData).userId;
    socket.join(userRoom(userId));

    // 요청 하나 처리: 성공하면 ack({ ok: true, ...결과 }), 실패하면 ack({ error, status }) + chat:error
    const on = (event: string, fn: (body: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>) => {
      socket.on(event, async (body: unknown, ack?: unknown) => {
        const reply = typeof ack === 'function' ? (ack as Ack) : () => {};
        try {
          reply({ ok: true, ...(await fn(asObj(body))) });
        } catch (e) {
          const d = classifyDomainError(e);
          const status = d ? d.status : 500;
          const error = d ? d.error : 'Internal error';
          if (!d) log.error('[socket] 이벤트 처리 실패', { event, err: e });
          socket.emit('chat:error', { event, error, status });
          reply({ error, status });
        }
      });
    };

    on('course:join', async (b) => {
      const courseId = requireChatMember(b.courseId, userId);
      const chs = listChannels(courseId, userId);
      await socket.join([courseRoom(courseId), ...chs.map((c) => chRoom(c.id))]);
      // 실습 방식(다시 연결됐을 때 놓친 course:lab_backend 를 맞춘다)
      return { courseId, labBackend: labBackendOf(courseId) };
    });

    // 자리 대시보드: 권한은 HTTP(GET /api/courses/<id>/seats)와 같은 함수(requireSeatsViewer)
    on('seats:watch', async (b) => {
      const courseId = requireSeatsViewer(b.courseId, userId);
      await socket.join(seatsRoom(courseId));
      return { seats: listCourseSeats(courseId, userId) };
    });

    on('lab:mine', (b) => ({ lab: myLab(b.courseId, userId) }));

    on('msg:send', (b) => {
      if (!limiter.take(userId)) throw new CourseError(429, 'Too many messages');
      const message = sendMessage(userId, b);
      io.to(chRoom(message.channelId)).emit('msg:new', message);
      return { message };
    });

    on('react:toggle', (b) => {
      const r = toggleReaction(userId, b);
      io.to(chRoom(r.channelId)).emit('react:update', r);
      return r;
    });

    on('channel:create', (b) => {
      const channel = createChannel(userId, b);
      // 과정 방에 있는 연결 모두 새 채널 방에 넣고 알린다
      io.in(courseRoom(channel.courseId)).socketsJoin(chRoom(channel.id));
      io.to(courseRoom(channel.courseId)).emit('channel:new', channel);
      return { channel };
    });

    on('dm:open', (b) => {
      const r = openDm(userId, b);
      const ch = r.channel;
      // 두 참여자의 연결만 DM 방에 넣는다. 상대에게는 상대 기준(peerId = 나)으로 알린다.
      io.in(userRoom(userId)).socketsJoin(chRoom(ch.id));
      io.in(userRoom(r.peerId)).socketsJoin(chRoom(ch.id));
      if (r.created) {
        io.to(userRoom(userId)).emit('channel:new', ch);
        io.to(userRoom(r.peerId)).emit('channel:new', { ...ch, peerId: userId });
      }
      return { channel: ch };
    });

    // ── 판서 ──
    // 응답 있는 판서 이벤트: 한도를 넘으면 429(세지 않고 버림). 실패는 응답으로만 알린다(chat:error 를 보내지 않는다 — 화면이 토스트를 정한다).
    const inkOn = (event: string, fn: (body: Record<string, unknown>, courseId: string) => Record<string, unknown> | Promise<Record<string, unknown>>) => {
      socket.on(event, async (body: unknown, ack?: unknown) => {
        const reply = typeof ack === 'function' ? (ack as Ack) : () => {};
        if (!inkLimiter.take(userId)) return reply({ error: 'Too many ink events', status: 429 });
        try {
          const b = asObj(body);
          reply({ ok: true, ...(await fn(b, courseIdOf(b))) });
        } catch (e) {
          const d = classifyDomainError(e);
          if (!d) log.error('[socket] 판서 이벤트 처리 실패', { event, err: e });
          reply(d ? { error: d.error, status: d.status } : { error: 'Internal error', status: 500 });
        }
      });
    };
    // 공유 판서는 판서 방, 개인 필기는 본인의 다른 연결에만(보낸 연결 제외)
    const inkTo = (courseId: string, shared: boolean) => socket.to(shared ? slidesRoom(courseId) : userRoom(userId));

    inkOn('ink:join', async (b, courseId) => {
      const r = joinInk(courseId, userId, b.page);
      await socket.join(slidesRoom(courseId));
      return r;
    });

    inkOn('ink:stroke', (b, courseId) => {
      const shared = b.shared === true;
      const r = addStroke(courseId, userId, { page: b.page as number, shared, strokeId: b.strokeId, stroke: b.stroke, aspect: b.aspect });
      inkTo(courseId, shared).emit('ink:stroke', { courseId, deckFileId: r.deckFileId, page: b.page, shared, strokeId: r.strokeId, stroke: r.stroke });
      return { strokeId: r.strokeId, stroke: r.stroke };
    });

    inkOn('ink:erase', (b, courseId) => {
      const shared = b.shared === true;
      const erased = eraseStrokes(courseId, userId, { page: b.page as number, shared, strokeIds: b.strokeIds });
      if (erased.length) inkTo(courseId, shared).emit('ink:erase', { courseId, deckFileId: currentDeck(courseId), page: b.page, shared, strokeIds: erased });
      return { erased };
    });

    inkOn('ink:clear', (b, courseId) => {
      const shared = b.shared === true;
      const viewer = (socket.data as SocketData).viewer;
      const cleared = clearPage(courseId, userId, { page: b.page as number, shared }, auditBy(viewer, toHeaders(socket.request.headers)));
      if (cleared) inkTo(courseId, shared).emit('ink:clear', { courseId, deckFileId: currentDeck(courseId), page: b.page, shared });
      return { cleared };
    });

    inkOn('slide:page', (b, courseId) => {
      const slide = setSlidePage(courseId, userId, { page: b.page, sharing: b.sharing });
      socket.to(slidesRoom(courseId)).emit('slide:page', { courseId, ...slide });
      return { slide };
    });

    // 진행 중 획: 응답 없음·휘발성. 한도 초과·권한 없음(학습자)·검증 실패는 조용히 버린다.
    socket.on('ink:live', (body: unknown) => {
      if (!liveLimiter.take(userId)) return;
      try {
        const b = asObj(body);
        const courseId = courseIdOf(b);
        if (!canSendLive(courseId, userId)) return;
        const live = validateLive(b);
        // 교안 id 는 서버가 붙인다 — 받는 쪽은 지금 교안·쪽과 다르면 버린다
        socket.to(slidesRoom(courseId)).volatile.emit('ink:live', { ...live, courseId, deckFileId: currentDeck(courseId), by: userId });
      } catch (e) {
        if (!classifyDomainError(e)) log.error('[socket] ink:live 처리 실패', { err: e });
      }
    });
  });

  return io;
}
