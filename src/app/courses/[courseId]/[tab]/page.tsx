import { notFound } from "next/navigation";
import CourseApp from "@/components/course/CourseApp";
import { chatInit } from "@/server/chat";
import { courseForRole, getCourseForViewer, isStaffRole } from "@/server/courses";
import { featureBlocked } from "@/server/features";
import { getSlideDeck, listFiles, maxUploadMb } from "@/server/files";
import { canEditOwnName } from "@/server/me";
import { listQuizzes } from "@/server/quizzes";
import { rosterForViewer } from "@/server/roster";
import { requireViewer } from "@/server/viewer";
import { isTab } from "@/lib/tabs";
import { labBackendFor, resolveLabUrls } from "@/lib/lab";
import { canViewSeats, listCourseSeats, myLab } from "@/server/seats";
import { getEnv } from "@/server/course-env";
import { getPracticeFor } from "@/server/practice";
import { getMaterialsFor } from "@/server/materials";

export default async function CoursePage({ params }: { params: Promise<{ courseId: string; tab: string }> }) {
  const { courseId, tab } = await params;
  if (!isTab(tab)) notFound();
  const viewer = await requireViewer();
  // 소속이 아니면 없는 과정처럼 보인다
  const got = getCourseForViewer(courseId, viewer.userId);
  if (!got) notFound();
  const c = courseForRole(got.course, got.role);
  const labUrls = resolveLabUrls(courseId);
  // 환경 변수(이름만 — 값은 "값 보기"로 따로)는 강사에게만, 실습 패키지는 강사·보조강사(보조강사는 읽기만)
  const isInstructor = got.role === "instructor";
  return (
    <CourseApp
      courseId={courseId}
      initialTab={tab}
      viewerRole={isStaffRole(got.role) ? "staff" : "student"}
      viewerName={viewer.name}
      canEditName={canEditOwnName(viewer.userId)}
      canViewAudit={got.role === "instructor"}
      courseIde={c.ide}
      course={{ name: c.name, start: c.startDate, end: c.endDate, features: c.features, entry: { pin: c.pin ?? "", enabled: c.pinEnabled, account: c.accountEnabled, pwSet: c.hasEntryPassword } }}
      members={rosterForViewer(courseId, viewer.userId) ?? undefined}
      quiz={listQuizzes(courseId, viewer)}
      files={featureBlocked(courseId, viewer.userId, "files") ? { files: [], canManage: false, maxMb: maxUploadMb() } : listFiles(courseId, viewer.userId)}
      slide={getSlideDeck(courseId, viewer.userId)}
      chat={chatInit(courseId, viewer.userId)}
      labUrls={labUrls}
      labBackend={c.labBackend === "runpod" ? "runpod" : labBackendFor(labUrls)}
      myLab={myLab(courseId, viewer.userId)}
      seats={canViewSeats(courseId, viewer.userId) ? listCourseSeats(courseId, viewer.userId) : undefined}
      env={isInstructor ? getEnv(viewer, courseId) : undefined}
      practice={isStaffRole(got.role) ? getPracticeFor(viewer, courseId) : undefined}
      materials={isStaffRole(got.role) ? getMaterialsFor(viewer, courseId) : undefined}
      canEditCourse={isInstructor}
    />
  );
}
