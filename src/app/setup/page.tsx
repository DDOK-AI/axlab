import { redirect } from "next/navigation";
import SetupScreen from "@/components/login/SetupScreen";
import { getSiteConfig, publicLegal } from "@/server/config";
import { ensureSetupCode, isSetupPending, SETUP_PW_MIN } from "@/server/setup";

// 강사 계정 유무는 요청마다 본다.
export const dynamic = "force-dynamic";

// 첫 설정: 강사 계정이 없을 때만. 설정 코드는 서버 시작 안내(터미널)에 나온다 — 화면에는 보이지 않는다.
// 배너의 링크(/setup#code=…)로 열면 코드 칸이 채워진다(# 뒤는 서버로 가지 않는다).
export default async function SetupPage() {
  if (!isSetupPending()) redirect("/login");
  // 코드 파일이 없으면(서버가 도는 중에 지워졌거나 server.ts 없이 띄움) 만들고 로그에 남긴다
  ensureSetupCode();
  return <SetupScreen minPw={SETUP_PW_MIN} legal={publicLegal(getSiteConfig())} />;
}
