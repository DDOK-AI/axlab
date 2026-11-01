import { headers } from "next/headers";
import { redirect } from "next/navigation";
import SetupScreen from "@/components/login/SetupScreen";
import { getSiteConfig, publicLegal } from "@/server/config";
import { isLoopbackRequest } from "@/server/peer";
import { ensureSetupCode, isSetupPending, SETUP_PW_MIN } from "@/server/setup";

// 강사 계정 유무는 요청마다 본다.
export const dynamic = "force-dynamic";

// 첫 설정: 강사 계정이 없을 때만. 설정 코드는 서버 시작 안내(터미널)에 나온다 — 화면에는 보이지 않는다.
// 서버 PC 의 브라우저(localhost)에서 열면 코드 칸 없이.
export default async function SetupPage() {
  if (!isSetupPending()) redirect("/login");
  // 코드 파일이 없으면(서버가 도는 중에 지워졌거나 server.ts 없이 띄움) 만들고 로그에 남긴다
  ensureSetupCode();
  const needCode = !isLoopbackRequest(await headers());
  return <SetupScreen minPw={SETUP_PW_MIN} needCode={needCode} legal={publicLegal(getSiteConfig())} />;
}
