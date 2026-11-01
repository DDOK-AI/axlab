// 서버가 뜰 때 한 번: 마감이 지난 퀴즈 응시를 주기적으로 강제 제출한다(src/server/quizzes.ts startQuizSweeper).
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startQuizSweeper } = await import('./server/quizzes');
  startQuizSweeper();
}
