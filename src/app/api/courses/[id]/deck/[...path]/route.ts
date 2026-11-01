import { CourseError } from '@/server/courses';
import { DECK_HEADERS, openDeckAsset } from '@/server/deck';
import { json } from '@/server/http';

type Ctx = { params: Promise<{ id: string; path: string[] }> };

// GET /api/courses/<id>/deck/<key>/<경로>: HTML 교안 파일. 쿠키 대신 주소의 열쇠로 사람을 정한다(샌드박스 iframe 의 하위 요청에는 쿠키가 없다).
// 소속·교안 기능은 요청마다 다시 본다(src/server/deck.ts). 응답은 늘 CSP sandbox(allow-same-origin 없음) — 앱 쿠키·API 에 닿지 못한다.
export async function GET(_req: Request, { params }: Ctx) {
  const { id, path } = await params;
  try {
    const f = openDeckAsset(id, path ?? []);
    return new Response(f.stream, { headers: { ...DECK_HEADERS, 'content-type': f.type, 'content-length': String(f.size) } });
  } catch (e) {
    // 오류 응답도 늘 샌드박스로(교안 iframe 안에서 열리는 문서라) — 예상 못 한 오류도 500 으로 감싼다
    if (!(e instanceof CourseError)) console.error('[deck]', e);
    const res = e instanceof CourseError ? json({ error: e.message }, e.status) : json({ error: 'Internal error' }, 500);
    for (const [k, v] of Object.entries(DECK_HEADERS)) res.headers.set(k, v);
    return res;
  }
}
