import { redirect } from "next/navigation";

// /signup — 안내 사이트의 "무료로 시작하기" 가 여는 주소. 로그인 화면의 강사 가입 폼으로 보낸다
// (가입이 닫혀 있으면 로그인 화면 그대로).
export default function SignupPage() {
  redirect("/login?signup");
}
