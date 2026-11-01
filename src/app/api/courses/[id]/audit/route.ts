import { auditQueryFrom, listAudit } from '@/server/audit';
import { errorResponse, json } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET ?from&to(epoch ms)&action&actorId&cursor : 과정 감사 기록(최신순, 50개씩) — 그 과정 강사만(아니면 403). 읽기 전용(고치기·지우기 API 없음).
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json(listAudit(v, { scope: 'course', courseId: id, ...auditQueryFrom(new URL(req.url).searchParams) }));
  } catch (e) {
    return errorResponse(e);
  }
}
