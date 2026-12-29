import { errorResponse, json } from '@/server/http';
import { listRunpodGpuTypes } from '@/server/runpod/settings';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 고를 수 있는 GPU 종류(NVIDIA 만 — 이름·메모리·클라우드별 재고·시간당 가격) — 강사·보조강사. 저장된 RunPod 키로 묻고 30분 캐시.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return Response.json({ gpuTypes: await listRunpodGpuTypes(v, id) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
