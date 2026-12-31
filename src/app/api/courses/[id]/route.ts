import { auditBy } from '@/server/audit';
import { courseForRole, getCourseForViewer, requireCourseRole, updateCourse, type CoursePatch } from '@/server/courses';
import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { courseFeatures } from '@/server/features';
import { leaveChatRoomsForLearners, leaveSlidesRoomForLearners, promptInkRejoin } from '@/server/realtime';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 소속된 사람만(아니면 403). 입장 비밀번호는 돌려주지 않고, learner 에게는 PIN 도 없다.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  const got = getCourseForViewer(id, v.userId);
  if (!got) return json({ error: 'Forbidden' }, 403);
  return json({ course: courseForRole(got.course, got.role), role: got.role });
}

// PATCH: 과정 설정(기본 정보·입장·기능·편집기) — 담당 강사만
export async function PATCH(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireCourseRole(id, v.userId, ['instructor']);
    const body = await readJson(req);
    if (!body) return json({ error: 'Invalid body' }, 400);
    const slidesBefore = courseFeatures(id)?.slides;
    const course = await updateCourse(id, body as CoursePatch, auditBy(v, req.headers));
    // 소통을 끄면 이미 연결된 수강생도 과정·채널 방에서 뺀다(새 글을 더 받지 않게)
    if (!course.features.chat) leaveChatRoomsForLearners(id);
    // 교안을 끄면 수강생을 판서 방에서 빼고, 다시 켜면 열린 화면이 ink:join 을 다시 부르게 알린다
    if (!course.features.slides) leaveSlidesRoomForLearners(id);
    else if (slidesBefore === false) promptInkRejoin(id);
    return json({ course });
  } catch (e) {
    return errorResponse(e);
  }
}
