import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { withTempDb } from './helpers/db';

// 실제 HTTP 서버 + attachSocket 을 띄우고 socket.io-client 로 붙는다. 세션은 Better Auth 로 만든 실제 쿠키.
// 기록 API(GET /api/channels/<id>/messages)는 getViewerOrNull() 을 아래 값으로 바꿔 부른다.
let current: { userId: string; name: string; kind: 'account' | 'anonymous' } | null = null;
vi.mock('@/server/viewer', () => ({ getViewerOrNull: async () => current }));

const tmp = withTempDb();
process.env.AXLAB_ALLOW_SIGNUP = 'true';
process.env.AXLAB_PUBLIC_URL = 'http://127.0.0.1:3000';
delete process.env.AXLAB_SECRET;

const { getAuth } = await import('@/server/auth');
const { getDb } = await import('@/server/db');
const schema = await import('@/server/db/schema');
const C = await import('@/server/courses');
const F = await import('@/server/files');
const chat = await import('@/server/chat');
const { attachSocket } = await import('@/server/socket');
const roster = await import('@/server/roster');
const historyRoute = await import('@/app/api/channels/[id]/messages/route');
const { and, eq } = await import('drizzle-orm');

type U = { id: string; cookie: string };
async function signUp(key: string, name: string): Promise<U> {
  const res = await getAuth().api.signUpEmail({ body: { email: `${key}@example.com`, password: 'secret1', name }, asResponse: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const body = (await res.json()) as { user: { id: string } };
  return { id: body.user.id, cookie };
}

let t1: U, t2: U, s1: U, s2: U, a1: U;
let courseA: string, courseB: string;
let chA: Record<string, string>;
let http: HttpServer;
let url = '';
let limiterNow = 0;
const limiter = chat.createMsgLimiter(() => limiterNow);
const open: ClientSocket[] = [];
// 테스트마다 빈도 제한 창을 넘긴다(앞 테스트의 보내기가 세어지지 않게)
beforeEach(() => {
  limiterNow += 60_000;
});

function addMember(courseId: string, userId: string, role: 'assistant' | 'learner', perms?: Array<'notice'>) {
  getDb().insert(schema.courseMembers).values({ courseId, userId, role, perms }).run();
}

beforeAll(async () => {
  t1 = await signUp('t1', '김강사');
  t2 = await signUp('t2', '박강사');
  s1 = await signUp('s1', '학생1');
  s2 = await signUp('s2', '학생2');
  a1 = await signUp('a1', '보조1');
  courseA = C.createCourse(t1.id, { name: 'A', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  courseB = C.createCourse(t2.id, { name: 'B', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  addMember(courseA, s1.id, 'learner');
  addMember(courseA, s2.id, 'learner');
  addMember(courseA, a1.id, 'assistant');
  chA = Object.fromEntries(
    getDb()
      .select()
      .from(schema.channels)
      .where(eq(schema.channels.courseId, courseA))
      .all()
      .map((c) => [c.name, c.id]),
  );
  http = createServer();
  attachSocket(http, { limiter });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const s of open) s.disconnect();
  // polling 의 keep-alive 연결까지 닫는다
  http.closeAllConnections();
  await new Promise((r) => http.close(r));
  delete process.env.AXLAB_ALLOW_SIGNUP;
  delete process.env.AXLAB_PUBLIC_URL;
  tmp.cleanup();
});

function connect(cookie?: string): ClientSocket {
  const s = ioc(url, { path: '/socket.io', transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: cookie ? { cookie } : {} });
  open.push(s);
  return s;
}
const connected = (s: ClientSocket) =>
  new Promise<void>((resolve, reject) => {
    s.once('connect', () => resolve());
    s.once('connect_error', reject);
  });
type Res = { ok?: boolean; error?: string; status?: number; [k: string]: unknown };
const emit = (s: ClientSocket, ev: string, body: unknown) => s.timeout(3000).emitWithAck(ev, body) as Promise<Res>;
async function joined(u: U, courseId = courseA): Promise<ClientSocket> {
  const s = connect(u.cookie);
  await connected(s);
  expect(await emit(s, 'course:join', { courseId })).toMatchObject({ ok: true });
  return s;
}
// 이벤트를 모은다
function collect<T>(s: ClientSocket, ev: string): T[] {
  const out: T[] = [];
  s.on(ev, (x: T) => out.push(x));
  return out;
}
const settle = () => new Promise((r) => setTimeout(r, 150));

test('세션 쿠키가 없거나 틀리면 연결을 거부한다', async () => {
  const s = connect();
  await expect(connected(s)).rejects.toThrow('Unauthorized');
  const bad = connect('better-auth.session_token=nope');
  await expect(connected(bad)).rejects.toThrow('Unauthorized');
});

test('핸드셰이크 출처: 다른 출처 Origin 은 유효한 쿠키여도 거부(websocket·polling), 같은 출처·공개 주소·Origin 없음은 통과', async () => {
  const withOrigin = (origin: string, transport: 'websocket' | 'polling') => {
    const s = ioc(url, { path: '/socket.io', transports: [transport], forceNew: true, reconnection: false, extraHeaders: { cookie: s1.cookie, origin } });
    open.push(s);
    return s;
  };
  for (const t of ['websocket', 'polling'] as const) {
    await expect(connected(withOrigin('http://evil.example', t))).rejects.toThrow();
    // 같은 IP 의 다른 포트(같은 사이트)도 다른 출처
    await expect(connected(withOrigin('http://127.0.0.1:1', t))).rejects.toThrow();
    await expect(connected(withOrigin(url, t))).resolves.toBeUndefined();
  }
  // AXLAB_PUBLIC_URL 의 출처
  await expect(connected(withOrigin('http://127.0.0.1:3000', 'websocket'))).resolves.toBeUndefined();
  // Origin 없음 → 통과, 그다음 쿠키 인증
  await expect(connected(connect(s1.cookie))).resolves.toBeUndefined();
});

test('isAllowedOrigin: https 는 공개 주소가 https 거나 AXLAB_TRUST_PROXY + x-forwarded-proto https 일 때만', async () => {
  const { isAllowedOrigin } = await import('@/server/socket');
  const h = (headers: Record<string, string>) => ({ headers });
  expect(isAllowedOrigin(h({ host: '10.0.0.5:3000' }))).toBe(true);
  expect(isAllowedOrigin(h({ host: '10.0.0.5:3000', origin: 'http://10.0.0.5:3000' }))).toBe(true);
  expect(isAllowedOrigin(h({ host: '10.0.0.5:3000', origin: 'https://10.0.0.5:3000' }))).toBe(false);
  expect(isAllowedOrigin(h({ host: 'lms.example.com', origin: 'https://lms.example.com', 'x-forwarded-proto': 'https' }))).toBe(false);
  process.env.AXLAB_TRUST_PROXY = 'true';
  try {
    expect(isAllowedOrigin(h({ host: 'lms.example.com', origin: 'https://lms.example.com', 'x-forwarded-proto': 'https' }))).toBe(true);
    expect(isAllowedOrigin(h({ host: 'lms.example.com', origin: 'http://lms.example.com', 'x-forwarded-proto': 'https' }))).toBe(false);
  } finally {
    delete process.env.AXLAB_TRUST_PROXY;
  }
  const prev = process.env.AXLAB_PUBLIC_URL;
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  try {
    expect(isAllowedOrigin(h({ host: 'lms.example.com', origin: 'https://lms.example.com' }))).toBe(true);
    expect(isAllowedOrigin(h({ host: '10.0.0.5:3000', origin: 'https://10.0.0.5:3000' }))).toBe(true);
    expect(isAllowedOrigin(h({ host: '10.0.0.5:3000', origin: 'http://10.0.0.5:3000' }))).toBe(false);
  } finally {
    process.env.AXLAB_PUBLIC_URL = prev;
  }
});

test('다른 과정 방에는 들어갈 수 없다(403), 자기 과정은 된다', async () => {
  const s = connect(s1.cookie);
  await connected(s);
  expect(await emit(s, 'course:join', { courseId: courseB })).toMatchObject({ error: 'Forbidden', status: 403 });
  expect(await emit(s, 'course:join', { courseId: courseA })).toMatchObject({ ok: true });
  // 다른 과정 채널에 보내기도 403
  const chB = getDb().select().from(schema.channels).where(eq(schema.channels.courseId, courseB)).all()[0];
  expect(await emit(s, 'msg:send', { channelId: chB.id, text: 'hi' })).toMatchObject({ status: 403 });
});

test('공지사항: 학습자·공지 권한 없는 보조강사의 새 글은 거부(chat:error 도), 강사는 된다, 댓글은 학습자도 된다', async () => {
  const learner = await joined(s1);
  const errors = collect<Res>(learner, 'chat:error');
  const res = await emit(learner, 'msg:send', { channelId: chA['공지사항'], text: '학생 공지' });
  expect(res).toMatchObject({ status: 403 });
  expect(errors[0]).toMatchObject({ event: 'msg:send', status: 403 });

  const asst = await joined(a1);
  expect(await emit(asst, 'msg:send', { channelId: chA['공지사항'], text: '보조 공지' })).toMatchObject({ status: 403 });
  getDb()
    .update(schema.courseMembers)
    .set({ perms: ['notice'] })
    .where(and(eq(schema.courseMembers.courseId, courseA), eq(schema.courseMembers.userId, a1.id)))
    .run();
  expect(await emit(asst, 'msg:send', { channelId: chA['공지사항'], text: '보조 공지' })).toMatchObject({ ok: true });

  const teacher = await joined(t1);
  const posted = await emit(teacher, 'msg:send', { channelId: chA['공지사항'], text: '강사 공지' });
  expect(posted).toMatchObject({ ok: true, message: { text: '강사 공지', authorId: t1.id } });
  const parentId = (posted.message as { id: string }).id;
  expect(await emit(learner, 'msg:send', { channelId: chA['공지사항'], text: '질문 있어요', parentId })).toMatchObject({ ok: true });
});

test('A 가 보낸 메시지를 같은 채널의 B 가 msg:new 로 받고, 반응도 react:update 로 받는다. 기록 API 에 남는다', async () => {
  const a = await joined(s1);
  const b = await joined(s2);
  const got = collect<{ id: string; text: string; authorId: string }>(b, 'msg:new');
  const reacts = collect<{ messageId: string; reactions: Record<string, string[]> }>(b, 'react:update');
  const sent = await emit(a, 'msg:send', { channelId: chA['질문-답변'], text: '  **안녕** <b>x</b>  ' });
  expect(sent).toMatchObject({ ok: true });
  await settle();
  // 원문 그대로(앞뒤 공백만 뺀다)
  expect(got).toEqual([expect.objectContaining({ text: '**안녕** <b>x</b>', authorId: s1.id })]);
  const id = got[0].id;
  expect(await emit(b, 'react:toggle', { messageId: id, emoji: '👍' })).toMatchObject({ ok: true, reactions: { '👍': [s2.id] } });
  expect(await emit(b, 'react:toggle', { messageId: id, emoji: '<script>' })).toMatchObject({ status: 400 });
  await settle();
  expect(reacts).toEqual([{ channelId: chA['질문-답변'], messageId: id, reactions: { '👍': [s2.id] } }]);

  current = { userId: s2.id, name: '학생2', kind: 'account' };
  const r = await historyRoute.GET(new Request('http://x/api/channels/x/messages'), { params: Promise.resolve({ id: chA['질문-답변'] }) });
  expect(r.status).toBe(200);
  const body = (await r.json()) as { messages: Array<{ id: string; reactions: Record<string, string[]> }> };
  expect(body.messages.find((m) => m.id === id)?.reactions).toEqual({ '👍': [s2.id] });
  // 다른 과정 사람은 403, 로그인 안 했으면 401
  current = { userId: t2.id, name: '박강사', kind: 'account' };
  expect((await historyRoute.GET(new Request('http://x'), { params: Promise.resolve({ id: chA['질문-답변'] }) })).status).toBe(403);
  current = null;
  expect((await historyRoute.GET(new Request('http://x'), { params: Promise.resolve({ id: chA['질문-답변'] }) })).status).toBe(401);
});

test('본문 검증: 빈 본문·4000자 초과는 400, 다른 채널 메시지에 댓글은 400', async () => {
  const a = await joined(s1);
  expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: '   ' })).toMatchObject({ status: 400 });
  expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: 'x'.repeat(4001) })).toMatchObject({ status: 400 });
  expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: 'x'.repeat(4000) })).toMatchObject({ ok: true });
  const other = await emit(a, 'msg:send', { channelId: chA['질문-답변'], text: 'q' });
  const pid = (other.message as { id: string }).id;
  expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: 'r', parentId: pid })).toMatchObject({ status: 400 });
});

