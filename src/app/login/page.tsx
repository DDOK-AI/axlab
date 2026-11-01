import { redirect } from "next/navigation";
import LoginScreen from "@/components/login/LoginScreen";
import { isSignupOpen } from "@/server/auth";
import { isSetupPending } from "@/server/setup";
import { safeNextPath } from "@/lib/next-path";
import { getSiteConfig, publicLegal } from "@/server/config";
import { externalLoginErrorMessage, loadProviders, publicProviders } from "@/server/oidc-config";

// 첫 설정 여부(강사 계정 유무)·강사 가입(환경 변수)은 요청마다 본다.
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string | string[]; next?: string | string[]; signup?: string | string[] }> }) {
  // 강사 계정이 아직 없으면 첫 설정부터
  if (isSetupPending()) redirect("/setup");
  const { error, next, signup } = await searchParams;
  const code = Array.isArray(error) ? error[0] : error;
  return (
    <LoginScreen
      startSignup={signup !== undefined}
      signupOpen={isSignupOpen()}
      providers={publicProviders(loadProviders(process.env))}
      authError={externalLoginErrorMessage(code)}
      next={safeNextPath(Array.isArray(next) ? next[0] : next)}
      legal={publicLegal(getSiteConfig())}
    />
  );
}
