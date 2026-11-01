import { CourseError } from './courses';

// 출처 검사 — 소켓 핸드셰이크(socket.ts)와 상태 변경 HTTP 라우트(assertSameOrigin)가 같은 규칙을 쓴다.
// 실습 화면은 LMS 와 다른 출처(같은 사이트의 다른 포트·하위 도메인)에서 서빙되므로, SameSite 쿠키만으로는 그쪽에서 온 요청이 막히지 않는다.

export interface OriginParts {
  origin: string | undefined;
  host: string | undefined;
  forwardedProto?: string;
}

// Origin 이 없으면(브라우저 아님 — 피해자 쿠키가 없다) 통과, 있으면 이 요청의 출처(<proto>://<Host>) 또는 AXLAB_PUBLIC_URL 의 출처만.
// proto: AXLAB_PUBLIC_URL 이 https 거나, AXLAB_TRUST_PROXY=true 이고 x-forwarded-proto 가 https 면 https, 아니면 http.
export function originAllowed({ origin, host, forwardedProto }: OriginParts): boolean {
  if (origin === undefined) return true;
  const allowed = new Set<string>();
  const publicUrl = process.env.AXLAB_PUBLIC_URL?.trim();
  let publicHttps = false;
  if (publicUrl) {
    try {
      const u = new URL(publicUrl);
      allowed.add(u.origin);
      publicHttps = u.protocol === 'https:';
    } catch {
      // 잘못된 공개 주소는 무시
    }
  }
  if (host && /^[a-z0-9.\-:[\]]+$/i.test(host)) {
    const trustProxy = process.env.AXLAB_TRUST_PROXY?.trim().toLowerCase() === 'true';
    const xfp = (forwardedProto ?? '').split(',')[0].trim().toLowerCase();
    const proto = publicHttps || (trustProxy && xfp === 'https') ? 'https' : 'http';
    allowed.add(`${proto}://${host.toLowerCase()}`);
  }
  return allowed.has(String(origin).toLowerCase());
}

// 상태 변경 라우트(POST/PUT/PATCH/DELETE) 맨 위에서 부른다. 다른 출처면 CourseError(403).
export function assertSameOrigin(req: Request): void {
  const h = req.headers;
  let host = h.get('host') ?? undefined;
  if (!host) {
    try {
      host = new URL(req.url).host;
    } catch {
      // URL 을 읽을 수 없으면 host 없음 → AXLAB_PUBLIC_URL 만 허용
    }
  }
  const ok = originAllowed({ origin: h.get('origin') ?? undefined, host, forwardedProto: h.get('x-forwarded-proto') ?? undefined });
  if (!ok) throw new CourseError(403, 'Cross-origin request');
}
