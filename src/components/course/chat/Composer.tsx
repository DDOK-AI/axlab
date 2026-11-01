'use client';

// 원본 메시지 입력창 — @멘션 목록, 이모지 창, 파일 첨부, 자동 높이 textarea
import { useMemo, type ChangeEvent, type MouseEvent } from 'react';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import { EMOJIS, mentionOptions } from '@/lib/course/data';
import { selectPeople } from '@/lib/course/store';
import { SendIcon } from './parts';

export default function Composer({ composerHint }: { composerHint: string }) {
  const store = useCourseStore();
  const draft = useCourse((s) => s.draft);
  const mention = useCourse((s) => s.mention);
  const emojiOpen = useCourse((s) => !!s.emojiOpen);
  const myId = useCourse((s) => s.myId)();
  const people = useCourse(selectPeople);
  const patch = useCourse((s) => s.patch);
  const pickMention = useCourse((s) => s.pickMention);
  const insertText = useCourse((s) => s.insertText);
  const composerInput = useCourse((s) => s.composerInput);
  const composerKey = useCourse((s) => s.composerKey);
  const attachFile = useCourse((s) => s.attachFile);
  const sendMsg = useCourse((s) => s.sendMsg);

  // renderVals mentionOpts / mention
  const mentionOpts = useMemo(() => mentionOptions(mention, myId, people), [mention, myId, people]);
  const mentionOpen = !!mention && mentionOpts.length > 0;
  const curIdx = mention ? mention.idx : 0;
  const cannotSend = !(draft || '').trim();

  const onComposerBlur = () => setTimeout(() => patch({ mention: null }), 120);
  const toggleEmoji = () => patch({ emojiOpen: !store.getState().emojiOpen, mention: null });
  const onAttach = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files && e.target.files[0];
    attachFile(f);
    e.target.value = '';
  };

  return (
    <div style={{ padding: '10px 16px 16px' }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'flex-end', gap: 6, border: '1px solid #DCDFE5', borderRadius: 10, padding: '4px 4px 4px 4px', background: '#FFFFFF' }}>
        {mentionOpen && (
          <div className="mention-pop" role="listbox" aria-label="멘션할 사람">
            {mentionOpts.map((o, i) => (
              <button key={o.who} type="button" className={'mention-opt' + (i === curIdx ? ' is-cur' : '')} role="option" aria-selected={i === curIdx} onMouseDown={(e: MouseEvent) => { e.preventDefault(); pickMention(o.name); }}>
                <span className={'av av-' + o.av} aria-hidden="true" style={{ width: 24, height: 24, fontSize: 11 }}>{o.init}</span>
                <span>{o.name}</span><span className="muted" style={{ fontSize: 12, marginLeft: 'auto' }}>{o.role}</span>
              </button>
            ))}
          </div>
        )}
        {emojiOpen && (
          <div className="emoji-pop" role="group" aria-label="이모지 넣기">
            {EMOJIS.map((em) => <button key={em} type="button" className="pick" onMouseDown={(e: MouseEvent) => { e.preventDefault(); insertText(em); }} aria-label={em + ' 넣기'}>{em}</button>)}
          </div>
        )}
        <label htmlFor="chat-file" className="icon-btn" title="파일 첨부" style={{ cursor: 'pointer' }}>
          <span className="sr">파일 첨부</span>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"></path></svg>
        </label>
        <input id="chat-file" type="file" className="sr" onChange={onAttach} />
        <label htmlFor="composer" className="sr">메시지 입력</label>
        <textarea id="composer" className="composer-ta" rows={1} autoComplete="off" placeholder={composerHint} value={draft} onChange={(e) => composerInput(e.target)} onKeyDown={composerKey} onBlur={onComposerBlur}></textarea>
        <button type="button" className="icon-btn emoji-btn" onClick={toggleEmoji} aria-label="이모지" title="이모지" aria-expanded={emojiOpen}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"></path><path d="M9 9.5h.01M15 9.5h.01"></path></svg>
        </button>
        <button type="button" className="icon-btn send-btn" onClick={() => sendMsg()} disabled={cannotSend} aria-label="보내기" style={{ width: 36, height: 36 }}>
          <SendIcon />
        </button>
      </div>
    </div>
  );
}
