import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { stopPod } from '@/server/runpod/pods';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST { userId? }: 실습 환경 끄기 — 본인, 또는 강사·보조강사가 수강생 것(userId). 삭제를 RunPod 가 아직 확인 못 하면 status 'stopping'(정리기가 다시 시도).
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = (await readJson(req)) ?? {};
    return json(await stopPod(v, id, body.userId, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
