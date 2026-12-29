import { errorResponse, json } from '@/server/http';
import { listPage } from '@/server/ink';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET ?page=N: 그 쪽의 공유 판서 + 내 개인 필기. 소속 전원(학습자는 교안 기능이 켜져 있어야). 쓰기는 소켓(ink:*)으로만 — 아직 HTTP 쓰기는 없다.
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  const raw = new URL(req.url).searchParams.get('page') ?? '0';
  try {
    return json(listPage(id, v.userId, /^\d{1,5}$/.test(raw) ? Number(raw) : -1));
  } catch (e) {
    return errorResponse(e);
  }
}
