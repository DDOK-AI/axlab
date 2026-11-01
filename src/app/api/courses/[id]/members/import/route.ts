import { auditBy } from '@/server/audit';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { checkImportRows, importLearners, parseRosterCsv, requireRosterManager } from '@/server/roster';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST { csv, password?, dryRun? }: CSV(UTF-8, 헤더 `이름,이메일`)를 서버가 읽는다.
// dryRun 이면 행마다 등록 가능 여부만, 아니면 같은 초기 비밀번호로 가능한 행을 등록하고 { rows, added } 를 돌려준다.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireRosterManager(id, v.userId);
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    const rows = parseRosterCsv(body.csv);
    if (body.dryRun === true) return json({ rows: checkImportRows(id, rows, v.userId), added: [] });
    return json(await importLearners(id, rows, body.password, v.userId, auditBy(v, req.headers)));
  } catch (e) {
    return errorResponse(e);
  }
}
