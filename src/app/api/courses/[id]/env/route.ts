import { getEnv, saveEnv, type EnvSaveRow } from '@/server/course-env';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// 값이 담길 수 있는 응답은 저장하지 않게
const noStore = (data: unknown) => Response.json(data, { headers: { 'cache-control': 'no-store' } });

// GET: 과정 환경 변수 이름·값 있음(강사·보조강사). ?reveal=1 이면 값까지 — 강사만(아니면 403), 감사 course.env_revealed(이름만).
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const reveal = new URL(req.url).searchParams.get('reveal') === '1';
    return noStore({ env: getEnv(v, id, { reveal, ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT { env: [{ name, value? , keep? }] } : 목록 전체로 바꾼다 — 강사만. 응답은 이름·값 있음만(값 없음).
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body || !Array.isArray(body.env)) return json({ error: 'Invalid body' }, 400);
    return noStore({ env: saveEnv(v, id, body.env as EnvSaveRow[], { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}
