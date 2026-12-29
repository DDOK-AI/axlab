// 소통(소켓 연결·채널 기록·보내기·반응·채널/DM·입력창·첨부).
import { kstHm } from '@/lib/time';
import { api } from '@/lib/api';
import { connectChat as openChatSocket, type ChatAck, type ChatClient } from '@/lib/socket-client';
import type { MyLab, SeatDto } from '@/lib/seats';
import { FILES, ME_ID, fmtSize, initialOf, isComposing } from '../data';
import type { Channel, ChatChannelDto, ChatInit, ChatMessageDto, ChatPersonDto, Message, MessageBase, Person, PersonId } from '../types';
import type { CourseActions, CourseState } from '../store';
import { selectMentionOpts, selectPeople } from './people';
import { sendFile, tooLargeToast, type StoreCtx } from './ctx';

// ---- 서버 소통 모양 → 화면 상태 ----
const ROLE_LABEL: Record<ChatPersonDto['role'], string> = { instructor: '강사', assistant: '보조강사', learner: '' };
const ROLE_AV: Record<ChatPersonDto['role'], string> = { instructor: 't', assistant: 'a', learner: 's' };
const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;
export function chatPeopleOf(c: ChatInit): Record<PersonId, Person> {
  const out: Record<PersonId, Person> = {};
  c.people.forEach((p) => { if (p.id !== c.selfId) out[p.id] = { name: p.name, role: ROLE_LABEL[p.role], init: initialOf(p.name), av: ROLE_AV[p.role] }; });
  return out;
}
export function toChannelState(c: ChatChannelDto, people: Record<PersonId, Person>): Channel {
  if (c.kind !== 'dm') return { id: c.id, name: c.name, desc: c.desc, unread: 0, posting: c.posting };
  const p = c.peerId ? people[c.peerId] : undefined;
  const label = p ? p.name + (p.role ? ' ' + p.role : '') : '(알 수 없음)';
  return { id: c.id, who: c.peerId, name: label, desc: '다이렉트 메시지', unread: 0 };
}
// 메시지 시각(KST — src/lib/time.ts)
const hhmmOf = (t: number): string => kstHm(t);
function toMsgBase(m: ChatMessageDto, selfId: string, courseId: string): MessageBase {
  const who = (id: string) => (id === selfId ? ME_ID : id);
  const reactions: Record<string, PersonId[]> = {};
  Object.keys(m.reactions).forEach((e) => { reactions[e] = m.reactions[e].map(who); });
  const out: MessageBase = { id: m.id, who: who(m.authorId), time: hhmmOf(m.createdAt), text: m.text, reactions: reactions };
  if (m.file) {
    out.file = m.file.name;
    out.fileId = m.file.id;
    out.fileSize = fmtSize(m.file.size);
    if (IMAGE_RE.test(m.file.name)) out.fileUrl = '/api/courses/' + encodeURIComponent(courseId) + '/files/' + encodeURIComponent(m.file.id);
  }
  return out;
}
// 기록(본 메시지 + 댓글, 시간 순) → 본 메시지 목록(댓글은 replies)
function toThreads(list: ChatMessageDto[], selfId: string, courseId: string): Message[] {
  const tops: Message[] = [];
  const byId: Record<string, Message> = {};
  list.forEach((m) => {
    if (m.parentId) return;
    const msg = Object.assign(toMsgBase(m, selfId, courseId), { replies: [] });
    byId[m.id] = msg;
    tops.push(msg);
  });
  list.forEach((m) => { if (m.parentId && byId[m.parentId]) byId[m.parentId].replies.push(toMsgBase(m, selfId, courseId)); });
  return tops;
}
// 서버 오류 → 토스트 문구
function chatErrorText(e: { status?: number; error?: string }): string {
  if (e.status === 429) return '메시지를 너무 빨리 보내고 있어요. 잠시 후 다시 보내 주세요';
  if (e.status === 403) return '여기에 쓸 권한이 없어요';
  if (e.status === 0) return '서버와 연결이 끊겼어요. 잠시 후 다시 시도해 주세요';
  return '보내지 못했어요. 잠시 후 다시 시도해 주세요';
}

export type ChatActions = Pick<CourseActions, 'connectChat' | 'loadChannel' | 'post' | 'insertText' | 'pickMention' | 'sendMsg' | 'mutateMsg' | 'toggleReact' | 'sendReply' | 'createChannel' | 'goChannel' | 'openDm' | 'openMsgFile' | 'composerInput' | 'composerKey' | 'attachFile'>;

