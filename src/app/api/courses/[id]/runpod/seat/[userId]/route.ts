import { auditBy } from '@/server/audit';
import { errorResponse, json } from '@/server/http';
import { withReady } from '@/server/runpod/activity';
import { staffPodAccess } from '@/server/runpod/pods';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; userId: string }> };

// GET: 수강생 한 명의 켜진 파드 주소(+ ready) — 강사·보조강사만(보조강사는 수강생 것만). 감사 lab.staff_open(같은 사람·파드 10분에 한 번). 켜진 파드가 없으면 404.
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, userId } = await params;
  try {
    return Response.json({ pod: await withReady(staffPodAccess(auditBy(v, req.headers), id, userId)) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
