import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { EMOJIS } from '@/lib/course/data';
import type { ChatChannelDto, ChatFileDto, ChatInit, ChatMessageDto, ChatPersonDto } from '@/lib/course/types';
import { CourseError } from './courses';
import { getDb } from './db';
import { channelMembers, channels, courseMembers, files, messages, reactions, users } from './db/schema';
import { featureBlockedForRole, requireFeatureForRole } from './features';
import { requireVisibleFile } from './files';
import { createSlidingWindow } from './sliding-window';

// 소통(채널·DM·메시지·반응). 실시간 전달은 src/server/socket.ts, 여기는 저장과 권한만.
// - 공개 채널: 과정 소속 전원이 읽고 쓴다. posting 'staff'(공지)는 강사·공지 권한 보조강사만 새 글 — 댓글·반응은 전원.
// - DM: 두 참여자만. 강사·보조강사 ↔ 누구나, 수강생 → 강사·보조강사만(수강생끼리 DM 은 막는다).
// - 채널 만들기: 강사·보조강사.
// - 본문은 원문 그대로 저장(앞뒤 공백만 뺀다), 4000자까지. 파일이 없으면 빈 본문은 안 된다.
// - 첨부: 같은 과정에서 보내는 사람이 볼 수 있는 파일(files.ts 의 보기 권한).

export const TEXT_MAX = 4000;
export const HISTORY_LIMIT = 200;
export const MSG_RATE_MAX = 10;
export const MSG_RATE_WINDOW_MS = 10_000;
const CH_NAME_MAX = 40;
const CH_DESC_MAX = 200;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

type ChannelRow = typeof channels.$inferSelect;
type MemberRow = typeof courseMembers.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const optId = (v: unknown, field: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new CourseError(400, 'Invalid ' + field);
  return v;
};

// ── 권한 ───────────────────────────────────────────────────────────────────

function memberOf(courseId: string, userId: string): MemberRow | undefined {
  return getDb()
    .select()
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
}

function requireMember(courseId: string, userId: string): MemberRow {
  const m = memberOf(courseId, userId);
  if (!m) throw new CourseError(403, 'Forbidden');
  return m;
}

const isStaff = (m: MemberRow) => m.role === 'instructor' || m.role === 'assistant';
const canPostStaff = (m: MemberRow) => m.role === 'instructor' || (m.role === 'assistant' && (m.perms ?? []).includes('notice'));

function isDmMember(channelId: string, userId: string): boolean {
  return !!getDb()
    .select({ u: channelMembers.userId })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId)))
    .get();
}

// 채널을 볼 수 있는지: 과정 소속 + (DM 이면) 참여자. 없는 채널 404, 볼 수 없으면 403.
export function accessChannel(channelId: string, userId: string): { ch: ChannelRow; m: MemberRow } {
  const ch = getDb().select().from(channels).where(eq(channels.id, channelId)).get();
  if (!ch) throw new CourseError(404, 'Channel not found');
  const m = requireMember(ch.courseId, userId);
  if (ch.kind === 'dm' && !isDmMember(ch.id, userId)) throw new CourseError(403, 'Forbidden');
  // 소통 기능이 꺼져 있으면 수강생은 읽기·쓰기 모두 403(강사·보조강사는 그대로)
  requireFeatureForRole(ch.courseId, m.role, 'chat');
  return { ch, m };
}

// 과정 방(course:<id>)에 들어갈 수 있는지 — 소속이 아니면 403, 소통 기능이 꺼졌으면 수강생도 403. 확인한 소속도 돌려준다.
function chatMember(courseId: unknown, userId: string): { id: string; m: MemberRow } {
  const id = str(courseId);
  if (!id) throw new CourseError(400, 'Invalid courseId');
  const m = requireMember(id, userId);
  requireFeatureForRole(id, m.role, 'chat');
  return { id, m };
}

export function requireChatMember(courseId: unknown, userId: string): string {
  return chatMember(courseId, userId).id;
}

