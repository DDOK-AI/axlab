import { errorResponse, json } from '@/server/http';
import { listRunpodDatacenters } from '@/server/runpod/settings';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 네트워크 볼륨을 만들 수 있는(storageSupport) 데이터센터 — 강사·보조강사. 저장된 RunPod 키로 묻고 30분 캐시.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return Response.json({ datacenters: await listRunpodDatacenters(v, id) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
