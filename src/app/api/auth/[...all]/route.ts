import { getAuth, withAuthClientIp } from '@/server/auth';

// Better Auth HTTP 엔드포인트. 요청 IP 는 clientIp() 로 정해 넘긴다(로그인 빈도 제한 — src/server/auth.ts withAuthClientIp).
// admin 플러그인 엔드포인트(/api/auth/admin/*)는 서버 코드에서만 부른다 — HTTP 로는 404.
async function handle(req: Request): Promise<Response> {
  if (new URL(req.url).pathname.startsWith('/api/auth/admin/')) return new Response('Not Found', { status: 404 });
  return getAuth().handler(withAuthClientIp(req));
}

export const GET = handle;
export const POST = handle;