test('DM: 두 참여자만 받는다(제3자 수신 안 함), 학습자끼리는 열 수 없다, 상대에게 channel:new', async () => {
  const teacher = await joined(t1);
  const learner = await joined(s1);
  const third = await joined(s2);
  const learnerNew = collect<{ id: string; peerId: string }>(learner, 'channel:new');
  const thirdMsgs = collect(third, 'msg:new');
  const learnerMsgs = collect<{ text: string }>(learner, 'msg:new');

  expect(await emit(learner, 'dm:open', { courseId: courseA, userId: s2.id })).toMatchObject({ status: 403 });
  const opened = await emit(teacher, 'dm:open', { courseId: courseA, userId: s1.id });
  expect(opened).toMatchObject({ ok: true, channel: { kind: 'dm', peerId: s1.id } });
  const dmId = (opened.channel as { id: string }).id;
  // 다시 열면 같은 DM
  expect(await emit(learner, 'dm:open', { courseId: courseA, userId: t1.id })).toMatchObject({ channel: { id: dmId, peerId: t1.id } });
  await settle();
  expect(learnerNew).toEqual([expect.objectContaining({ id: dmId, peerId: t1.id })]);

  expect(await emit(teacher, 'msg:send', { channelId: dmId, text: '비밀 이야기' })).toMatchObject({ ok: true });
  await settle();
  expect(learnerMsgs.map((m) => m.text)).toEqual(['비밀 이야기']);
  expect(thirdMsgs).toEqual([]);
  // 제3자는 DM 에 보내지도, 기록을 읽지도 못한다
  expect(await emit(third, 'msg:send', { channelId: dmId, text: '끼어들기' })).toMatchObject({ status: 403 });
  expect(() => chat.history(dmId, s2.id)).toThrowError(expect.objectContaining({ status: 403 }));
  // 새로 연결한 제3자도 course:join 으로 DM 방에 들어가지 않는다
  const third2 = await joined(s2);
  const third2Msgs = collect(third2, 'msg:new');
  await emit(teacher, 'msg:send', { channelId: dmId, text: '또 비밀' });
  await settle();
  expect(third2Msgs).toEqual([]);
  // 참여자의 채널 목록에만 보인다
  expect(chat.listChannels(courseA, s1.id).some((c) => c.id === dmId)).toBe(true);
  expect(chat.listChannels(courseA, s2.id).some((c) => c.id === dmId)).toBe(false);
});

