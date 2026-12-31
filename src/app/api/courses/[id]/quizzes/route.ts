import { auditBy } from '@/server/audit';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { listQuizzes, requireQuizManager, upsertQuiz } from '@/server/quizzes';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 과정의 퀴즈 — 스태프는 정답 포함 + 응시 현황, 수강생은 공개된 퀴즈만(정답은 공개 조건이 맞을 때만).
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json(listQuizzes(id, v));
  } catch (e) {
    return errorResponse(e);
  }
}

// POST: 퀴즈 만들기 { title, desc, start, end, limit, attempts, reveal, pass, showAnswers, shuffleQ, shuffleO, visible, questions? }
// 강사와 quiz 권한 보조강사만.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireQuizManager(id, v.userId);
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return json({ quiz: upsertQuiz(id, null, body, auditBy(v, req.headers)) }, 201);
  } catch (e) {
    return errorResponse(e);
  }
}
