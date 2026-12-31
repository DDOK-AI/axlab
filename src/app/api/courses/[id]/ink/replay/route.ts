import { errorResponse, json } from '@/server/http';
import { listReplay } from '@/server/ink';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET ?page=N(0부터): 그 쪽의 공유 판서를 저장 순서대로 + 첫 획 기준 offsetMs. 소속 전원(수강생은 교안 기능이 켜져 있어야). 개인 필기는 들어가지 않는다.
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  const raw = new URL(req.url).searchParams.get('page') ?? '0';
  try {
    const res = json(listReplay(id, v.userId, /^\d{1,5}$/.test(raw) ? Number(raw) : -1));
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (e) {
    return errorResponse(e);
  }
}
