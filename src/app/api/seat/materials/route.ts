import { deviceFromRequest } from '@/server/devices';
import { errorResponse, json } from '@/server/http';
import { materialsResponse, openSeatMaterials } from '@/server/materials';

// client: 지금 앉은 과정의 실습 자료(materials.tar.gz) 내려받기. 인증 = device 토큰(Bearer — 터널 연결과 같은 토큰).
// ?course=<과정 id>(선택): course 프레임이 알려 준 과정 — 지금 착석 과정과 다르면 403. 토큰이 없거나 틀리면 401,
// 착석이 없으면 403, 자료가 없으면 404. 응답 머리글 x-axlab-materials-version·x-axlab-materials-sha256.
export async function GET(req: Request) {
  const d = deviceFromRequest(req);
  if (!d) return json({ error: 'Unauthorized' }, 401);
  try {
    return materialsResponse(openSeatMaterials(d.deviceId, new URL(req.url).searchParams.get('course')));
  } catch (e) {
    return errorResponse(e);
  }
}
