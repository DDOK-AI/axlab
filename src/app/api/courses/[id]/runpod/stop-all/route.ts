import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { stopAllPods } from '@/server/runpod/bulk';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST: "모두 정지" — 실습 시작을 끄고 켜진 파드를 모두 끈다(여러 번 불러도 같음). pending = RunPod 가 아직 삭제를 확인 못 한 수(정리기가 다시 시도). 강사만.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json(await stopAllPods(v, id, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
