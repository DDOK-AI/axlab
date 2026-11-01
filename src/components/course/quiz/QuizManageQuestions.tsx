'use client';

// 원본: Main.dc.html 943–1007 (퀴즈 관리 · 문제 목록) + renderVals ed.questions
import { useCourse } from '@/lib/course/CourseStoreContext';
import { qMedia } from '@/lib/course/data';
import type { Quiz } from '@/lib/course/types';
import { PencilIcon, PlusIcon, TrashIcon, typeLabel } from './parts';

export default function QuizManageQuestions({ quiz: ez, count }: { quiz: Quiz; count: string }) {
  const startQuiz = useCourse((st) => st.startQuiz);
  const openQEdit = useCourse((st) => st.openQEdit);
  const askThen = useCourse((st) => st.askThen);
  const deleteQ = useCourse((st) => st.deleteQ);

  const noQuestions = ez.questions.length === 0;
  const addQ = () => openQEdit(-1);

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>문제 <span className="muted" style={{ fontWeight: 500 }}>{count}</span></h3>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={() => startQuiz(ez.id, true)} disabled={noQuestions}>미리 풀어보기</button>
          <button type="button" className="btn btn-primary" onClick={addQ}>
            <PlusIcon />
            문제 추가
          </button>
        </div>
      </div>

      {noQuestions && (
        <div className="empty">
          <strong style={{ fontSize: 15, fontWeight: 600 }}>아직 문제가 없어요</strong>
          <span className="muted" style={{ fontSize: 13 }}>문제를 추가한 뒤 학습자에게 공개하면 응시할 수 있어요.</span>
          <button type="button" className="btn btn-primary" style={{ marginTop: 6 }} onClick={addQ}>첫 문제 추가</button>
        </div>
      )}

      {ez.questions.map((q, i) => {
        const m = qMedia(q);
        const remove = () => askThen({ title: (i + 1) + '번 문제를 삭제할까요?', text: '삭제한 문제는 되돌릴 수 없어요.', run: () => deleteQ(i) });
        return (
          <section key={q.id} className="card" style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>Q{i + 1}</strong>
              <span className="pill">{typeLabel(q.type)}</span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 2 }}>
                <button type="button" className="icon-btn" style={{ width: 36, height: 36 }} onClick={() => openQEdit(i)} aria-label={(i + 1) + '번 문제 수정'} title="수정">
                  <PencilIcon />
                </button>
                <button type="button" className="icon-btn" style={{ width: 36, height: 36 }} onClick={remove} aria-label={(i + 1) + '번 문제 삭제'} title="삭제">
                  <TrashIcon />
                </button>
              </div>
            </div>
            <p style={{ margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.55 }}>{q.prompt}</p>
            {m.hasImgUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="q-img" src={m.imgUrl} alt={m.imgAlt} style={{ maxHeight: 200 }} />
            )}
            {m.hasImgPh && <div className="q-img-ph" role="img" aria-label={m.imgAlt} style={{ height: 120 }}><span>{m.imgAlt}</span></div>}
            {m.hasCode && <pre className="q-code mono">{m.code}</pre>}
            {q.type === 'mc' && (
              <ul className="opt-list">
                {q.options.map((o, j) => (
                  <li key={j} className={j === q.answer ? 'opt-li is-ans' : 'opt-li'}>
                    <span className="opt-key">{'ABCD'[j]}</span>
                    <span className="mono">{o}</span>
                    {j === q.answer && <span className="pill pill-ok" style={{ marginLeft: 'auto' }}>정답</span>}
                  </li>
                ))}
              </ul>
            )}
            {q.type === 'sa' && (
              <div style={{ fontSize: 14, display: 'flex', gap: 10 }}><span className="muted">정답</span><span className="mono" style={{ fontWeight: 600 }}>{q.answer}</span></div>
            )}
            {!!q.explain && (
              <p className="muted" style={{ margin: 0, paddingTop: 10, borderTop: '1px solid #F1F2F5', fontSize: 13, lineHeight: 1.6 }}>해설 · {q.explain}</p>
            )}
          </section>
        );
      })}
    </>
  );
}
