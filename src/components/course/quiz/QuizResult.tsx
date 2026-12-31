'use client';

// 원본: Main.dc.html 817–891 (퀴즈 결과) + renderVals rItems·res
import type { CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { fmtDT, isAnswered, isCorrect, qMedia, quizInfo, retryLabel, retryReason } from '@/lib/course/data';
import type { QMedia } from '@/lib/course/types';
import { BackButton, QMediaView, typeLabel } from './parts';

interface ROpt { key: string; text: string; cls: string; isMine: boolean; showCorrect: boolean }
interface RItem {
  num: string; ok: boolean; prompt: string; m: QMedia; typeLabel: string;
  isMc: boolean; isSa: boolean; noAnswer: boolean; explain: string; showAnswer: boolean;
  resultLabel: string; pillCls: string; mine: string; mineStyle: CSSProperties; answer: string; opts: ROpt[];
}

export default function QuizResult() {
  const s = useCourse(useShallow((st) => ({
    quizzes: st.quizzes, quizId: st.quizId, results: st.results, attempts: st.attempts, graded: st.graded,
    previewAns: st.previewAns, preview: st.preview, rIndex: st.rIndex
  })));
  const patch = useCourse((st) => st.patch);
  const startQuiz = useCourse((st) => st.startQuiz);
  const backToList = useCourse((st) => st.backToList);

  const quiz = s.quizzes.find((z) => z.id === s.quizId) || s.quizzes[0];
  if (!quiz) return null;
  const rAns = (s.preview ? s.previewAns : s.results[quiz.id]) || {};
  const g = s.graded[quiz.id];
  const rk = quizInfo(quiz, s.results, s.attempts, s.graded);
  const rReveal = s.preview || rk.reveal;
  const rShowAns = s.preview || quiz.showAnswers;
  const rItems: RItem[] = quiz.questions.map((x, j) => {
    const v = rAns[x.id];
    // 실제 응시의 정오는 서버 채점 결과만 쓴다(수강생에게는 공개 전 정답이 없다). 미리 풀어보기는 화면에서 채점.
    const ok = s.preview ? isCorrect(x, v) : !!(g && g.correct && g.correct[x.id]);
    const hasAns = x.answer !== undefined;
    const has = isAnswered(x, v);
    const mineIdx = x.type === 'mc' && has ? (v as number) : -1;
    return {
      num: String(j + 1).padStart(2, '0'), ok: ok, prompt: x.prompt, m: qMedia(x),
      typeLabel: typeLabel(x.type),
      isMc: x.type === 'mc', isSa: x.type === 'sa', noAnswer: !has,
      explain: x.explain || '해설이 없는 문제예요.', showAnswer: rShowAns && hasAns,
      resultLabel: ok ? '정답' : '오답', pillCls: ok ? 'pill pill-ok' : 'pill pill-no',
      mine: has ? (x.type === 'mc' ? 'ABCD'[v as number] + '. ' + x.options[v as number] : String(v)) : '응답 없음',
      mineStyle: ok ? { color: '#1A6B3C' } : { color: '#A12D17' },
      answer: !hasAns ? '' : x.type === 'mc' ? 'ABCD'[x.answer] + '. ' + x.options[x.answer] : x.answer,
      opts: x.type === 'mc' ? x.options.map((t, k) => {
        const isAns = hasAns && k === x.answer;
        const isMine = k === mineIdx;
        const cls = 'r-opt' + (rShowAns && isAns ? ' is-ans' : (isMine ? (ok ? ' is-ans' : ' is-wrong') : ''));
        return { key: 'ABCD'[k], text: t, cls: cls, isMine: isMine, showCorrect: rShowAns && isAns };
      }) : []
    };
  });
  const rIdx = Math.min(s.rIndex || 0, Math.max(0, rItems.length - 1));
  const cur = rItems[rIdx];
  const hiddenText = quiz.reveal === 'after' ? '결과는 ' + fmtDT(quiz.end) + ' 응시 기간이 끝난 뒤 공개돼요.' : '이 퀴즈는 결과를 공개하지 않아요.';
  const retryOff = !(s.preview || rk.canTry);
  const retryNote = retryReason(quiz, rk);
  const retryLbl = s.preview ? '다시 풀어보기' : retryLabel(quiz, rk);
  const isFirst = rIdx <= 0;
  const isLast = rIdx >= rItems.length - 1;

  return (
    <div style={{ padding: '24px 20px 56px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 940, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div>
          <BackButton onClick={backToList} />
        </div>

        {!rReveal && (
          <div className="empty">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#5A606C" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>
            <strong style={{ fontSize: 15, fontWeight: 600 }}>{quiz.title} · 채점 결과가 아직 공개되지 않았어요</strong>
            <span className="muted" style={{ fontSize: 13 }}>{hiddenText}</span>
          </div>
        )}

        {rReveal && (
          <div className="res-layout">
            <aside className="res-nav" aria-label="문제 목록">
              <strong style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>{quiz.title}</strong>
              <div className="res-list" role="group" aria-label="문제 이동">
                {rItems.map((it, j) => (
                  <button key={j} type="button" className={'res-q' + (it.ok ? ' r-ok' : ' r-no') + (j === rIdx ? ' is-cur' : '')} onClick={() => patch({ rIndex: j })} aria-label={(j + 1) + '번 문제 · ' + (it.ok ? '정답' : '오답')} aria-current={j === rIdx ? 'step' : undefined}>{it.num}</button>
                ))}
              </div>
            </aside>

            <div style={{ flex: '999 1 440px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {cur && (
                <section className="card" style={{ padding: 28, display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong className="mono" style={{ fontSize: 14 }}>Q{cur.num}</strong>
                    <span className="pill">{cur.typeLabel}</span>
                    <span className={cur.pillCls}>{cur.resultLabel}</span>
                  </div>
                  <h3 style={{ margin: 0, fontSize: 19, lineHeight: 1.55, fontWeight: 600 }}>{cur.prompt}</h3>
                  <QMediaView m={cur.m} />

                  {cur.isMc && (
                    <>
                      <ul className="opt-list">
                        {cur.opts.map((o) => (
                          <li key={o.key} className={o.cls}>
                            <span className="opt-key">{o.key}</span>
                            <span className="mono">{o.text}</span>
                            <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                              {o.isMine && <span className="pill" style={{ height: 20, fontSize: 11 }}>내 답</span>}
                              {o.showCorrect && <span className="pill pill-ok" style={{ height: 20, fontSize: 11 }}>정답</span>}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {cur.noAnswer && <span className="muted" style={{ fontSize: 13 }}>응답하지 않은 문제예요.</span>}
                    </>
                  )}
                  {cur.isSa && (
                    <div style={{ display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr)', gap: '8px 12px', fontSize: 14 }}>
                      <span className="muted">내 답</span><span className="mono" style={cur.mineStyle}>{cur.mine}</span>
                      {cur.showAnswer && <><span className="muted">정답</span><span className="mono" style={{ fontWeight: 600 }}>{cur.answer}</span></>}
                    </div>
                  )}
                  {cur.showAnswer && (
                    <div style={{ padding: '14px 16px', borderRadius: 10, background: '#F6F7F9', fontSize: 14, lineHeight: 1.6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <strong style={{ fontSize: 13 }}>해설</strong>
                      <span style={{ color: '#3A404C' }}>{cur.explain}</span>
                    </div>
                  )}
                </section>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <button type="button" className="btn" onClick={() => patch({ rIndex: Math.max(0, rIdx - 1) })} disabled={isFirst}>이전 문제</button>
                <button type="button" className="btn" onClick={() => patch({ rIndex: Math.min(rItems.length - 1, rIdx + 1) })} disabled={isLast}>다음 문제</button>
              </div>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 12, borderTop: '1px solid #E6E8EC' }}>
          <button type="button" className="btn btn-primary tip" data-tip={retryNote} aria-label={retryNote} onClick={() => startQuiz(quiz.id, s.preview)} disabled={retryOff}>{retryLbl}</button>
        </div>
      </div>
    </div>
  );
}
