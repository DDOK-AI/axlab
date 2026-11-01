import { auditBy } from '@/server/audit';
import { CourseError } from '@/server/courses';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { addAssistant, addLearner, listMembers, requireRosterManager } from '@/server/roster';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 명단(수강생·보조강사) — 강사와 students 권한 보조강사만. 비밀번호는 없다.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireRosterManager(id, v.userId);
    return json(listMembers(id));
  } catch (e) {
    return errorResponse(e);
  }
}

// POST: 수강생 등록 { name, email?, password } 또는 보조강사 추가 { role: 'assistant', name, email, perms, password? }(강사만).
// 응답의 pw 는 방금 정한 초기 비밀번호 — 새 계정일 때 한 번만.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const actor = requireRosterManager(id, v.userId);
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    if (body.role === 'assistant') {
      if (actor !== 'instructor') throw new CourseError(403, 'Only instructors can add assistants');
      const r = await addAssistant(id, body, v.userId, auditBy(v, req.headers));
      return json(r, 201);
    }
    if (body.role !== undefined && body.role !== 'learner') return json({ error: 'Invalid role' }, 400);
    const r = await addLearner(id, { name: body.name, email: body.email, password: body.password }, v.userId, auditBy(v, req.headers));
    return json(r, 201);
  } catch (e) {
    return errorResponse(e);
  }
}
