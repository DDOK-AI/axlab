import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { updateOwnName } from '@/server/me';
import { getViewerOrNull } from '@/server/viewer';

// PATCH: 내 표시 이름 { name } (1~40자, 제어문자 없음) — 강사·보조강사 본인 계정만(수강생 403). 소통·자료의 이름은 다시 열면 바뀐다.
export async function PATCH(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const body = await readJson(req);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    return json(updateOwnName(v.userId, body.name));
  } catch (e) {
    return errorResponse(e);
  }
}
