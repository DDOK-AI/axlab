import { requireFeature } from '@/server/features';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { getQuizInCourse, saveDraft } from '@/server/quizzes';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; quizId: string; attemptId: string }> };

// PUT: 응시 중 임시 저장 { answers } — 내 열린 응시만(남의 것·없는 것 404), 제출됐거나 마감이 지났으면 409.
// 마감이 지나면 서버가 마지막 임시 저장 답으로 강제 제출한다(src/server/quizzes.ts).
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, quizId, attemptId } = await params;
  try {
    getQuizInCourse(id, quizId);
    // 퀴즈 기능이 꺼져 있으면 수강생은 403(강제 제출은 서버가 따로 한다)
    requireFeature(id, v.userId, 'quiz');
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    saveDraft(attemptId, body.answers, { userId: v.userId, quizId });
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
