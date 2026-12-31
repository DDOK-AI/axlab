import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { startLab } from '@/server/runpod/bulk';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST: "실습 시작" — 수강생이 각자 열 수 있게(파드는 열 때 만든다). 강사만.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json(startLab(v, id, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
