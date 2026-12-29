import { errorResponse, json } from '@/server/http';
import { withReady } from '@/server/runpod/activity';
import { myRunpod } from '@/server/runpod/pods';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 내 실습 환경 상태(주소 포함, 비용 없음)·지금 열 수 있는지·보존 방식 — 과정 소속 본인.
// 켜진 파드는 웹 서버가 응답하는지(pod.ready)도 확인한다(같은 파드는 3초에 한 번 — activity.ts podReady).
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const st = myRunpod(v, id);
    return Response.json(st.pod ? { ...st, pod: await withReady(st.pod) } : st, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
