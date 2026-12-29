import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { isServerOwner } from '@/server/audit';
import { clientIp } from '@/server/peer';
import { deleteOrphanVolume, listOrphanVolumes } from '@/server/runpod/volumes';
import { getViewerOrNull } from '@/server/viewer';

// 기록에 없는 RunPod 네트워크 볼륨(정리기 맞추기가 찾음 — src/server/runpod/volumes.ts). 서버 관리자(users.isOwner)만, 그 밖에는 있는지도 알리지 않게 404.
// GET: 목록(과정을 모르는 것 포함) · DELETE { volumeId }: RunPod 에서 지운다(그 볼륨을 본 과정 키로).
async function owner() {
  const v = await getViewerOrNull();
  return v && v.kind === 'account' && isServerOwner(v.userId) ? v : null;
}

export async function GET() {
  const v = await owner();
  if (!v) return json({ error: 'Not found' }, 404);
  try {
    return Response.json({ volumes: listOrphanVolumes(v) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await owner();
  if (!v) return json({ error: 'Not found' }, 404);
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return json(await deleteOrphanVolume(v, body.volumeId, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
