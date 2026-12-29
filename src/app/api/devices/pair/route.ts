import { auditBy } from '@/server/audit';
import { pairSeat } from '@/server/devices';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { getViewerOrNull } from '@/server/viewer';

// 페어링(/pair 화면의 "이 자리에 앉기"): 로그인한 사람을 코드의 자리에 소속 과정으로 앉힌다.
// 401 로그인 없음 · 400 형식 · 403 그 과정 소속 아님 · 404 틀린·만료·쓴 코드(같은 문구) · 429 시도 초과
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const body = await readJson(req);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    const r = pairSeat(body.code, v.userId, body.courseId, { ip: clientIp(req.headers), by: auditBy(v, req.headers) });
    return json({ labId: r.labId, courseId: r.seat.courseId });
  } catch (e) {
    return errorResponse(e);
  }
}
