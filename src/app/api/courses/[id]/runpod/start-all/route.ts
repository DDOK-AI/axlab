import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { startAllPods } from '@/server/runpod/bulk';
import { openOrigin } from '@/server/runpod/pods';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST: "모두 시작" — 교육생 모두의 파드를 미리 만든다(4개씩). 바로 202 + 진행 상태, 이어지는 진행·교육생별 결과는 자리 대시보드
// 소켓 runpod:start_all 과 GET …/runpod/pods 의 startAll. 강사만.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const { progress } = startAllPods(v, id, openOrigin(req), { ip: clientIp(req.headers) });
    return json({ startAll: progress }, 202);
  } catch (e) {
    return errorResponse(e);
  }
}