test('채널 만들기: 학습자 403, 강사가 만들면 과정 방 전원이 channel:new 를 받고 바로 메시지를 받는다. 같은 이름 409', async () => {
  const teacher = await joined(t1);
  const learner = await joined(s1);
  const news = collect<{ id: string; name: string }>(learner, 'channel:new');
  expect(await emit(learner, 'channel:create', { courseId: courseA, name: '잡담', desc: '', posting: 'all' })).toMatchObject({ status: 403 });
  const made = await emit(teacher, 'channel:create', { courseId: courseA, name: '실습 질문', desc: '실습', posting: 'all' });
  expect(made).toMatchObject({ ok: true, channel: { name: '실습-질문', posting: 'all', kind: 'channel' } });
  expect(await emit(teacher, 'channel:create', { courseId: courseA, name: '실습-질문', desc: '', posting: 'all' })).toMatchObject({ status: 409 });
  await settle();
  const id = (made.channel as { id: string }).id;
  expect(news).toEqual([expect.objectContaining({ id, name: '실습-질문' })]);
  const msgs = collect<{ text: string }>(learner, 'msg:new');
  await emit(teacher, 'msg:send', { channelId: id, text: '여기로' });
  await settle();
  expect(msgs.map((m) => m.text)).toEqual(['여기로']);
});

