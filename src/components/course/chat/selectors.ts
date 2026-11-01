// 소통(메시지) 화면 표시값 계산 — 원본 renderVals()의 mkCh / dmPeople / view 그대로
import { FILES, ME_ID, escapeRe, kindOf, mdBlocks } from '@/lib/course/data';
import type { Channel, MdBlock, Message, MessageBase, Person, PersonId } from '@/lib/course/types';
import type { UploadItem } from '@/lib/course/store';

// ----- 채널·DM 목록 (renderVals mkCh) -----
export interface ChVM {
  id: string;
  name: string;
  unread: number;
  hasUnread: boolean;
  cls: string;
  isStaff: boolean;
  current: 'page' | undefined;
}
export function mkCh(c: Channel, channel: string, visited: Record<string, boolean>): ChVM {
  const unread = visited[c.id] ? 0 : c.unread;
  let cls = 'ch';
  if (channel === c.id) cls += ' is-active';
  else if (unread) cls += ' is-unread';
  return { id: c.id, name: c.name, unread: unread, hasUnread: unread > 0, cls: cls, isStaff: c.posting === 'staff', current: channel === c.id ? 'page' : undefined };
}

// ----- 새 DM 후보 (renderVals dmPeople) -----
export interface DmPersonVM {
  who: PersonId;
  name: string;
  init: string;
  sub: string;
  avCls: string;
}
// 원본은 예시 MEMBERS — 이제는 나를 뺀 사람 목록(보조강사·교육생)에서 고른다
export function dmPeopleOf(people: Record<PersonId, Person>, dms: Channel[], dmQuery: string): DmPersonVM[] {
  const dmTaken = dms.map((d) => d.who || '');
  const dq = dmQuery.trim();
  return Object.keys(people)
    .filter((k) => k !== ME_ID && dmTaken.indexOf(k) < 0)
    .filter((k) => !dq || people[k].name.indexOf(dq) >= 0)
    .map((k) => ({ who: k, name: people[k].name, init: people[k].init, sub: people[k].role || '학습자', avCls: 'av av-' + people[k].av }));
}

// ----- 메시지 한 건 (renderVals view) -----
export interface ReactVM {
  emoji: string;
  count: number;
  mine: boolean;
  cls: string;
  label: string;
}
export interface MsgVM {
  id: string;
  /** pickerFor 키: 댓글이면 'parentId/id' */
  key: string;
  ch: string;
  parentId: string | null;
  name: string;
  init: string;
  role: string;
  hasRole: boolean;
  avCls: string;
  time: string;
  hasText: boolean;
  md: MdBlock[];
  file: string;
  /** 서버 첨부 파일 id(없으면 '') */
  fileId: string;
  fileUrl: string;
  fileSize: string;
  isImage: boolean;
  hasFile: boolean;
  fileKind: string;
  ficonCls: string;
  fileSub: string;
  dlLabel: string;
  reacts: ReactVM[];
  hasReacts: boolean;
  pickerOpen: boolean;
  msgCls: string;
  hasReplies: boolean;
  replyLabel: string;
  replyLast: string;
}
export interface ViewCtx {
  myId: PersonId;
  isStaff: boolean;
  me: Person;
  people: Record<PersonId, Person>;
  /** 멘션 강조용 이름 목록 */
  names: string[];
  pickerFor: string | null;
  uploads: UploadItem[];
}
export function msgView(m: MessageBase & { replies?: Message['replies'] }, ch: string, parentId: string | null, x: ViewCtx): MsgVM {
  // 목록에서 빠진 사람(내보낸 교육생 등)의 메시지
  const p: Person = x.people[m.who] || { name: '(알 수 없음)', role: '', init: '?', av: 's' };
  const key = (parentId ? parentId + '/' : '') + m.id;
  const reacts = Object.keys(m.reactions || {}).map((e): ReactVM => {
    const l = m.reactions[e];
    const mine = l.indexOf(x.myId) >= 0;
    return {
      emoji: e, count: l.length, mine: mine,
      cls: mine ? 'react is-mine' : 'react',
      label: e + ' 반응 ' + l.length + '명' + (mine ? ', 내 반응 취소' : ', 나도 남기기')
    };
  });
  const fk = m.file ? kindOf(m.file) : '';
  const allFileList: { name: string; size: string }[] = [...x.uploads, ...FILES];
  const known = m.file ? allFileList.find((f) => f.name === m.file) : null;
  const size = m.fileSize || (known ? known.size : '');
  const replies = m.replies || [];
  return {
    id: m.id, key: key, ch: ch, parentId: parentId,
    name: p.name, init: p.init, role: p.role, hasRole: !!p.role,
    avCls: 'av av-' + p.av, time: m.time, hasText: !!m.text, md: mdBlocks(m.text || '', x.names),
    file: m.file || '', fileId: m.fileId || '', fileUrl: m.fileUrl || '', fileSize: size,
    isImage: !!m.fileUrl, hasFile: !!m.file && !m.fileUrl,
    fileKind: fk, ficonCls: 'ficon ficon-' + fk, fileSub: fk + (size ? ' · ' + size : ''),
    dlLabel: (m.file || '') + ' 내려받기',
    reacts: reacts, hasReacts: reacts.length > 0,
    pickerOpen: x.pickerFor === key,
    msgCls: 'msg' + (x.pickerFor === key ? ' is-open' : '') + (m.who !== x.myId && new RegExp('@' + escapeRe(x.me.name) + '(?![가-힣A-Za-z0-9])').test(m.text || '') ? ' is-mention' : ''),
    hasReplies: !parentId && replies.length > 0,
    replyLabel: '댓글 ' + replies.length + '개',
    replyLast: replies.length ? '마지막 댓글 ' + replies[replies.length - 1].time : ''
  };
}
