import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { getRunpodKeyState, removeRunpodKey, saveRunpodKey, testRunpodKey } from '@/server/runpod/keys';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

const noStore = (data: unknown) => Response.json(data, { headers: { 'cache-control': 'no-store' } });

// GET: RunPod 관리 키 상태(마지막 4자리만) — 강사·보조강사.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return noStore({ management: getRunpodKeyState(v, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT { key }: RunPod(GET /account)에 확인한 뒤 저장 — 강사만.
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return noStore({ management: await saveRunpodKey(v, id, body.key, { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}

// POST { key? }: 연결 시험만(저장 안 함) — 강사만. key 가 없으면 저장된 키.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    return noStore(await testRunpodKey(v, id, body?.key));
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 삭제 — 강사만(켜진 파드가 있으면 409).
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    removeRunpodKey(v, id, { ip: clientIp(req.headers) });
    return noStore({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
