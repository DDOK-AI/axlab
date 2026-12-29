import { classifyDomainError } from './errors';
import { assertSameOrigin } from './origin-guard';

// API 라우트 공통: JSON 응답·본문 읽기·도메인 오류 → 상태 코드.

export const json = (data: unknown, status = 200) => Response.json(data, { status });

// JSON 본문 상한. 본문을 통째로 메모리에 올리므로 상한이 없으면 인증 없이 닿는 경로(첫 설정·동의·기기 등록·로그인)에 수 GB 를 보내
// 서버(강사 노트북)의 메모리를 바닥낼 수 있었다(2026-11-08 보안 점검). 업로드(파일·자료)는 따로 상한이 있다(files.ts·materials.ts).
export const JSON_BODY_MAX = 1024 * 1024; // 일반 API
export const JSON_BODY_MAX_PUBLIC = 16 * 1024; // 로그인 전에 닿는 경로

export async function readJson(req: Request, max: number = JSON_BODY_MAX): Promise<Record<string, unknown> | null> {
  try {
    // 선언된 길이가 상한을 넘으면 읽지 않는다
    const declared = req.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared.trim()) || Number(declared) > max)) return null;
    // Content-Length 가 없거나(chunked) 거짓이어도 읽은 만큼 세어서 넘으면 멈춘다
    const reader = req.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const b: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class BodyTooLargeError extends Error {
  constructor() {
    super('Payload Too Large');
    this.name = 'BodyTooLargeError';
  }
}

// readJson 을 거치지 않는 곳(Better Auth 같은 외부 핸들러)용 — 읽은 바이트를 세어 상한을 넘으면 본문 스트림을 오류로 끊는 요청을 돌려준다.
// 선언된 Content-Length 가 숫자가 아니거나 상한을 넘으면 읽기 전에 413. Content-Length 가 없는(chunked) 본문도 막는다.
export function capRequestBody(req: Request, max: number): Request | Response {
  if (!req.body) return req;
  const declared = req.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared.trim()) || Number(declared) > max)) return new Response('Payload Too Large', { status: 413 });
  let total = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > max) controller.error(new BodyTooLargeError());
      else controller.enqueue(chunk);
    },
  });
  const init: RequestInit & { duplex: 'half' } = { method: req.method, headers: req.headers, signal: req.signal ?? undefined, redirect: req.redirect ?? undefined, body: req.body.pipeThrough(counter), duplex: 'half' };
  return new Request(req.url, init);
}

export function errorResponse(e: unknown): Response {
  const d = classifyDomainError(e);
  if (d) return json({ error: d.error, ...d.extra }, d.status);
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
