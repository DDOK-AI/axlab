import { errorResponse, json, JSON_BODY_MAX_PUBLIC, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { runSetup } from '@/server/setup';

// POST: 첫 설정 { name, email, password, code, consent } — 강사 계정이 없을 때만(있으면 409). 설정 코드가 없거나 틀리면 403(IP 당 10분 10회 넘으면 429).
// 코드는 어디서 열든 늘 필요하다(서버 시작 배너의 링크 http://localhost:<포트>/setup#code=… 가 칸을 채워 준다).
// 성공하면 첫 강사를 만들고 바로 로그인시킨다(Set-Cookie).
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const body = await readJson(req, JSON_BODY_MAX_PUBLIC);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    const headers = await runSetup(body, { ip: clientIp(req.headers) });
    const res = json({ ok: true });
    for (const c of headers.getSetCookie()) res.headers.append('set-cookie', c);
    return res;
  } catch (e) {
    return errorResponse(e);
  }
}