test('첨부: 다른 과정 파일·남의 제출 파일은 거부, 학습자 제출 파일을 채널에 붙이면 다른 학습자도 내려받는다', async () => {
  const learner = await joined(s1);
  const fileB = await F.saveUpload(courseB, t2.id, 'data', new File(['b'], 'b.txt'));
  expect(await emit(learner, 'msg:send', { channelId: chA['자유'], text: '', fileId: fileB.id })).toMatchObject({ status: 404 });
  const s2File = await F.saveUpload(courseA, s2.id, 'submit', new File(['x'], 'x.txt'));
  expect(await emit(learner, 'msg:send', { channelId: chA['자유'], text: '', fileId: s2File.id })).toMatchObject({ status: 404 });

  const mine = await F.saveUpload(courseA, s1.id, 'submit', new File(['png'], 'shot.png'));
  expect(() => F.openFile(courseA, mine.id!, s2.id)).toThrowError(expect.objectContaining({ status: 404 }));
  const sent = await emit(learner, 'msg:send', { channelId: chA['자유'], text: '', fileId: mine.id });
  expect(sent).toMatchObject({ ok: true, message: { text: '', file: { id: mine.id, name: 'shot.png', size: 3 } } });
  expect(F.openFile(courseA, mine.id!, s2.id).name).toBe('shot.png');
  // 다른 과정 사람은 여전히 못 본다
  expect(() => F.openFile(courseA, mine.id!, t2.id)).toThrowError(expect.objectContaining({ status: 403 }));
});

