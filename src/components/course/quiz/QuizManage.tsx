'use client';

// 원본: Main.dc.html 893–1011 (퀴즈 관리: 설정 + 문제 / 응시 현황) + renderVals ed
import { useShallow } from 'zustand/react/shallow';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { REVEAL_TEXT, nowMs, fmtDT, quizInfo, quizStats, staffPill, staffStatus } from '@/lib/course/data';
import { BackButton, TrashIcon } from './parts';
import QuizManageQuestions from './QuizManageQuestions';
import QuizManageStats from './QuizManageStats';

export default function QuizManage() {
  const s = useCourse(useShallow((st) => ({
    quizzes: st.quizzes, quizId: st.quizId, results: st.results, attempts: st.attempts, edTab: st.edTab,
    learners: st.quizLearners, subs: st.quizSubs,
    isStaff: st.props.viewerRole === 'staff'
  })));
  const patch = useCourse((st) => st.patch);
  const backToList = useCourse((st) => st.backToList);
  const openQuizMeta = useCourse((st) => st.openQuizMeta);
  const removeQuiz = useCourse((st) => st.removeQuiz);
  const setVisible = useCourse((st) => st.setVisible);

  const ez = s.quizzes.find((z) => z.id === s.quizId) || s.quizzes[0];
  if (!ez) return null;
  const ek = quizInfo(ez, s.results, s.attempts);
  const stats = quizStats(ez, s.learners, s.subs[ez.id] || [], nowMs());
  const shuffleText = [ez.shuffleQ ? '문제' : '', ez.shuffleO ? '보기' : ''].filter(Boolean).join(', ');
  const status = s.isStaff ? staffStatus(ez, ek) : ek.status;
  const pillCls = s.isStaff ? staffPill(ez, ek) : ek.pill;
  const rows = [
    { k: '응시 기간', v: fmtDT(ez.start) + ' – ' + fmtDT(ez.end) },
    { k: '퀴즈 시간', v: ez.limit ? ez.limit + '분 (끝나면 자동 제출)' : '제한 없음' },
    { k: '응시 횟수', v: ez.attempts ? ez.attempts + '회' : '제한 없음' },
    { k: '순서 섞기', v: shuffleText || '사용 안 함' },
    { k: '결과 공개', v: REVEAL_TEXT[ez.reveal] + (ez.reveal !== 'never' ? (ez.showAnswers ? ' · 정답·해설 포함' : ' · 점수만') : '') },
    { k: '통과 기준', v: ez.pass ? ez.pass + '% 이상' : '없음' },
    { k: '수강생 공개', v: ez.visible ? '공개' : '비공개' }
  ];
  const count = ez.questions.length + '개';
  const visLabel = ez.visible ? '비공개로 전환' : '수강생에게 공개';
  const visCls = ez.visible ? 'btn' : 'btn btn-primary';
  const visTitle = ez.questions.length ? '' : '문제를 1개 이상 추가해야 공개할 수 있어요';
  const cannotPublish = !ez.visible && ez.questions.length === 0;
  const isStats = s.edTab === 'stats';

  return (
    <div style={{ padding: '24px 20px 56px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div>
          <BackButton onClick={backToList} />
        </div>

        <section className="card" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <span className={pillCls} style={{ alignSelf: 'flex-start' }}>{status}</span>
              <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, lineHeight: 1.35 }}>{ez.title}</h2>
              {!!ez.desc && <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{ez.desc}</p>}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={() => openQuizMeta('edit')}>설정 수정</button>
              <button type="button" className="btn tip" data-tip="퀴즈 삭제" style={{ width: 40, padding: 0 }} onClick={() => removeQuiz(ez.id)} aria-label="퀴즈 삭제">
                <TrashIcon size={16} />
              </button>
              <button type="button" className={visCls} onClick={() => setVisible(!ez.visible)} disabled={cannotPublish} title={visTitle}>{visLabel}</button>
            </div>
          </div>
          <dl className="meta-dl">
            {rows.map((r) => (
              <FragmentRow key={r.k} k={r.k} v={r.v} />
            ))}
          </dl>
        </section>

        <div className="seg" role="group" aria-label="관리 보기" style={{ alignSelf: 'flex-start' }}>
          <button type="button" className={!isStats ? 'seg-btn is-active' : 'seg-btn'} onClick={() => patch({ edTab: 'q' })}>문제 {count}</button>
          <button type="button" className={isStats ? 'seg-btn is-active' : 'seg-btn'} onClick={() => patch({ edTab: 'stats' })}>응시 현황 {stats.submittedText}</button>
        </div>

        {isStats && <QuizManageStats stats={stats} />}
        {!isStats && <QuizManageQuestions quiz={ez} count={count} />}
      </div>
    </div>
  );
}

function FragmentRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}
