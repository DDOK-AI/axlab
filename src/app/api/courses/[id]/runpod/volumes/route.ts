import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { deleteLearnerVolumes } from '@/server/runpod/bulk';
import { deleteOrphanVolume } from '@/server/runpod/volumes';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// DELETE { userId } | { all: true } | { volumeId }: 교육생 네트워크 볼륨 지우기(보관된 작업이 사라진다) — 강사만. 켜진 파드가 있는 교육생 것은 in_use 로 건너뛴다.
// volumeId = 기록에 없는 볼륨(맞추기가 이 과정으로 짐작한 것 — runpod/volumes.ts).
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    // 기록에 없는 볼륨(맞추기가 이 과정으로 짐작한 것)은 volumeId 로
    if (body.volumeId !== undefined) return json(await deleteOrphanVolume(v, body.volumeId, { courseId: id, ip: clientIp(req.headers) }));
    return json(await deleteLearnerVolumes(v, id, body.all === true ? 'all' : body.userId, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
