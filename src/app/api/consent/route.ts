import { getSiteConfig } from '@/server/config';
import { checkConsent, consentCookieHeader, signConsent } from '@/server/consent';
import { errorResponse, json, JSON_BODY_MAX_PUBLIC, readJson, rejectCrossOrigin } from '@/server/http';

// POST { terms, privacy, age } — 외부 로그인을 시작하기 전에 로그인 화면이 부른다. 동의가 빠지면 400, 필요 없으면(설정 없음) 204 만.
// 모두 동의하면 서명한 동의 쿠키(10분)를 준다 — 콜백에서 새 계정을 만들 때만 확인한다(src/server/consent.ts).
export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const body = await readJson(req, JSON_BODY_MAX_PUBLIC);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    const rec = checkConsent(body, getSiteConfig().legal);
    const res = new Response(null, { status: 204 });
    if (rec) res.headers.append('set-cookie', consentCookieHeader(signConsent(rec), process.env.AXLAB_PUBLIC_URL?.trim().startsWith('https:') ?? false));
    return res;
  } catch (e) {
    return errorResponse(e);
  }
}