// ── 모양 바꾸기 ─────────────────────────────────────────────────────────────

function toChannel(ch: ChannelRow, peerId?: string): ChatChannelDto {
  const out: ChatChannelDto = { id: ch.id, courseId: ch.courseId, name: ch.name, desc: ch.desc, posting: ch.posting, kind: ch.kind };
  if (peerId) out.peerId = peerId;
  return out;
}

function toMessages(rows: MessageRow[]): ChatMessageDto[] {
  if (!rows.length) return [];
  const db = getDb();
  const fileIds = [...new Set(rows.map((r) => r.fileId).filter((x): x is string => !!x))];
  const fileMap = new Map<string, ChatFileDto>();
  if (fileIds.length) {
    for (const f of db.select({ id: files.id, name: files.name, size: files.size }).from(files).where(inArray(files.id, fileIds)).all()) fileMap.set(f.id, f);
  }
  const reactMap = new Map<string, Record<string, string[]>>();
  for (const r of db
    .select()
    .from(reactions)
    .where(inArray(reactions.messageId, rows.map((x) => x.id)))
    .orderBy(asc(sql`rowid`))
    .all()) {
    const o = reactMap.get(r.messageId) ?? {};
    (o[r.emoji] ??= []).push(r.userId);
    reactMap.set(r.messageId, o);
  }
  return rows.map((r) => ({
    id: r.id,
    channelId: r.channelId,
    authorId: r.authorId,
    parentId: r.parentId,
    text: r.text,
    file: (r.fileId && fileMap.get(r.fileId)) || null,
    createdAt: r.createdAt,
    reactions: reactMap.get(r.id) ?? {},
  }));
}

// ── 읽기 ───────────────────────────────────────────────────────────────────

// 보는 사람의 채널 목록: 공개 채널(만든 순서) + 참여 중인 DM(상대 id 포함).
export function listChannels(courseId: string, userId: string): ChatChannelDto[] {
  requireMember(courseId, userId);
  const db = getDb();
  const pub = db
    .select()
    .from(channels)
    .where(and(eq(channels.courseId, courseId), eq(channels.kind, 'channel')))
    .orderBy(asc(sql`${channels}.rowid`))
    .all();
  const dms = db
    .select({ ch: channels })
    .from(channels)
    .innerJoin(channelMembers, eq(channelMembers.channelId, channels.id))
    .where(and(eq(channels.courseId, courseId), eq(channels.kind, 'dm'), eq(channelMembers.userId, userId)))
    .orderBy(asc(sql`${channels}.rowid`))
    .all()
    .map((r) => r.ch);
  const peers = new Map<string, string>();
  if (dms.length) {
    for (const p of db
      .select()
      .from(channelMembers)
      .where(and(inArray(channelMembers.channelId, dms.map((d) => d.id)), ne(channelMembers.userId, userId)))
      .all()) {
      peers.set(p.channelId, p.userId);
    }
  }
  return [...pub.map((c) => toChannel(c)), ...dms.map((d) => toChannel(d, peers.get(d.id)))];
}

// 과정 화면 첫 값: 사람(과정 소속 전원)·채널·내 권한
export function chatInit(courseId: string, userId: string): ChatInit {
  const m = requireMember(courseId, userId);
  const people: ChatPersonDto[] = getDb()
    .select({ id: courseMembers.userId, name: users.name, role: courseMembers.role })
    .from(courseMembers)
    .innerJoin(users, eq(users.id, courseMembers.userId))
    .where(eq(courseMembers.courseId, courseId))
    .all();
  // 소통 기능이 꺼진 수강생에게는 채널을 보내지 않는다(기록·소켓도 403)
  const chs = featureBlockedForRole(courseId, m.role, 'chat') ? [] : listChannels(courseId, userId);
  return { selfId: userId, people, channels: chs, canPostStaff: canPostStaff(m), canCreateChannel: isStaff(m) };
}

