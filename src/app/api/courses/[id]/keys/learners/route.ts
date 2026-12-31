import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { issueLearnerKeys } from '@/server/learner-keys';
import { clientIp } from '@/server/peer';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST { userIds: string[] | 'all', limitUsd }: 수강생 키 발급 — 강사만. 응답: { issued, skipped, failed } (키 값 없음)
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    const r = await issueLearnerKeys(v, id, body.userIds as string[] | 'all', body.limitUsd, { ip: clientIp(req.headers) });
    return Response.json(r, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
