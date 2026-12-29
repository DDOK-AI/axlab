import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { getRunpodSettings, saveRunpodSettings, setLabBackend } from '@/server/runpod/settings';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

const noStore = (data: unknown) => Response.json(data, { headers: { 'cache-control': 'no-store' } });

// GET: 과정 RunPod 설정(S3 비밀 키는 있음 여부·끝 4자리만) — 강사·보조강사.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return noStore({ settings: getRunpodSettings(v, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT { image?, gpuTypes?, …, s3?: { …, secretAccessKey? }, volume? }: 검증·저장 — 강사만.
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return noStore({ settings: await saveRunpodSettings(v, id, body, { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PATCH { labBackend: 'client' | 'runpod' }: 실습 방식 — 강사만.
export async function PATCH(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return noStore(setLabBackend(v, id, body.labBackend, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}
