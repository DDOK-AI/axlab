'use client';

// 원본: Main.dc.html AI 튜터 (1829–1911행) + renderVals tutorGroups/tutorMsgs/tutor*
import { Fragment, useMemo, type ChangeEvent, type KeyboardEvent } from 'react';
import { TUTOR_SUGGEST, isComposing } from '@/lib/course/data';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { findSession, tutorMsgViews } from './selectors';

const SPARK_D1 = 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z';
const SPARK_D2 = 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z';

export default function TutorView() {
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  const me = useCourse((s) => s.me);
  const tutorSessions = useCourse((s) => s.tutorSessions);
  const tutorActive = useCourse((s) => s.tutorActive);
  const tutorDraft = useCourse((s) => s.tutorDraft);
  const tutorTyping = useCourse((s) => s.tutorTyping);
  const newTutor = useCourse((s) => s.newTutor);
  const sendTutorAction = useCourse((s) => s.sendTutor);
  const patch = useCourse((s) => s.patch);

  const tSess = findSession(tutorSessions, tutorActive);
  const tutorGroups = ['오늘', '어제', '이전'].map((g) => ({
    label: g,
    items: tutorSessions.filter((x) => x.group === g).map((x) => ({
      id: x.id, title: x.title, time: x.time,
      cls: x.id === tutorActive ? 'tsess is-active' : 'tsess',
      current: x.id === tutorActive ? ('page' as const) : undefined,
      // 스토어로 올릴 후보: selectTutor
      go: () => patch({ tutorActive: x.id })
    }))
  })).filter((g) => g.items.length > 0);
  const tutorMsgs = useMemo(() => tutorMsgViews(tSess, me), [tSess, me]);
  const tutorTitle = tSess ? tSess.title : '새 대화';
  const tutorEmpty = !tSess || tSess.msgs.length === 0;
  const tutorNote = isStaff ? 'AI 답변은 틀릴 수 있어요. 학습자에게 안내하기 전에 내용을 확인해 주세요.' : 'AI 답변은 틀릴 수 있어요. 중요한 내용은 강사에게 확인해 주세요. 대화 기록은 강사도 볼 수 있어요.';
  const tutorSuggest = TUTOR_SUGGEST.map((q) => ({ text: q, ask: () => sendTutorAction(q) }));
  const cannotSendTutor = !tutorDraft.trim() || tutorTyping;
  const sendTutor = () => sendTutorAction();
  const onTutorDraft = (e: ChangeEvent<HTMLInputElement>) => patch({ tutorDraft: e.target.value });
  const onTutorKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); sendTutorAction(); }
  };

  return (
    <div className="chat-wrap" style={{ height: '100%', display: 'flex', flexWrap: 'wrap', background: '#FFFFFF' }}>
      <div className="ch-list" style={{ flex: '1 1 240px', maxHeight: '100%', overflow: 'auto', padding: '14px 10px', borderRight: '1px solid #E6E8EC', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <button type="button" className="btn" style={{ width: '100%', minHeight: 40 }} onClick={newTutor}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
          새 대화
        </button>
        {tutorGroups.map((g) => (
          <div key={g.label} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <p className="sec-label">{g.label}</p>
            {g.items.map((it) => (
              <button type="button" key={it.id} className={it.cls} onClick={it.go} aria-current={it.current}>
                <span className="tsess-title">{it.title}</span>
                <span className="muted" style={{ fontSize: 12 }}>{it.time}</span>
              </button>
            ))}
          </div>
        ))}
      </div>

      <div style={{ flex: '999 1 420px', minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
        <div style={{ minHeight: 52, padding: '6px 20px', borderBottom: '1px solid #E6E8EC', display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tutorTitle}</strong>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column-reverse' }}>
          <div style={{ padding: '12px 0' }} aria-live="polite">
            {tutorEmpty && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '48px 20px', textAlign: 'center' }}>
                <div className="av av-ai" style={{ width: 48, height: 48, borderRadius: 12 }} aria-hidden="true">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={SPARK_D1}></path><path d={SPARK_D2}></path></svg>
                </div>
                <strong style={{ fontSize: 18, fontWeight: 700 }}>무엇이든 물어보세요</strong>
                <div className="suggest">
                  {tutorSuggest.map((q) => (
                    <button type="button" key={q.text} className="chip-btn" onClick={q.ask}>{q.text}</button>
                  ))}
                </div>
              </div>
            )}
            {tutorMsgs.map((m, i) => (
              <div className="msg" key={i}>
                <div className={m.avCls} aria-hidden="true">
                  {m.isAi && <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={SPARK_D1}></path><path d={SPARK_D2}></path></svg>}
                  {m.isUser && m.init}
                </div>
                <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 14, fontWeight: 600 }}>{m.name}</strong>
                    <span style={{ fontSize: 12 }} className="muted">{m.time}</span>
                  </div>
                  {m.parts.map((p, j) => (
                    <Fragment key={j}>
                      {p.isText && <p className="msg-text">{p.text}</p>}
                      {p.isCode && <pre className="code-blk mono">{p.text}</pre>}
                    </Fragment>
                  ))}
                </div>
              </div>
            ))}
            {tutorTyping && (
              <div className="msg">
                <div className="av av-ai" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={SPARK_D1}></path></svg></div>
                <div className="typing" role="status" aria-label="AI 튜터가 답변을 작성하고 있어요"><span></span><span></span><span></span></div>
              </div>
            )}
          </div>
        </div>
        <div style={{ padding: '10px 16px 12px' }}>
          <div className="composer">
            <label htmlFor="tutor-input" className="sr">AI 튜터에게 질문</label>
            <input id="tutor-input" type="text" autoComplete="off" placeholder="궁금한 점을 물어보세요" value={tutorDraft} onChange={onTutorDraft} onKeyDown={onTutorKey} />
            <button type="button" className="icon-btn send-btn" onClick={sendTutor} disabled={cannotSendTutor} aria-label="질문 보내기">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"></path></svg>
            </button>
          </div>
          <p className="muted" style={{ margin: '6px 2px 0', fontSize: 12, textAlign: 'center' }}>{tutorNote}</p>
        </div>
      </div>
    </div>
  );
}
