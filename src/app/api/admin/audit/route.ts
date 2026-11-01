import { auditQueryFrom, isServerOwner, listAudit } from '@/server/audit';
import { errorResponse, json } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

// GET ?from&to&action&actorId&cursor : 서버 전체 감사 기록(과정에 속하지 않는 일 — 로그인·첫 설정·강사 가입 등).
// 서버 관리자(users.isOwner)만. 그 밖에는 있는지도 알리지 않게 404.
export async function GET(req: Request) {
  const v = await getViewerOrNull();
  if (!v || v.kind !== 'account' || !isServerOwner(v.userId)) return json({ error: 'Not found' }, 404);
  try {
    return json(listAudit(v, { scope: 'server', ...auditQueryFrom(new URL(req.url).searchParams) }));
  } catch (e) {
    return errorResponse(e);
  }
}
