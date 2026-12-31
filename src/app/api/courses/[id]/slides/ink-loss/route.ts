import { errorResponse, json } from '@/server/http';
import { requireFileManager } from '@/server/files';
import { currentDeckInkLoss } from '@/server/ink';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 지금 교안을 바꾸거나 지우면 사라질 판서의 양 { inkLoss: { sharedStrokes, personalStrokes, personalPeople } | null }.
// 강사·자료 권한 보조강사만. 수강생 개인 필기는 합계·사람 수만 — 내용은 내보내지 않는다.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireFileManager(id, v.userId);
    return json({ inkLoss: currentDeckInkLoss(id) });
  } catch (e) {
    return errorResponse(e);
  }
}
