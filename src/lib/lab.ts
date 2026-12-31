import type { Ide } from "@/lib/course/types";

// 실습 환경 iframe 주소를 직접 지정하는 고급 설정(override). 보통은 비워 두고 수강생 PC client 로 실습한다.
//   이미 따로 운영하는 실습 서버(JupyterHub 등)를 그대로 띄우고 싶을 때 환경변수 템플릿으로 단다.
//   LAB_IFRAME_URL_JUPYTER / LAB_IFRAME_URL_VSCODE 가 있으면 편집기별로, 없으면 LAB_IFRAME_URL 공통.
//   {courseId} 는 과정 id 로 바뀐다. 예) https://lab.example.com/{courseId}/lab
function resolveOne(courseId: string, ide: Ide): string | undefined {
  const byIde = ide === "vscode" ? process.env.LAB_IFRAME_URL_VSCODE : process.env.LAB_IFRAME_URL_JUPYTER;
  const tpl = byIde || process.env.LAB_IFRAME_URL;
  if (!tpl) return undefined;
  return tpl.replaceAll("{courseId}", encodeURIComponent(courseId));
}

export function resolveLabUrls(courseId: string): Partial<Record<Ide, string>> {
  return { jupyter: resolveOne(courseId, "jupyter"), vscode: resolveOne(courseId, "vscode") };
}

// 과정 실습 방식: LAB_IFRAME_URL* 이 있으면 'url'(그 주소를 그대로 띄운다), 없으면 'client'(수강생 PC client — 내 착석의 실습 출처).
// 과정별 설정 칸(labBackend)은 아직 없다 — 서버 환경 변수로 정한다.
export function labBackendFor(urls: Partial<Record<Ide, string>>): "url" | "client" {
  return urls.jupyter || urls.vscode ? "url" : "client";
}
