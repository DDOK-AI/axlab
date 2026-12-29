import { auditBy } from '@/server/audit';
import { revokeSeatAsStaff } from '@/server/devices';
import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; labId: string }> };

// DELETE: 자리 폐기(자리 대시보드) — 그 과정의 강사·보조강사만(아니면 403), 그 과정에 지금 앉은 자리만(아니면 404).
// device 토큰이 무효가 되어 client 터널이 4001(revoked)로 닫힌다 — 교육생은 join 을 다시 실행해 페어링한다.
// 대시보드 갱신은 착석 변화로 seat feed 가 seats:update {removed} 를 보낸다(src/server/seats.ts).
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, labId } = await params;
  try {
    revokeSeatAsStaff(id, labId, v.userId, Date.now(), auditBy(v, req.headers));
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
