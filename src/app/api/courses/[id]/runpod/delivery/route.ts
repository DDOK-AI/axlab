import { errorResponse, json } from '@/server/http';
import { getDeliveryStatus } from '@/server/runpod/delivery';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 실습 자료·pyproject 를 파드에 보내는 방식(s3 · public · none + 까닭)과 항목 상태 — 강사·보조강사. 주소 없음.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return Response.json({ delivery: getDeliveryStatus(v, id) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
