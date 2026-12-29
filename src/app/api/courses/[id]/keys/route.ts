import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { getManagementKeyState, getOpenaiCompat, listLearnerKeys, removeManagementKey, saveManagementKey, setOpenaiCompat, testManagementKey } from '@/server/learner-keys';
import { clientIp } from '@/server/peer';
import { getRunpodKeyState } from '@/server/runpod/keys';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

const noStore = (data: unknown) => Response.json(data, { headers: { 'cache-control': 'no-store' } });

// GET: 관리 키 상태(OpenRouter·RunPod, 마지막 4자리만)·OpenAI 호환 옵션·학습자별 키 상태 — 강사·보조강사. 키 값은 어디에도 없다.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const management = getManagementKeyState(v, id);
    return noStore({ management, runpod: getRunpodKeyState(v, id), openaiCompat: getOpenaiCompat(id), learners: await listLearnerKeys(v, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT { key }: OpenRouter 에 확인한 뒤 저장 — 강사만.
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return noStore({ management: await saveManagementKey(v, id, body.key, { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}

// POST { key? }: 키 확인만(저장 안 함) — 강사만. key 가 없으면 저장된 키를 확인.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    return noStore(await testManagementKey(v, id, body?.key));
  } catch (e) {
    return errorResponse(e);
  }
}

// PATCH { openaiCompat }: "OpenAI 호환 이름도 넣기" — 강사만.
export async function PATCH(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return noStore(setOpenaiCompat(v, id, body.openaiCompat, { ip: clientIp(req.headers) }));
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 관리 키 삭제 — 강사만.
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    removeManagementKey(v, id, { ip: clientIp(req.headers) });
    return noStore({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
