import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { clearPracticePyproject, getPyprojectInfo, savePracticePyproject } from '@/server/runpod/pyproject';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

const noStore = (data: unknown) => Response.json(data, { headers: { 'cache-control': 'no-store' } });

// GET: RunPod 실습 환경 파일 정보(출처 uploaded|preset|none·버전·uv.lock 여부 — 내용 없음) — 강사·보조강사.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return noStore({ pyproject: getPyprojectInfo(v, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT { pyproject: string, uvLock?: string }: 올리기(각 256KB) — 강사만. 프리셋보다 우선.
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return noStore({ pyproject: savePracticePyproject(v, id, body, { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 올린 파일 지우기(다시 실습 패키지 프리셋으로) — 강사만.
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return noStore({ pyproject: clearPracticePyproject(v, id, { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}
