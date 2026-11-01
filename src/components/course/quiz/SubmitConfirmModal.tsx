'use client';

// 원본: Main.dc.html 2446–2460 (미응답 제출 확인 모달) + renderVals confirmText
import type { KeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { isAnswered } from '@/lib/course/data';

export default function SubmitConfirmModal() {
  const { quizzes, quizId, draftAns } = useCourse(useShallow((s) => ({ quizzes: s.quizzes, quizId: s.quizId, draftAns: s.draftAns })));
  const patch = useCourse((s) => s.patch);
  const submitQuiz = useCourse((s) => s.submitQuiz);
  const modalEscape = useCourse((s) => s.modalEscape);

  const quiz = quizzes.find((z) => z.id === quizId) || quizzes[0];
  const ans = (quiz && draftAns[quiz.id]) || {};
  const total = quiz ? quiz.questions.length : 0;
  const answeredN = quiz ? quiz.questions.filter((x) => isAnswered(x, ans[x.id])).length : 0;
  const confirmText = '응답하지 않은 문제가 ' + (total - answeredN) + '개 있어요. 응답하지 않은 문제는 오답으로 처리돼요.';
  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };

  return (
    <div className="scrim">
      <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="cf-title" aria-describedby="cf-desc" onKeyDown={modalKey} style={{ maxWidth: 400 }}>
        <div className="modal-body" style={{ paddingTop: 22 }}>
          <h2 id="cf-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>제출할까요?</h2>
          <p id="cf-desc" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }} className="muted">{confirmText}</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={() => patch({ confirmOpen: false })}>계속 풀기</button>
          <button type="button" className="btn btn-primary" onClick={submitQuiz}>제출하기</button>
        </div>
      </div>
    </div>
  );
}
