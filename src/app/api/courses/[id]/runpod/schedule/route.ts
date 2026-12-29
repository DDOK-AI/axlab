import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { openOrigin } from '@/server/runpod/pods';
import { saveSchedule } from '@/server/runpod/schedule';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// PUT { schedule: [{ startAt, endAt, prewarm } | { days, start, end, prewarm }] }: 예약 실습 시간 전체 바꾸기(KST) — 강사만.
// 읽기는 GET …/runpod/settings 의 schedule.
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return json(saveSchedule(v, id, body.schedule, openOrigin(req), { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
