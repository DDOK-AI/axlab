'use client';

// 원본 .ch-list — 채널·다이렉트 메시지 목록
import { useCourse } from '@/lib/course/CourseStoreContext';
import { mkCh, type ChVM } from './selectors';

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
  );
}

export default function ChannelList() {
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  const channels = useCourse((s) => s.channels);
  const dms = useCourse((s) => s.dms);
  const channel = useCourse((s) => s.channel);
  const visited = useCourse((s) => s.visited);
  const patch = useCourse((s) => s.patch);
  const goChannel = useCourse((s) => s.goChannel);

  const chList: ChVM[] = channels.map((c) => mkCh(c, channel, visited));
  const dmList: ChVM[] = dms.map((c) => mkCh(c, channel, visited));
  const openNewChannel = () => patch({ chModal: 'channel', newChName: '', newChDesc: '', newChPost: 'all' });
  const openNewDm = () => patch({ chModal: 'dm', dmQuery: '' });

  return (
    <div className="ch-list" style={{ flex: '1 1 210px', maxHeight: '100%', overflow: 'auto', padding: '16px 10px', borderRight: '1px solid #E6E8EC', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <div className="sec-head">
          <p className="sec-label">채널</p>
          {isStaff && (
            <button type="button" className="add-btn" onClick={openNewChannel} aria-label="채널 만들기" title="채널 만들기">
              <PlusIcon />
            </button>
          )}
        </div>
        {chList.map((c) => (
          <button key={c.id} type="button" className={c.cls} onClick={() => goChannel(c.id)} aria-current={c.current}>
            <span aria-hidden="true" style={{ fontWeight: 400, opacity: 0.6 }}>#</span>{c.name}
            {c.isStaff && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="강사·보조강사만 작성" style={{ opacity: 0.55, flex: 'none' }}><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>}
            {c.hasUnread && <span className="count">{c.unread}</span>}
          </button>
        ))}
      </div>
      <div>
        <div className="sec-head">
          <p className="sec-label">다이렉트 메시지</p>
          <button type="button" className="add-btn" onClick={openNewDm} aria-label="새 다이렉트 메시지" title="새 다이렉트 메시지">
            <PlusIcon />
          </button>
        </div>
        {dmList.map((c) => (
          <button key={c.id} type="button" className={c.cls} onClick={() => goChannel(c.id)} aria-current={c.current}>
            <span className="dot" style={{ background: '#2E9A5E' }} aria-hidden="true"></span>{c.name}
            {c.hasUnread && <span className="count">{c.unread}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
