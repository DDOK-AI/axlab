import type { Metadata } from "next";
import "./globals.css";
import "@/styles/screens/login.css";
import "@/styles/login-extra.css";
import "@/styles/screens/courses.css";
import "@/styles/screens/main.css";
import "@/styles/ink.css";
import "@/styles/classroom.css";
import { PLATFORM_NAME } from '@/lib/brand';

export const metadata: Metadata = {
  title: PLATFORM_NAME,
  description: "실시간 강의 학습 지원 시스템",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