export function chatActions(ctx: StoreCtx): ChatActions {
  const { set, get, opts, sock, filesUrl } = ctx;
  // 소켓 요청 — 서버 오류 문구는 chat:error 로(connectChat onError), 연결이 없거나 응답이 없으면 여기서 토스트
  const sendChat = async (event: Parameters<ChatClient['send']>[0], body: Record<string, unknown>): Promise<ChatAck> => {
    const r: ChatAck = sock.client ? await sock.client.send(event, body) : { error: 'Disconnected', status: 0 };
    if (!r.ok && r.status === 0) get().showToast(chatErrorText(r));
    return r;
  };
  return {
    // ---- 메시지 ----
    // 소켓을 열고, 연결될 때마다(다시 이어질 때 포함) 과정 방에 들어가 지금 채널 기록을 다시 받는다
    connectChat: () => {
      if (sock.client || !opts.chat || !opts.courseId) return;
      const courseId = opts.courseId;
      const st0 = get();
      const selfId = st0.chatSelfId;
      sock.client = openChatSocket({
        onConnect: () => {
          void sock.client?.send('course:join', { courseId: courseId }).then((r) => {
            // 끊긴 동안 바뀐 실습 방식 맞추기
            if (r.ok && (r.labBackend === 'runpod' || r.labBackend === 'client')) get().applyLabBackend({ courseId, labBackend: r.labBackend });
            set({ chatLoaded: {} });
            const cur = get().channel;
            if (cur) void get().loadChannel(cur);
          });
          // 실습: 끊긴 동안 놓친 착석 변화를 맞추고, 강사·보조강사는 자리 대시보드 방에 들어가 전체 목록을 다시 받는다
          void sock.client?.send('lab:mine', { courseId: courseId }).then((r) => {
            if (r.ok) get().setMyLab((r.lab as MyLab | null) ?? null);
          });
          if (get().labBackend === 'runpod' && get().rpMine.status !== 'idle') void get().rpLoadMine();
          if (get().props.viewerRole === 'staff') {
            void sock.client?.send('seats:watch', { courseId: courseId }).then((r) => {
              if (r.ok && Array.isArray(r.seats)) get().setSeats(r.seats as SeatDto[]);
              // RunPod 과정: 끊긴 동안 놓친 파드 변화를 맞춘다(자리 대시보드를 본 적 있을 때)
              if (get().labBackend === 'runpod' && get().rpPods.status !== 'idle') void get().rpLoadPods();
            });
          }
          // 판서: 판서 방에 들어가 지금 쪽 판서·강사 쪽을 다시 받는다(끊긴 동안 놓친 획 맞추기)
          void get().joinInk();
        },
        onInkStroke: (e) => get().applyInkStroke(e),
        onInkErase: (e) => get().applyInkErase(e),
        onInkClear: (e) => get().applyInkClear(e),
        onInkLive: (e) => get().applyInkLive(e),
        onSlidePage: (e) => get().applySlidePage(e),
        onInkRejoin: (id) => { if (id === courseId) void get().joinInk(); },
        onLabMine: (e) => get().applyLabMine(e),
        onLabObserved: (e) => get().labObserved(e),
        onLabObservedEnd: (e) => get().labObservedEnd(e),
        onSeatsUpdate: (u) => get().applySeatUpdate(u),
        onRunpodUpdate: (u) => get().applyRunpodUpdate(u),
        onRunpodStartAll: (p) => get().applyRunpodStartAll(p),
        onRunpodAlert: (a) => get().applyRunpodAlert(a),
        onRunpodMine: (e) => get().applyRunpodMine(e),
        onRunpodStarted: (e) => get().applyRunpodStarted(e),
        onLabBackend: (e) => get().applyLabBackend(e),
        onMessage: (m) => {
          const st = get();
          const all = st.channels.concat(st.dms);
          if (!all.some((c) => c.id === m.channelId)) return;
          const base = toMsgBase(m, selfId, courseId);
          const list = st.messages[m.channelId];
          const patch: Partial<CourseState> = {};
          if (list) {
            if (m.parentId) {
              patch.messages = Object.assign({}, st.messages, {
                [m.channelId]: list.map((x) => (x.id === m.parentId && !x.replies.some((r) => r.id === m.id) ? Object.assign({}, x, { replies: x.replies.concat([base]) }) : x))
              });
            } else if (!list.some((x) => x.id === m.id)) {
              patch.messages = Object.assign({}, st.messages, { [m.channelId]: list.concat([Object.assign(base, { replies: [] })]) });
            }
          }
          // 보고 있지 않은 채널의 남의 새 글은 안 읽음으로 센다
          const watching = st.tab === 'chat' && st.channel === m.channelId;
          if (!watching && !m.parentId && base.who !== ME_ID) {
            const bump = (c: Channel) => (c.id === m.channelId ? Object.assign({}, c, { unread: (st.visited[c.id] ? 0 : c.unread) + 1 }) : c);
            patch.channels = st.channels.map(bump);
            patch.dms = st.dms.map(bump);
            patch.visited = Object.assign({}, st.visited, { [m.channelId]: false });
          }
          if (Object.keys(patch).length) set(patch);
        },
        onReact: (r) => {
          const who = (id: string) => (id === selfId ? ME_ID : id);
          const reactions: Record<string, PersonId[]> = {};
          Object.keys(r.reactions).forEach((e) => { reactions[e] = r.reactions[e].map(who); });
          const list = get().messages[r.channelId];
          if (!list) return;
          const hit = list.find((x) => x.id === r.messageId || x.replies.some((y) => y.id === r.messageId));
          if (!hit) return;
          get().mutateMsg(r.channelId, r.messageId, hit.id === r.messageId ? null : hit.id, (m) => Object.assign({}, m, { reactions: reactions }));
        },
        onChannel: (c) => {
          if (c.courseId !== courseId) return;
          const st = get();
          const people = selectPeople(st);
          if (c.kind === 'dm') {
            if (!st.dms.some((d) => d.id === c.id)) set({ dms: st.dms.concat([toChannelState(c, people)]) });
          } else if (!st.channels.some((d) => d.id === c.id)) {
            set({ channels: st.channels.concat([toChannelState(c, people)]) });
          }
        },
        onError: (e) => {
          if (e.event === 'course:join' || e.event === 'lab:mine' || e.event === 'seats:watch') return;
          get().showToast(chatErrorText(e));
        },
        // 이 과정에서 내보내지면 소켓을 닫고 과정 목록으로
        onRemoved: (id) => {
          if (id !== courseId) return;
          if (sock.client) { sock.client.close(); sock.client = null; }
          window.location.assign('/courses');
        }
      });
    },
    loadChannel: async (id) => {
      if (!opts.chat || !id) return;
      const r = await api<{ messages?: ChatMessageDto[] }>('GET', '/api/channels/' + encodeURIComponent(id) + '/messages');
      if (!r.ok || !r.data || !r.data.messages) return;
      set({
        messages: Object.assign({}, get().messages, { [id]: toThreads(r.data.messages, get().chatSelfId, opts.courseId || '') }),
        chatLoaded: Object.assign({}, get().chatLoaded, { [id]: true })
      });
    },
    post: async (msg) => {
      const body = { channelId: msg.channelId || get().channel, text: msg.text || '', parentId: msg.parentId, fileId: msg.fileId };
      return !!(await sendChat('msg:send', body)).ok;
    },
    insertText: (t) => {
      const el = document.getElementById('composer') as HTMLTextAreaElement | null;
      const v = get().draft || '';
      const pos = el && typeof el.selectionStart === 'number' ? el.selectionStart : v.length;
      const next = v.slice(0, pos) + t + v.slice(pos);
      set({ draft: next, emojiOpen: false });
      setTimeout(() => { if (el) { el.focus(); el.setSelectionRange(pos + t.length, pos + t.length); } }, 20);
    },
    pickMention: (name) => {
      const mt = get().mention;
      if (!mt) return;
      const v = get().draft || '';
      const el = document.getElementById('composer') as HTMLTextAreaElement | null;
      const end = mt.at + 1 + mt.q.length;
      const ins = '@' + name + ' ';
      const next = v.slice(0, mt.at) + ins + v.slice(end);
      set({ draft: next, mention: null });
      setTimeout(() => { if (el) { el.focus(); el.setSelectionRange(mt.at + ins.length, mt.at + ins.length); } }, 20);
    },
    // 입력창은 바로 비우고, 보내지 못하면(입력창이 그대로 비어 있을 때) 되돌린다
    sendMsg: () => {
      const text = (get().draft || '').trim();
      if (!text) return;
      const ch = get().channel;
      set({ draft: '', mention: null, emojiOpen: false });
      setTimeout(() => { const el = document.getElementById('composer'); if (el) el.style.height = ''; }, 20);
      void get().post({ text: text, channelId: ch }).then((ok) => { if (!ok && !get().draft && get().channel === ch) set({ draft: text }); });
    },
    mutateMsg: (ch, id, parentId, fn) => {
      const messages = Object.assign({}, get().messages);
      messages[ch] = (messages[ch] || []).map((m) => {
        if (parentId) {
          if (m.id !== parentId) return m;
          return Object.assign({}, m, { replies: m.replies.map((r) => (r.id === id ? fn(r) : r)) });
        }
        return m.id === id ? (fn(m) as Message) : m;
      });
      set({ messages: messages });
    },
    // 서버가 react:update 로 돌려준 값으로 바뀐다
    toggleReact: (_ch, id, _parentId, emoji) => {
      set({ pickerFor: null });
      void sendChat('react:toggle', { messageId: id, emoji: emoji });
    },
    sendReply: () => {
      const text = (get().replyDraft || '').trim();
      const th = get().threadOf;
      if (!text || !th) return;
      set({ replyDraft: '' });
      void get().post({ text: text, channelId: th.ch, parentId: th.id }).then((ok) => { if (!ok && !get().replyDraft) set({ replyDraft: text }); });
    },
    createChannel: async () => {
      const st = get();
      const name = st.newChName.trim().replace(/\s+/g, '-');
      if (!name || st.channels.some((c) => c.name === name)) return;
      const desc = st.newChDesc.trim() || '새로 만든 채널';
      const r = await sendChat('channel:create', { courseId: opts.courseId, name: name, desc: desc, posting: st.newChPost });
      const c = r.channel as ChatChannelDto | undefined;
      if (!r.ok || !c) return;
      const cur = get();
      set({
        channels: cur.channels.some((x) => x.id === c.id) ? cur.channels : cur.channels.concat([toChannelState(c, selectPeople(cur))]),
        chModal: null, newChName: '', newChDesc: '', newChPost: 'all'
      });
      get().goChannel(c.id);
      get().showToast('#' + c.name + ' 채널을 만들었어요');
    },
    goChannel: (id) => {
      const st = get();
      const clear = (c: Channel) => (c.id === id && c.unread ? Object.assign({}, c, { unread: 0 }) : c);
      set({ tab: 'chat', channel: id, threadOf: null, pickerFor: null, visited: Object.assign({}, st.visited, { [id]: true }), channels: st.channels.map(clear), dms: st.dms.map(clear) });
      if (!st.chatLoaded[id]) void get().loadChannel(id);
    },
    // renderVals dmPeople[].pick — DM 을 연다(없으면 서버가 만든다)
    openDm: async (who) => {
      const r = await sendChat('dm:open', { courseId: opts.courseId, userId: who });
      const c = r.channel as ChatChannelDto | undefined;
      if (!r.ok || !c) return;
      const cur = get();
      set({ dms: cur.dms.some((d) => d.id === c.id) ? cur.dms : cur.dms.concat([toChannelState(c, selectPeople(cur))]), chModal: null, dmQuery: '' });
      get().goChannel(c.id);
    },
    // renderVals view().openFile — 첨부(서버 파일)는 내려받고, 아니면 자료에 있는 파일을 자료 탭에서 검색
    openMsgFile: (file, fileId) => {
      if (fileId) { void get().previewFile({ id: fileId, name: file }); return; }
      const known = get().uploads.concat(FILES).some((f) => f.name === file);
      if (known) set({ tab: 'files', q: file });
      else get().showToast('자료에서 ‘' + file + '’ 파일을 찾지 못했어요');
    },
    // renderVals onDraft — @ 멘션 감지 + 입력창 높이 자동 조절
    composerInput: (el) => {
      const v = el.value;
      const pos = typeof el.selectionStart === 'number' ? el.selectionStart : v.length;
      const mm = /(^|\s)@([^\s@]*)$/.exec(v.slice(0, pos));
      set({ draft: v, mention: mm ? { q: mm[2], at: pos - mm[2].length - 1, idx: 0 } : null });
      el.style.height = 'auto'; el.style.height = Math.min(140, el.scrollHeight) + 'px';
    },
    // renderVals onKey — 멘션 목록 이동/선택, Enter 전송
    composerKey: (e) => {
      if (isComposing(e)) return;
      const mt = get().mention;
      const mentionOpts = selectMentionOpts(get());
      if (mt && mentionOpts.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); set({ mention: Object.assign({}, mt, { idx: (mt.idx + 1) % mentionOpts.length }) }); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); set({ mention: Object.assign({}, mt, { idx: (mt.idx - 1 + mentionOpts.length) % mentionOpts.length }) }); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); get().pickMention(mentionOpts[Math.min(mt.idx, mentionOpts.length - 1)].name); return; }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); set({ mention: null }); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); get().sendMsg(); }
    },
    // renderVals onAttach
    // 첨부: 자료 API 로 올리고(강사·자료 권한 보조강사는 자료, 그 외는 제출 폴더 — 서버 기본값) 그 파일 id 를 보낸다
    attachFile: async (f) => {
      if (!f) return;
      if (f.size > get().maxUploadMb * 1024 * 1024) { get().showToast('파일당 최대 ' + get().maxUploadMb + ' MB까지 올릴 수 있어요'); return; }
      const ch = get().channel;
      const r = await sendFile(filesUrl(), f);
      const file = r.ok && r.data ? r.data.file : undefined;
      if (!file || !file.id) {
        get().showToast(r.status === 413 ? tooLargeToast(r, get().maxUploadMb) : '파일을 올리지 못했어요. 잠시 후 다시 시도해 주세요');
        return;
      }
      set({ uploads: [file].concat(get().uploads) });
      await get().post({ fileId: file.id, channelId: ch });
    },
  };
}
