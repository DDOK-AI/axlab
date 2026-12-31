import { headers } from "next/headers";
import { redirect } from "next/navigation";
import PairScreen from "@/components/pair/PairScreen";
import { listCourses, CourseError } from "@/server/courses";
import { pairPath, previewPairCode, type PairPreview } from "@/server/devices";
import { clientIp } from "@/server/peer";
import { getViewerOrNull } from "@/server/viewer";

// 세션·코드는 요청마다 본다.
export const dynamic = "force-dynamic";

// 자리 페어링: 수강생 PC 의 client 가 연다. 로그인 전이면 기존 로그인(PIN 입장 포함)을 거쳐 이 화면으로 돌아온다(?next=).
// 코드를 여기서 쓰지는 않는다 — "이 자리에 앉기" 버튼(POST /api/devices/pair)만 페어링한다.
export default async function PairPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const raw = (await searchParams).code;
  const first = Array.isArray(raw) ? raw[0] : raw;
  const code = typeof first === "string" && first.length <= 32 ? first : "";
  const self = pairPath(code);
  const loginHref = "/login?next=" + encodeURIComponent(self);

  const v = await getViewerOrNull();
  if (!v) redirect(loginHref);

  let device: PairPreview | null = null;
  let problem: "invalid" | "limited" | null = null;
  try {
    device = previewPairCode(code, v.userId, { ip: clientIp(await headers()) });
    if (!device) problem = "invalid";
  } catch (e) {
    if (!(e instanceof CourseError && e.status === 429)) throw e;
    problem = "limited";
  }
  const courses = device ? listCourses(v.userId).map((c) => ({ id: c.id, title: c.title })) : [];
  return <PairScreen code={code} device={device} problem={problem} courses={courses} viewerName={v.name} loginHref={loginHref} />;
}
