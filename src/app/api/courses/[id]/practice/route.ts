import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { clientIp } from '@/server/peer';
import { getPracticeFor, savePractice } from '@/server/practice';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 실습 패키지 설정 { ide, preset, extra } — 강사·보조강사
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json({ practice: getPracticeFor(v, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT { preset?, extra?: string[] } : 준 칸만 바꾼다 — 강사만(IDE 는 과정 PATCH)
export async function PUT(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    return json({ practice: savePractice(v, id, body, { ip: clientIp(req.headers) }) });
  } catch (e) {
    return errorResponse(e);
  }
}
