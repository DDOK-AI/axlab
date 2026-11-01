import { auditBy } from '@/server/audit';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { removeMember, requireRosterManager, resetLearnerPassword } from '@/server/roster';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; userId: string }> };

// PATCH: 수강생 비밀번호 초기화 { password } — 강사가 정한 새 비밀번호, 응답에서 한 번만 돌려준다.
export async function PATCH(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, userId } = await params;
  try {
    requireRosterManager(id, v.userId);
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    const student = await resetLearnerPassword(id, userId, body.password, v.userId, auditBy(v, req.headers));
    return json({ student });
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 과정에서 내보내기(수강생; 보조강사는 강사만). 계정과 기록은 남는다.
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, userId } = await params;
  try {
    const actor = requireRosterManager(id, v.userId);
    removeMember(id, userId, actor, auditBy(v, req.headers));
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
