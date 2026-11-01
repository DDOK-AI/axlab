import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp, isLoopbackRequest } from '@/server/peer';
import { runSetup } from '@/server/setup';

// POST: 첫 설정 { name, email, password, code } — 서버 PC 의 localhost 브라우저에서 오면(loopback Origin 필수) code 는 필요 없다.
// — 강사 계정이 없을 때만(있으면 409). 설정 코드가 없거나 틀리면 403(IP 당 10분 10회 넘으면 429).
// 성공하면 첫 강사를 만들고 바로 로그인시킨다(Set-Cookie).
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const body = await readJson(req);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    const headers = await runSetup(body, { ip: clientIp(req.headers), local: isLoopbackRequest(req.headers, { requireOrigin: true }) });
    const res = json({ ok: true });
    for (const c of headers.getSetCookie()) res.headers.append('set-cookie', c);
    return res;
  } catch (e) {
    return errorResponse(e);
  }
}
