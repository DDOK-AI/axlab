'use client';

// 원본 스레드(댓글) 패널 <aside class="thread">
import type { KeyboardEvent } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { isComposing } from '@/lib/course/data';
import type { Channel, Message } from '@/lib/course/types';
import Markdown from './Markdown';
import { MsgHead, Picker, Reacts, SendIcon, SmileIcon, useTogglePicker } from './parts';
import { msgView, type MsgVM, type ViewCtx } from './selectors';

// 스레드 맨 위의 원 메시지 (도구·선택창·내려받기 없음)
function ThreadRoot({ m }: { m: MsgVM }) {
  const openMsgFile = useCourse((s) => s.openMsgFile);
  return (
    <div className="msg">
      <div className={m.avCls} aria-hidden="true">{m.init}</div>
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <MsgHead m={m} />
        {m.hasText && <Markdown md={m.md} />}
        {m.isImage && (
          // eslint-disable-next-line @next/next/no-img-element
          <div className="fimg"><img src={m.fileUrl} alt={m.file} /></div>
        )}
        {m.hasFile && (
          <div className="fcard">
            <div className={m.ficonCls} aria-hidden="true">{m.fileKind}</div>
            <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <button type="button" className="link-btn fname" onClick={() => openMsgFile(m.file, m.fileId || undefined)}>{m.file}</button>
              <span className="muted" style={{ fontSize: 12 }}>{m.fileSub}</span>
            </div>
          </div>
        )}
        {m.hasReacts && <Reacts m={m} />}
      </div>
    </div>
  );
}

// 댓글 한 건
function ReplyItem({ m }: { m: MsgVM }) {
  const togglePicker = useTogglePicker();
  return (
    <div className={m.msgCls}>
      <div className={m.avCls} aria-hidden="true">{m.init}</div>
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <MsgHead m={m} />
        {m.hasText && <Markdown md={m.md} />}
        {m.hasReacts && <Reacts m={m} />}
      </div>
      <div className="msg-tools" role="group" aria-label="댓글 작업">
        <button type="button" className="tool-btn" onClick={() => togglePicker(m.key)} aria-label="반응 추가" title="반응 추가" aria-expanded={m.pickerOpen}>
          <SmileIcon />
        </button>
      </div>
      {m.pickerOpen && <Picker m={m} />}
    </div>
  );
}

export default function Thread({ thRoot, thCh, ctx }: { thRoot: Message; thCh: Channel | undefined; ctx: ViewCtx }) {
  const threadOf = useCourse((s) => s.threadOf);
  const replyDraft = useCourse((s) => s.replyDraft);
  const patch = useCourse((s) => s.patch);
  const sendReply = useCourse((s) => s.sendReply);

  const ch = threadOf ? threadOf.ch : '';
  const root = msgView(thRoot, ch, null, ctx);
  const replies = thRoot.replies.map((r) => msgView(r, ch, thRoot.id, ctx));
  const threadSub = thCh ? (thCh.id.indexOf('dm-') === 0 ? thCh.name : '#' + thCh.name) : '';
  const replyCountLabel = thRoot.replies.length ? '댓글 ' + thRoot.replies.length + '개' : '첫 댓글을 남겨 보세요';
  const cannotReply = !(replyDraft || '').trim();

  const closeThread = () => patch({ threadOf: null, pickerFor: null });
  const threadKey = (e: KeyboardEvent) => { if (e.key === 'Escape') patch({ threadOf: null, pickerFor: null }); };
  const onReplyKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); sendReply(); }
  };

  return (
    <aside className="thread" aria-label="스레드" onKeyDown={threadKey}>
      <div className="thread-head">
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3, minWidth: 0 }}>
          <strong style={{ fontSize: 15, fontWeight: 600 }}>스레드</strong>
          <span className="muted" style={{ fontSize: 12 }}>{threadSub}</span>
        </div>
        <button type="button" className="icon-btn" onClick={closeThread} aria-label="스레드 닫기">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 0' }} aria-live="polite">
        <ThreadRoot m={root} />
        <div className="thread-div">{replyCountLabel}</div>
        {replies.map((m) => <ReplyItem key={m.key} m={m} />)}
      </div>
      <div style={{ padding: '10px 16px 16px' }}>
        <div className="composer">
          <label htmlFor="reply-input" className="sr">댓글 입력</label>
          <input id="reply-input" type="text" autoComplete="off" placeholder="댓글 달기…" value={replyDraft} onChange={(e) => patch({ replyDraft: e.target.value })} onKeyDown={onReplyKey} />
          <button type="button" className="icon-btn send-btn" onClick={() => sendReply()} disabled={cannotReply} aria-label="댓글 보내기">
            <SendIcon />
          </button>
        </div>
      </div>
    </aside>
  );
}
