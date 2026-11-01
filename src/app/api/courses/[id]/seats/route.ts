import { errorResponse, json } from '@/server/http';
import { listCourseSeats } from '@/server/seats';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 강사 자리 대시보드 — 이 과정에 지금 앉은 자리(자리 이름·착석자·연결·자원·마지막 신호).
// 그 과정의 강사·보조강사만(src/server/seats.ts canViewSeats — 소켓 seats:watch 와 같은 규칙), 그 밖 403. 실시간 변화는 소켓 seats:update.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return Response.json({ seats: listCourseSeats(id, v.userId) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
