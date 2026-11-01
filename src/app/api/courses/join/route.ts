import { auditBy } from '@/server/audit';
import { clientIp, joinByPin } from '@/server/courses';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

// PIN 입장: 로그인(익명 포함)한 사람을 그 PIN 과정의 learner 로 소속시킨다.
// 403 PIN 없음·PIN 입장 꺼짐·입장 비밀번호 틀림(모두 같은 응답) · 429 입장 시도 제한(src/server/courses.ts createJoinLimiter)
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const body = await readJson(req);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    return json(await joinByPin(v.userId, body.pin, body.password, body.nick, { ip: clientIp(req.headers), by: auditBy(v, req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
