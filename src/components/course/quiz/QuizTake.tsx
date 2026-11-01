'use client';

// 원본: Main.dc.html 727–815 (퀴즈 응시) + renderVals take
import { useShallow } from 'zustand/react/shallow';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { durText, fmtDT, isAnswered, limitOf, mmss, qMedia } from '@/lib/course/data';
import { BackButton, QMediaView, typeLabel } from './parts';

export default function QuizTake() {
  const s = useCourse(useShallow((st) => ({
    quizzes: st.quizzes, quizId: st.quizId, draftAns: st.draftAns, qIndex: st.qIndex,
    takeStart: st.takeStart, now: st.now, preview: st.preview
  })));
  const goQ = useCourse((st) => st.goQ);
  const setAnswer = useCourse((st) => st.setAnswer);
  const trySubmit = useCourse((st) => st.trySubmit);
  const takeKey = useCourse((st) => st.takeKey);
  const backToList = useCourse((st) => st.backToList);

  const quiz = s.quizzes.find((z) => z.id === s.quizId) || s.quizzes[0];
  if (!quiz) return null;
  const ans = s.draftAns[quiz.id] || {};
  const total = quiz.questions.length;
  const qi = Math.min(s.qIndex, Math.max(0, total - 1));
  const q = quiz.questions[qi];
  const answeredN = quiz.questions.filter((x) => isAnswered(x, ans[x.id])).length;
  const limSec = limitOf(quiz) * 60;
  const elapsed = s.takeStart ? Math.max(0, Math.floor(((s.now || s.takeStart) - s.takeStart) / 1000)) : 0;
  const remain = limSec ? Math.max(0, limSec - elapsed) : 0;

  const timeText = limSec ? mmss(remain) : mmss(elapsed);
  const timerCls = limSec && remain <= 60 ? 'timer is-low' : 'timer';
  const timerAria = limSec ? '남은 시간 ' + durText(remain) : '경과 시간 ' + durText(elapsed);
  const timerTitle = limSec ? '제한 시간 ' + limitOf(quiz) + '분 · 끝나면 자동 제출돼요' : '제한 시간 없음';
  const sub = s.preview ? '미리보기 · 결과는 저장되지 않아요' : '응시 마감 ' + fmtDT(quiz.end);
  const isFirst = qi === 0;
  const isLast = qi === total - 1;
  const notLast = qi < total - 1;
  const m = q ? qMedia(q) : null;
  const inputId = q ? 'sa-' + quiz.id + '-' + q.id : '';

  return (
    <div style={{ padding: '24px 20px 56px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 720, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <BackButton onClick={backToList} />
        </div>
        <div className="take-head">
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span className="muted" style={{ fontSize: 12 }}>{sub}</span>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, lineHeight: 1.35 }}>{quiz.title}</h2>
          </div>
          <div className={timerCls} role="timer" aria-label={timerAria} title={timerTitle}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"></circle><path d="M12 9v4l2.5 2.5M9.5 2.5h5"></path></svg>
            <span className="mono" aria-hidden="true">{timeText}</span>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, fontSize: 13 }}>
            <span>문제 <strong>{qi + 1}</strong> <span className="muted">/ {total}</span></span>
            <span className="muted">{answeredN + '개 응답'}</span>
          </div>
          <div className="bar" aria-hidden="true"><div style={{ height: '100%', width: Math.round(((qi + 1) / total) * 100) + '%', background: '#16181D', transition: 'width .2s' }}></div></div>
        </div>

        {q && m && (
          <section className="card" style={{ padding: 28, display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>Q{qi + 1}</strong>
              <span className="pill">{typeLabel(q.type)}</span>
            </div>
            <h3 style={{ margin: 0, fontSize: 19, lineHeight: 1.55, fontWeight: 600 }}>{q.prompt}</h3>
            <QMediaView m={m} />
            {q.type === 'mc' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {q.options.map((t, j) => {
                  const picked = ans[q.id] === j;
                  return (
                    <button key={j} type="button" className={picked ? 'opt is-picked' : 'opt'} onClick={() => setAnswer(q.id, j)} aria-pressed={picked}>
                      <span className="opt-key">{'ABCD'[j]}</span>
                      <span className="mono" style={{ fontSize: 14 }}>{t}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {q.type === 'sa' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor={inputId} style={{ fontSize: 13, fontWeight: 500 }} className="muted">답 입력</label>
                <input id={inputId} className="field mono" type="text" autoComplete="off" placeholder="정답을 입력하세요" value={String(ans[q.id] || '')} onChange={(e) => setAnswer(q.id, e.target.value)} onKeyDown={takeKey} style={{ minHeight: 48, fontSize: 15 }} />
              </div>
            )}
          </section>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div role="group" aria-label="문제 이동" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {quiz.questions.map((x, j) => {
              const done = isAnswered(x, ans[x.id]);
              return (
                <button key={x.id} type="button" className={'qdot' + (done ? ' is-done' : '') + (j === qi ? ' is-cur' : '')} onClick={() => goQ(j)} aria-label={(j + 1) + '번 문제' + (done ? ', 응답함' : '')} aria-current={j === qi ? 'step' : undefined}>{j + 1}</button>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => goQ(Math.max(0, qi - 1))} disabled={isFirst}>이전</button>
            {notLast && (
              <button type="button" className="btn btn-primary" onClick={() => goQ(Math.min(total - 1, qi + 1))}>다음</button>
            )}
            {isLast && (
              <button type="button" className="btn btn-primary" onClick={trySubmit}>제출하기</button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
