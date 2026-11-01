import { classifyDomainError } from './errors';
import { assertSameOrigin } from './origin-guard';

// API 라우트 공통: JSON 응답·본문 읽기·도메인 오류 → 상태 코드.

export const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b: unknown = await req.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function errorResponse(e: unknown): Response {
  const d = classifyDomainError(e);
  if (d) return json({ error: d.error }, d.status);
  throw e;
}

// 상태 변경 핸들러 맨 위: `const xo = rejectCrossOrigin(req); if (xo) return xo;` — 다른 출처(실습 화면 등)에서 온 요청이면 403 응답.
export function rejectCrossOrigin(req: Request): Response | null {
  try {
    assertSameOrigin(req);
    return null;
  } catch (e) {
    return errorResponse(e);
  }
}
