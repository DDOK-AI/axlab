import { auditBy } from '@/server/audit';
import { courseListItem, createCourse, listCourses } from '@/server/courses';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

// GET: 내가 소속된 과정 목록 · POST: 과정 만들기(강사 계정만)
export async function GET() {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  return json({ courses: listCourses(v.userId) });
}

export async function POST(req: Request) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const body = await readJson(req);
  if (!body) return json({ error: 'Invalid body' }, 400);
  try {
    const c = createCourse(v.userId, { name: body.name, startDate: body.startDate, endDate: body.endDate, ide: body.ide, pin: body.pin }, auditBy(v, req.headers));
    // 목록 전체를 다시 읽지 않고 만든 과정 하나만 같은 모양으로
    const course = courseListItem(v.userId, c.id);
    return json({ course }, 201);
  } catch (e) {
    return errorResponse(e);
  }
}
