'use client';

// 원본: Main.dc.html 2099–2268 (퀴즈 설정·문제 모달), 2446–2466 (미응답 제출 확인)
// CourseApp이 탭과 상관없이 항상 렌더한다. 열림 여부는 상태(qm / qe / confirmOpen)가 정한다.
import { useCourse } from '@/lib/course/CourseStoreContext';
import QuizMetaModal from './QuizMetaModal';
import QuestionModal from './QuestionModal';
import SubmitConfirmModal from './SubmitConfirmModal';

export default function QuizModals() {
  const qmOpen = useCourse((s) => !!s.qm);
  const qeOpen = useCourse((s) => !!s.qe);
  const confirmOpen = useCourse((s) => s.confirmOpen);
  return (
    <>
      {qmOpen && <QuizMetaModal />}
      {qeOpen && <QuestionModal />}
      {confirmOpen && <SubmitConfirmModal />}
    </>
  );
}
