import { deviceFromRequest, issuePairCode, pairPath } from '@/server/devices';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';

// client: 새 페어 코드(다음 사람이 이 자리에 앉을 때 /pair 를 다시 연다). 이전 코드는 무효. 인증 = device 토큰(Bearer).
// 바디 { ide }(선택): client 가 지금 띄우는 IDE — 자리 IDE 를 바꾼다(형식 밖 400).
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const d = deviceFromRequest(req);
  if (!d) return json({ error: 'Unauthorized' }, 401);
  try {
    const body = (await readJson(req)) ?? {};
    const pairCode = issuePairCode(d.deviceId, Date.now(), body.ide);
    return Response.json({ pairCode, pairPath: pairPath(pairCode) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