test('보내기 빈도: 한 사람이 10초에 10건까지, 11건째는 429 + chat:error, 10초 뒤 풀린다', async () => {
  const a = await joined(s2);
  const errors = collect<Res>(a, 'chat:error');
  for (let i = 0; i < 10; i++) expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: 'm' + i })).toMatchObject({ ok: true });
  expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: 'over' })).toMatchObject({ status: 429 });
  await settle();
  expect(errors).toEqual([{ event: 'msg:send', error: 'Too many messages', status: 429 }]);
  // 다른 사람은 영향 없음
  const b = await joined(s1);
  expect(await emit(b, 'msg:send', { channelId: chA['자유'], text: 'ok' })).toMatchObject({ ok: true });
  limiterNow += 10_000;
  expect(await emit(a, 'msg:send', { channelId: chA['자유'], text: 'again' })).toMatchObject({ ok: true });
});

test('chatInit: 과정 사람·채널·내 권한(공지 쓰기·채널 만들기), 소속이 아니면 403', () => {
  const init = chat.chatInit(courseA, s1.id);
  expect(init.selfId).toBe(s1.id);
  expect(init.people.map((p) => p.name).sort()).toEqual(['김강사', '보조1', '학생1', '학생2'].sort());
  expect(init.channels.filter((c) => c.kind === 'channel').slice(0, 3).map((c) => c.name)).toEqual(['공지사항', '질문-답변', '자유']);
  expect(init).toMatchObject({ canPostStaff: false, canCreateChannel: false });
  expect(chat.chatInit(courseA, t1.id)).toMatchObject({ canPostStaff: true, canCreateChannel: true });
  expect(() => chat.chatInit(courseA, t2.id)).toThrowError(expect.objectContaining({ status: 403 }));
});

test('내보낸 학습자는 course:removed 를 받고 그 뒤 메시지(공개 채널·새 채널·DM)를 받지 않는다 — 다른 소속은 계속 받는다', async () => {
  const s3 = await signUp('s3', '학생3');
  addMember(courseA, s3.id, 'learner');
  const teacher = await joined(t1);
  const removed = await joined(s3);
  const other = await joined(s2);
  const dm = await emit(teacher, 'dm:open', { courseId: courseA, userId: s3.id });
  const dmId = (dm.channel as { id: string }).id;
  await settle();
  const removedMsgs = collect<{ text: string }>(removed, 'msg:new');
  const removedEvents = collect<{ courseId: string }>(removed, 'course:removed');
  const removedNew = collect(removed, 'channel:new');
  const otherMsgs = collect<{ text: string }>(other, 'msg:new');

  await emit(teacher, 'msg:send', { channelId: chA['자유'], text: '내보내기 전' });
  await settle();
  expect(removedMsgs.map((m) => m.text)).toEqual(['내보내기 전']);

  roster.removeMember(courseA, s3.id, 'instructor');
  await settle();
  expect(removedEvents).toEqual([{ courseId: courseA }]);

  await emit(teacher, 'msg:send', { channelId: chA['자유'], text: '내보낸 뒤' });
  await emit(teacher, 'msg:send', { channelId: dmId, text: 'DM 내보낸 뒤' });
  await emit(teacher, 'channel:create', { courseId: courseA, name: '내보낸-뒤', desc: '', posting: 'all' });
  await settle();
  expect(removedMsgs.map((m) => m.text)).toEqual(['내보내기 전']);
  expect(removedNew).toEqual([]);
  expect(otherMsgs.map((m) => m.text)).toEqual(['내보내기 전', '내보낸 뒤']);
  // 다시 들어가기·보내기도 거부
  expect(await emit(removed, 'course:join', { courseId: courseA })).toMatchObject({ status: 403 });
  expect(await emit(removed, 'msg:send', { channelId: chA['자유'], text: 'x' })).toMatchObject({ status: 403 });
});

