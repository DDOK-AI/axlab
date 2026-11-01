'use client';

// 원본: Main.dc.html AI 튜터 플로팅 (1913–1974행) + renderVals fab
import { Fragment, useMemo, type ChangeEvent, type KeyboardEvent } from 'react';
import { TUTOR_SUGGEST, isComposing } from '@/lib/course/data';
import { selectTabEff } from '@/lib/course/store';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { findSession, tutorMsgViews } from './selectors';

const SPARK_D1 = 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z';
const SPARK_D2 = 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z';

export default function TutorFab() {
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  const me = useCourse((s) => s.me);
  const tutorOn = useCourse((s) => s.features.tutor);
  const tabEff = useCourse(selectTabEff);
  const quizView = useCourse((s) => s.quizView);
  const fabOpen = useCourse((s) => s.fabOpen);
  const tutorSessions = useCourse((s) => s.tutorSessions);
  const tutorActive = useCourse((s) => s.tutorActive);
  const tutorDraft = useCourse((s) => s.tutorDraft);
  const tutorTyping = useCourse((s) => s.tutorTyping);
  const newTutor = useCourse((s) => s.newTutor);
  const sendTutorAction = useCourse((s) => s.sendTutor);
  const openFab = useCourse((s) => s.openFab);
  const patch = useCourse((s) => s.patch);

  const tSess = findSession(tutorSessions, tutorActive);
  const tutorMsgs = useMemo(() => tutorMsgViews(tSess, me), [tSess, me]);

  const show = !isStaff && !!tutorOn && tabEff !== 'tutor' && !(tabEff === 'quiz' && quizView === 'take');
  if (!show) return null;

  const fab = {
    isOpen: !!fabOpen, closed: !fabOpen,
    cls: 'fab tip' + (tabEff === 'chat' ? ' is-raised' : ''),
    title: tSess && tSess.msgs.length ? tSess.title : 'AI 튜터',
    open: openFab,
    // 스토어로 올릴 후보: closeFab, expandFab
    close: () => patch({ fabOpen: false }),
    expand: () => patch({ fabOpen: false, tab: 'tutor' })
  };
  const tutorEmpty = !tSess || tSess.msgs.length === 0;
  const tutorSuggest = TUTOR_SUGGEST.map((q) => ({ text: q, ask: () => sendTutorAction(q) }));
  const cannotSendTutor = !tutorDraft.trim() || tutorTyping;
  const sendTutor = () => sendTutorAction();
  const onTutorDraft = (e: ChangeEvent<HTMLInputElement>) => patch({ tutorDraft: e.target.value });
  const onTutorKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); sendTutorAction(); }
  };

  return (
    <>
      {fab.closed && (
        <button type="button" className={fab.cls} data-tip="AI 튜터" onClick={fab.open} aria-label="AI 튜터 열기"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={SPARK_D1}></path><path d={SPARK_D2}></path></svg></button>
      )}
      {fab.isOpen && (
        <section className="fab-panel" role="dialog" aria-label="AI 튜터">
          <div className="fab-head">
            <strong style={{ fontSize: 14, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fab.title}</strong>
            <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={newTutor} aria-label="새 대화" title="새 대화">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
            </button>
            <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={fab.expand} aria-label="크게 보기" title="크게 보기">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"></path></svg>
            </button>
            <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={fab.close} aria-label="닫기" title="닫기">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
            </button>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column-reverse' }}>
            <div style={{ padding: '8px 0' }} aria-live="polite">
              {tutorEmpty && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 16 }}>
                  {tutorSuggest.map((q) => (
                    <button type="button" key={q.text} className="chip-btn" style={{ alignSelf: 'flex-start' }} onClick={q.ask}>{q.text}</button>
                  ))}
                </div>
              )}
              {tutorMsgs.map((m, i) => (
                <div className="msg" style={{ padding: '6px 14px' }} key={i}>
                  <div className={m.avCls} aria-hidden="true">
                    {m.isAi && <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={SPARK_D1}></path><path d={SPARK_D2}></path></svg>}
                    {m.isUser && m.init}
                  </div>
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 12 }} className="muted">{m.name} · {m.time}</span>
                    {m.parts.map((pt, j) => (
                      <Fragment key={j}>
                        {pt.isText && <p className="msg-text" style={{ fontSize: 14 }}>{pt.text}</p>}
                        {pt.isCode && <pre className="code-blk mono">{pt.text}</pre>}
                      </Fragment>
                    ))}
                  </div>
                </div>
              ))}
              {tutorTyping && (
                <div className="msg" style={{ padding: '6px 14px' }}>
                  <div className="av av-ai" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={SPARK_D1}></path><path d={SPARK_D2}></path></svg></div>
                  <div className="typing" role="status" aria-label="답변 작성 중"><span></span><span></span><span></span></div>
                </div>
              )}
            </div>
          </div>
          <div style={{ padding: '8px 12px 12px', borderTop: '1px solid #F1F2F5' }}>
            <div className="composer">
              <input id="fab-input" type="text" autoComplete="off" placeholder="질문하기" aria-label="AI 튜터에게 질문" value={tutorDraft} onChange={onTutorDraft} onKeyDown={onTutorKey} />
              <button type="button" className="icon-btn send-btn" onClick={sendTutor} disabled={cannotSendTutor} aria-label="질문 보내기">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"></path></svg>
              </button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
