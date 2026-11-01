import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { revokeLearnerKey } from '@/server/learner-keys';
import { clientIp } from '@/server/peer';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; userId: string }> };

// DELETE: 학습자 키 회수 — 강사만
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, userId } = await params;
  try {
    await revokeLearnerKey(v, id, userId, { ip: clientIp(req.headers) });
    return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
