import { requireFeature } from '@/server/features';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { getQuizInCourse, startAttempt, submitAttempt } from '@/server/quizzes';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; quizId: string }> };

// POST: 응시 시작(수강생) → { attempt: { id, startedAt, elapsedMs, resumed, answers } }. 제출하지 않은 응시가 있으면 그것을(임시 저장 답과 함께) 돌려준다.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, quizId } = await params;
  try {
    getQuizInCourse(id, quizId);
    // 퀴즈 기능이 꺼져 있으면 수강생은 403(강제 제출은 서버가 따로 한다)
    requireFeature(id, v.userId, 'quiz');
    const attempt = startAttempt(quizId, v.userId);
    return json({ attempt }, attempt.resumed ? 200 : 201);
  } catch (e) {
    return errorResponse(e);
  }
}

// PATCH: 제출 { attemptId, answers } → 서버 채점 결과 { score, answers, reveal, correct, used, forced, quiz }.
// 마감(+유예)이 지난 뒤면 보낸 답은 버리고 강제 제출된 결과를, 이미 제출된 응시면 저장된 결과를 돌려준다.
// answers 의 객관식 값은 원래 보기 순서의 인덱스.
export async function PATCH(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, quizId } = await params;
  try {
    getQuizInCourse(id, quizId);
    // 퀴즈 기능이 꺼져 있으면 수강생은 403(강제 제출은 서버가 따로 한다)
    requireFeature(id, v.userId, 'quiz');
    const body = await readJson(req);
    if (!body || typeof body.attemptId !== 'string') return json({ error: 'Invalid body' }, 400);
    return json(submitAttempt(body.attemptId, body.answers, { userId: v.userId, quizId }));
  } catch (e) {
    return errorResponse(e);
  }
}
