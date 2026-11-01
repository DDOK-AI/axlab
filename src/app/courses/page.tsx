import { redirect } from "next/navigation";
import CoursesScreen from "@/components/courses/CoursesScreen";
import { isServerOwner } from "@/server/audit";
import { listCourses } from "@/server/courses";
import { canEditOwnName } from "@/server/me";
import { isSetupPending } from "@/server/setup";
import { requireViewerWithUiRole } from "@/server/viewer";

// 첫 설정 여부(DB)를 요청마다 본다 — 빌드 때 미리 그리지 않는다
export const dynamic = "force-dynamic";

export default async function CoursesPage() {
  // 강사 계정이 아직 없으면 첫 설정부터
  if (isSetupPending()) redirect("/setup");
  // 계정 종류(uiRole)는 '과정 만들기'를 보일지만 정한다. 카드별 역할은 과정 소속(course_members)에서 온다.
  const viewer = await requireViewerWithUiRole();
  return <CoursesScreen viewerRole={viewer.uiRole} viewerName={viewer.name} initialCourses={listCourses(viewer.userId)} isOwner={viewer.kind === 'account' && isServerOwner(viewer.userId)} canEditName={viewer.kind === 'anonymous' || canEditOwnName(viewer.userId)} anonymous={viewer.kind === 'anonymous'} hasPassword={viewer.kind === 'account'} />;
}
