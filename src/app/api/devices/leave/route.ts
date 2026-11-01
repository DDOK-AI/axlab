import { deviceFromRequest, revokeDevice } from '@/server/devices';
import { json, rejectCrossOrigin } from '@/server/http';

// client(`axlab client leave`): 자기 자리를 폐기한다 — 토큰 무효·착석 종료·터널 끊음. 인증 = device 토큰(Bearer).
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const d = deviceFromRequest(req);
  if (!d) return json({ error: 'Unauthorized' }, 401);
  revokeDevice(d.deviceId);
  return json({ ok: true });
}
