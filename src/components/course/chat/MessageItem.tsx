'use client';

// 원본 메시지 목록의 <sc-for list="{{msgs}}" as="m"> 한 건
import { useCourse } from '@/lib/course/CourseStoreContext';
import Markdown from './Markdown';
import { MsgHead, Picker, Reacts, SmileIcon, useTogglePicker } from './parts';
import type { MsgVM } from './selectors';

export default function MessageItem({ m }: { m: MsgVM }) {
  const patch = useCourse((s) => s.patch);
  const showToast = useCourse((s) => s.showToast);
  const openMsgFile = useCourse((s) => s.openMsgFile);
  const downloadFile = useCourse((s) => s.downloadFile);
  const togglePicker = useTogglePicker();
  const openThread = () => patch({ threadOf: { ch: m.ch, id: m.id }, pickerFor: null, replyDraft: '' });

  return (
    <div className={m.msgCls}>
      <div className={m.avCls} aria-hidden="true">{m.init}</div>
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <MsgHead m={m} />
        {m.hasText && <Markdown md={m.md} />}
        {m.isImage && (
          // eslint-disable-next-line @next/next/no-img-element
          <div className="fimg"><img src={m.fileUrl} alt={m.file} /><span className="muted" style={{ fontSize: 12 }}>{m.file} · {m.fileSize}</span></div>
        )}
        {m.hasFile && (
          <div className="fcard">
            <div className={m.ficonCls} aria-hidden="true">{m.fileKind}</div>
            <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <button type="button" className="link-btn fname" onClick={() => openMsgFile(m.file, m.fileId || undefined)}>{m.file}</button>
              <span className="muted" style={{ fontSize: 12 }}>{m.fileSub}</span>
            </div>
            <button type="button" className="icon-btn" style={{ width: 36, height: 36 }} onClick={() => (m.fileId ? downloadFile({ id: m.fileId, name: m.file }) : showToast(m.file + ' 내려받기를 시작했어요'))} aria-label={m.dlLabel} title="내려받기">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M4 20h16"></path></svg>
            </button>
          </div>
        )}
        {m.hasReacts && <Reacts m={m} withAdd />}
        {m.hasReplies && (
          <button type="button" className="thread-link" onClick={openThread}><span>{m.replyLabel}</span><span className="muted" style={{ fontWeight: 400 }}>{m.replyLast}</span></button>
        )}
      </div>
      <div className="msg-tools" role="group" aria-label="메시지 작업">
        <button type="button" className="tool-btn" onClick={() => togglePicker(m.key)} aria-label="반응 추가" title="반응 추가" aria-expanded={m.pickerOpen}>
          <SmileIcon />
        </button>
        <button type="button" className="tool-btn" onClick={openThread} aria-label="댓글 달기" title="댓글 달기">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path><path d="M8.5 10.5h7M8.5 13.5h4.5"></path></svg>
        </button>
      </div>
      {m.pickerOpen && <Picker m={m} />}
    </div>
  );
}
