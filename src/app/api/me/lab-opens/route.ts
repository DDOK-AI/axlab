import { listMyLabOpens } from '@/server/audit';
import { json } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

// GET ?courseId : 내 실습 칸을 연 기록(강사·보조강사가 내 자리를 연 일 — 누가·언제, 최신 50개). 내 자리에 대한 것만.
export async function GET(req: Request) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const courseId = new URL(req.url).searchParams.get('courseId')?.trim() || undefined;
  return json({ items: listMyLabOpens(v, { courseId: courseId?.slice(0, 128) }) }, 200);
}