// 채널 기록: 최근 본 메시지 HISTORY_LIMIT 개 + 그 댓글 전부(시간 순).
export function history(channelId: string, userId: string): ChatMessageDto[] {
  accessChannel(channelId, userId);
  const db = getDb();
  const top = db
    .select()
    .from(messages)
    .where(and(eq(messages.channelId, channelId), isNull(messages.parentId)))
    .orderBy(desc(messages.createdAt), desc(sql`rowid`))
    .limit(HISTORY_LIMIT)
    .all()
    .reverse();
  const replies = top.length
    ? db
        .select()
        .from(messages)
        .where(and(eq(messages.channelId, channelId), inArray(messages.parentId, top.map((t) => t.id))))
        .orderBy(asc(messages.createdAt), asc(sql`rowid`))
        .all()
    : [];
  return toMessages([...top, ...replies]);
}

// ── 쓰기 ───────────────────────────────────────────────────────────────────

export function sendMessage(userId: string, input: Record<string, unknown>): ChatMessageDto {
  const channelId = str(input.channelId);
  if (!channelId) throw new CourseError(400, 'Invalid channelId');
  const { ch, m } = accessChannel(channelId, userId);
  const parentId = optId(input.parentId, 'parentId');
  const fileId = optId(input.fileId, 'fileId');
  if (input.text !== undefined && typeof input.text !== 'string') throw new CourseError(400, 'Invalid text');
  const text = ((input.text as string | undefined) ?? '').trim();
  if (text.length > TEXT_MAX) throw new CourseError(400, 'Message too long');
  if (!text && !fileId) throw new CourseError(400, 'Message is empty');
  // 공지 채널: 새 글은 강사·공지 권한 보조강사만(댓글은 전원)
  if (ch.kind === 'channel' && ch.posting === 'staff' && !parentId && !canPostStaff(m)) throw new CourseError(403, 'Only staff can post here');

  const db = getDb();
  if (parentId) {
    const p = db.select({ channelId: messages.channelId, parentId: messages.parentId }).from(messages).where(eq(messages.id, parentId)).get();
    if (!p || p.channelId !== ch.id || p.parentId) throw new CourseError(400, 'Invalid parentId');
  }
  if (fileId) requireVisibleFile(ch.courseId, fileId, userId);

  const row = db.insert(messages).values({ channelId: ch.id, authorId: userId, parentId, text, fileId }).returning().get();
  return toMessages([row])[0];
}

export function toggleReaction(userId: string, input: Record<string, unknown>): { channelId: string; messageId: string; reactions: Record<string, string[]> } {
  const messageId = str(input.messageId);
  const emoji = str(input.emoji);
  if (!messageId) throw new CourseError(400, 'Invalid messageId');
  if (!emoji || !EMOJIS.includes(emoji)) throw new CourseError(400, 'Invalid emoji');
  const db = getDb();
  const msg = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!msg) throw new CourseError(404, 'Message not found');
  accessChannel(msg.channelId, userId);
  db.transaction((tx) => {
    const key = and(eq(reactions.messageId, messageId), eq(reactions.userId, userId), eq(reactions.emoji, emoji));
    if (tx.select().from(reactions).where(key).get()) tx.delete(reactions).where(key).run();
    else tx.insert(reactions).values({ messageId, userId, emoji }).run();
  });
  return { channelId: msg.channelId, messageId, reactions: toMessages([msg])[0].reactions };
}

export function createChannel(userId: string, input: Record<string, unknown>): ChatChannelDto {
  const { id: courseId, m } = chatMember(input.courseId, userId);
  if (!isStaff(m)) throw new CourseError(403, 'Only staff can create channels');
  const name = (str(input.name) ?? '').trim().replace(/\s+/g, '-');
  if (!name || name.length > CH_NAME_MAX || CONTROL.test(name)) throw new CourseError(400, 'Invalid channel name');
  const desc = (str(input.desc) ?? '').trim();
  if (desc.length > CH_DESC_MAX || CONTROL.test(desc)) throw new CourseError(400, 'Invalid channel description');
  const posting = input.posting === undefined ? 'all' : input.posting;
  if (posting !== 'all' && posting !== 'staff') throw new CourseError(400, 'Invalid posting');
  const db = getDb();
  const row = db.transaction((tx) => {
    const dup = tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.courseId, courseId), eq(channels.kind, 'channel'), eq(channels.name, name)))
      .get();
    if (dup) throw new CourseError(409, 'Channel name already exists');
    return tx.insert(channels).values({ courseId, name, desc, posting, kind: 'channel' }).returning().get();
  });
  return toChannel(row);
}

