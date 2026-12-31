import { errorResponse, json } from '@/server/http';
import { listCoursePods } from '@/server/runpod/bulk';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 켜진 파드(수강생·상태·GPU·클라우드·추정 비용)·과정 누적 추정/예산·모두 시작 진행 — 강사·보조강사. 파드 주소는 없다.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return Response.json(listCoursePods(v, id), { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
