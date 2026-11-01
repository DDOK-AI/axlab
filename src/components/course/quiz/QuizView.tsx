'use client';

// 원본: design/source/Main.dc.html 661–1011 (퀴즈 목록·응시·결과·관리)
// 탭 판정(tabEff === 'quiz')은 CourseApp이 하고, 여기서는 quizView로 하위 화면을 고른다.
import { useCourse } from '@/lib/course/CourseStoreContext';
import QuizList from './QuizList';
import QuizTake from './QuizTake';
import QuizResult from './QuizResult';
import QuizManage from './QuizManage';

export default function QuizView() {
  const view = useCourse((s) => s.quizView);
  if (view === 'take') return <QuizTake />;
  if (view === 'result') return <QuizResult />;
  if (view === 'edit') return <QuizManage />;
  return <QuizList />;
}
