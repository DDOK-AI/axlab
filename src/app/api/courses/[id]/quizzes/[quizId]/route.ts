import { auditBy } from '@/server/audit';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { deleteQuiz, requireQuizManager, upsertQuiz } from '@/server/quizzes';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; quizId: string }> };

// PATCH: 퀴즈 고치기 — 보낸 필드만 바꾼다. questions 를 보내면 문제 목록을 통째로 바꾼다(기존 문제 id 는 유지).
export async function PATCH(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, quizId } = await params;
  try {
    requireQuizManager(id, v.userId);
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return json({ quiz: upsertQuiz(id, quizId, body, auditBy(v, req.headers)) });
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 퀴즈 삭제(문제·응시 기록 포함)
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, quizId } = await params;
  try {
    requireQuizManager(id, v.userId);
    deleteQuiz(id, quizId);
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
