import { getAuth, withAuthClientIp } from '@/server/auth';
import { BodyTooLargeError, capRequestBody, JSON_BODY_MAX_PUBLIC } from '@/server/http';

// Better Auth HTTP 엔드포인트. 요청 IP 는 clientIp() 로 정해 넘긴다(로그인 빈도 제한 — src/server/auth.ts withAuthClientIp).
// admin 플러그인 엔드포인트(/api/auth/admin/*)는 서버 코드에서만 부른다 — HTTP 로는 404.
async function handle(req: Request): Promise<Response> {
  if (new URL(req.url).pathname.startsWith('/api/auth/admin/')) return new Response('Not Found', { status: 404 });
  // 로그인 전에 닿는 경로 — 읽은 바이트를 세어 상한(16KB)을 넘으면 끊는다(선언 길이만 믿지 않음: chunked·거짓 길이도 막는다)
  const capped = capRequestBody(req, JSON_BODY_MAX_PUBLIC);
  if (capped instanceof Response) return capped;
  try {
    return await getAuth().handler(withAuthClientIp(capped));
  } catch (e) {
    if (e instanceof BodyTooLargeError) return new Response('Payload Too Large', { status: 413 });
    throw e;
  }
}

export const GET = handle;
export const POST = handle;