test('비밀번호를 초기화하면 그 수강생의 열린 소켓이 끊기고, 옛 쿠키로는 다시 붙지 못한다', async () => {
  const { createLearnerAccount } = await import('@/server/auth');
  const u = await createLearnerAccount({ username: '초기화대상', name: '초기화대상', password: 'oldpw1', createdByCourseId: courseA });
  addMember(courseA, u.id, 'learner');
  const res = await getAuth().api.signInUsername({ body: { username: '초기화대상', password: 'oldpw1' }, asResponse: true });
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const s = await joined({ id: u.id, cookie });
  const other = await joined(s2);
  const gone = new Promise<string>((r) => s.once('disconnect', r));
  await roster.resetLearnerPassword(courseA, u.id, 'newpw1', t1.id);
  expect(await gone).toBe('io server disconnect');
  await settle();
  expect(other.connected).toBe(true);
  await expect(connected(connect(cookie))).rejects.toThrow('Unauthorized');
});

test('소통을 끄면(과정 PATCH) 이미 들어와 있던 학습자는 새 글을 받지 않고 다시 들어오지도 못한다 — 보조강사는 계속 받는다', async () => {
  const courseRoute = await import('@/app/api/courses/[id]/route');
  const cid = C.createCourse(t1.id, { name: '소통 끄기', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  addMember(cid, s1.id, 'learner');
  addMember(cid, a1.id, 'assistant');
  const ch = getDb().select().from(schema.channels).where(and(eq(schema.channels.courseId, cid), eq(schema.channels.posting, 'all'))).all()[0];
  const sl = await joined(s1, cid);
  const sa = await joined(a1, cid);
  const gotL = collect<{ text: string }>(sl, 'msg:new');
  const gotA = collect<{ text: string }>(sa, 'msg:new');

  current = { userId: t1.id, name: '김강사', kind: 'account' };
  const res = await courseRoute.PATCH(
    new Request('http://127.0.0.1:3000/api/courses/' + cid, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ features: { chat: false } }) }),
    { params: Promise.resolve({ id: cid }) },
  );
  expect(res.status).toBe(200);
  const tl = await joined(t1, cid);
  expect(await emit(tl, 'msg:send', { channelId: ch.id, text: '꺼진 뒤 공지' })).toMatchObject({ ok: true });
  await settle();
  expect(gotL).toEqual([]);
  expect(gotA.map((m) => m.text)).toEqual(['꺼진 뒤 공지']);
  expect(await emit(sl, 'course:join', { courseId: cid })).toMatchObject({ status: 403 });
  expect(await emit(sl, 'msg:send', { channelId: ch.id, text: '몰래' })).toMatchObject({ status: 403 });
});

test('소통이 꺼진 과정: 강사가 학습자와 DM 을 열려 해도 403 — 학습자 연결은 DM 방에 들어가지 않고 channel:new·글을 받지 않는다', async () => {
  const cid = C.createCourse(t1.id, { name: '소통 끄기 DM', startDate: '2026-11-02', endDate: '2026-11-20' }).id;
  addMember(cid, s1.id, 'learner');
  const sl = connect(s1.cookie);
  await connected(sl);
  const gotCh = collect(sl, 'channel:new');
  const gotMsg = collect(sl, 'msg:new');
  await C.updateCourse(cid, { features: { chat: false } });
  const tl = await joined(t1, cid);
  expect(await emit(tl, 'dm:open', { courseId: cid, userId: s1.id })).toMatchObject({ status: 403 });
  await settle();
  expect(gotCh).toEqual([]);
  expect(gotMsg).toEqual([]);
  expect(getDb().select().from(schema.channels).where(and(eq(schema.channels.courseId, cid), eq(schema.channels.kind, 'dm'))).all()).toEqual([]);
});
