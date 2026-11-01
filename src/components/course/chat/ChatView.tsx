'use client';

// 원본: design/source/Main.dc.html 1108–1359 (메시지) + renderVals 메시지 구간
import { useCourse } from '@/lib/course/CourseStoreContext';
import ChannelList from './ChannelList';
import Composer from './Composer';
import MessageList from './MessageList';
import Thread from './Thread';
import { useViewCtx } from './hooks';
import { msgView } from './selectors';

export default function ChatView() {
  const channels = useCourse((s) => s.channels);
  const dms = useCourse((s) => s.dms);
  const channel = useCourse((s) => s.channel);
  const messages = useCourse((s) => s.messages);
  const threadOf = useCourse((s) => s.threadOf);
  const canPostStaff = useCourse((s) => s.chatCanPostStaff);
  const ctx = useViewCtx();

  const allCh = channels.concat(dms);
  // 원본은 curCh가 없으면 예외가 난다 — 빈 채널로 그린다
  const curCh = allCh.find((c) => c.id === channel) || { id: channel, name: '', desc: '', unread: 0 };
  const isDm = dms.some((d) => d.id === channel);
  const msgs = (messages[channel] || []).map((m) => msgView(m, channel, null, ctx));
  const thRoot = threadOf ? (messages[threadOf.ch] || []).find((m) => m.id === threadOf.id) : null;
  const thCh = threadOf ? allCh.find((c) => c.id === threadOf.ch) : undefined;

  const chTitle = isDm ? curCh.name : '# ' + curCh.name;
  const chStaff = curCh.posting === 'staff';
  // 공지 채널: 강사·공지 권한 보조강사만 새 글(서버가 정한 값)
  const readOnly = curCh.posting === 'staff' && !canPostStaff;
  const canPost = curCh.posting !== 'staff' || canPostStaff;
  const composerHint = isDm ? curCh.name + '에게 메시지 보내기' : '#' + curCh.name + '에 메시지 보내기';

  return (
    <div className="chat-wrap" style={{ height: '100%', display: 'flex', flexWrap: 'wrap', background: '#FFFFFF' }}>
      <ChannelList />

      <div style={{ flex: '999 1 420px', minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
        <div style={{ minHeight: 52, padding: '6px 20px', borderBottom: '1px solid #E6E8EC', display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ fontSize: 15, fontWeight: 600 }}>{chTitle}</strong>
          {chStaff && <span className="pill">강사·보조강사만 작성</span>}
          <span style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} className="muted">{curCh.desc}</span>
        </div>
        <MessageList msgs={msgs} />
        {readOnly && (
          <div style={{ padding: '10px 16px 16px' }}>
            <div className="readonly" role="note">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>
              이 채널은 강사·보조강사만 글을 쓸 수 있어요. 반응과 댓글은 남길 수 있어요.
            </div>
          </div>
        )}
        {canPost && <Composer composerHint={composerHint} />}
      </div>

      {/* 스레드(댓글) 패널 */}
      {thRoot && <Thread thRoot={thRoot} thCh={thCh} ctx={ctx} />}
    </div>
  );
}
