import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { openOrigin, openPod } from '@/server/runpod/pods';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST: 내 RunPod 실습 환경 열기(이미 켜져 있으면 그것) — 과정 소속 본인. 파드 LMS_ORIGIN = AXLAB_PUBLIC_URL 또는 이 요청의 출처.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return Response.json({ pod: await openPod(v, id, openOrigin(req), { ip: clientIp(req.headers) }) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