// DM 열기: 두 사람의 DM 이 있으면 그것, 없으면 만든다. 돌려주는 channel 은 연 사람 기준(peerId = 상대).
export function openDm(userId: string, input: Record<string, unknown>): { channel: ChatChannelDto; peerId: string; created: boolean } {
  const { id: courseId, m: me } = chatMember(input.courseId, userId);
  const peerId = str(input.userId);
  if (!peerId) throw new CourseError(400, 'Invalid userId');
  if (peerId === userId) throw new CourseError(400, 'Cannot message yourself');
  const peer = memberOf(courseId, peerId);
  if (!peer) throw new CourseError(404, 'User not found');
  // 수강생끼리는 DM 을 열지 않는다(수업 규칙) — 한쪽이 강사·보조강사여야 한다
  if (!isStaff(me) && !isStaff(peer)) throw new CourseError(403, 'Learners can only message staff');
  // 상대가 소통이 꺼진 수강생면 열지 않는다 — 열면 상대의 연결이 DM 방에 들어가 글을 받게 된다(src/server/socket.ts dm:open)
  if (featureBlockedForRole(courseId, peer.role, 'chat')) throw new CourseError(403, 'Chat is turned off for this user');

  const db = getDb();
  const mine = alias(channelMembers, 'dm_me');
  const theirs = alias(channelMembers, 'dm_peer');
  return db.transaction((tx) => {
    // 두 사람이 모두 참여한 이 과정의 DM(있으면 가장 먼저 만든 것) — 한 문장으로
    const existing = tx
      .select({ ch: channels })
      .from(channels)
      .innerJoin(mine, and(eq(mine.channelId, channels.id), eq(mine.userId, userId)))
      .innerJoin(theirs, and(eq(theirs.channelId, channels.id), eq(theirs.userId, peerId)))
      .where(and(eq(channels.courseId, courseId), eq(channels.kind, 'dm')))
      .orderBy(asc(sql`${channels}.rowid`))
      .limit(1)
      .get()?.ch;
    if (existing) return { channel: toChannel(existing, peerId), peerId, created: false };
    const ch = tx.insert(channels).values({ courseId, name: '', desc: '', posting: 'all', kind: 'dm' }).returning().get();
    tx.insert(channelMembers).values([{ channelId: ch.id, userId }, { channelId: ch.id, userId: peerId }]).run();
    return { channel: toChannel(ch, peerId), peerId, created: true };
  });
}

// ── 보내기 빈도 제한 (사용자마다 MSG_RATE_WINDOW_MS 동안 MSG_RATE_MAX 건) ─────────

export function createMsgLimiter(clock: () => number = Date.now, max = MSG_RATE_MAX, windowMs = MSG_RATE_WINDOW_MS) {
  const hits = createSlidingWindow(windowMs, clock);
  return {
    // 보낼 수 있으면 true(그리고 한 건 센다). 막힌 시도는 세지 않는다.
    take(userId: string): boolean {
      const now = clock();
      if (hits.recent(userId, now).length >= max) return false;
      hits.push(userId, now);
      return true;
    },
    // 오래된 기록 지우기(소켓 서버가 주기적으로)
    prune(): void {
      hits.prune();
    },
    /** 기록이 남은 사용자 수(테스트·관찰용) */
    size: () => hits.size,
  };
}
export type MsgLimiter = ReturnType<typeof createMsgLimiter>;
