import { pairPath, registerDevice } from '@/server/devices';
import { errorResponse, json, JSON_BODY_MAX_PUBLIC, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';

// 자리 등록: 수강생 PC 의 client(Python, 브라우저 아님 — Origin 없음)가 처음 한 번 부른다. 로그인 없음.
// → { deviceId, labId, token, pairCode, pairPath }. token 은 터널(Authorization: Bearer)·client API 용, 이 응답에서만 보인다.
// 400 형식 · 429 IP 당 빈도·페어링 안 된 자리 총수 초과(src/server/devices.ts)
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const body = await readJson(req, JSON_BODY_MAX_PUBLIC);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    const r = registerDevice(body, { ip: clientIp(req.headers) });
    return Response.json({ ...r, pairPath: pairPath(r.pairCode) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
