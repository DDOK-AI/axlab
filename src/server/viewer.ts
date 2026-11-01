import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ViewerRole } from '@/lib/course/store';
import { getAuth } from './auth';

// 로그인한 사람. 역할은 과정마다 다르므로 여기에 없다(course_members).
export type Viewer = { userId: string; name: string; kind: 'account' | 'anonymous' };

type SessionUser = { id: string; name: string; isAnonymous?: boolean | null; accountKind?: string | null };

async function readSessionUser(): Promise<SessionUser | null> {
  // headers() 를 먼저 — 빌드 중 정적 렌더 시도는 여기서 멈춰 DB·secret 을 건드리지 않는다
  const h = await headers();
  const s = await getAuth().api.getSession({ headers: h });
  return (s?.user as SessionUser | undefined) ?? null;
}

function toViewer(u: SessionUser): Viewer {
  return { userId: u.id, name: u.name, kind: u.isAnonymous ? 'anonymous' : 'account' };
}

// API 용: 세션이 없으면 null(401 응답은 라우트가 정한다).
export async function getViewerOrNull(): Promise<Viewer | null> {
  const u = await readSessionUser();
  return u ? toViewer(u) : null;
}

// 페이지용: 세션이 없으면 /login 으로.
export async function requireViewer(): Promise<Viewer> {
  const v = await getViewerOrNull();
  if (!v) redirect('/login');
  return v;
}

// 임시(과정별 역할 전까지): 이메일로 가입한 강사 계정 → 'staff', 그 외(강사가 만든 계정·PIN 익명) → 'student'.
export async function requireViewerWithUiRole(): Promise<Viewer & { uiRole: ViewerRole }> {
  const u = await readSessionUser();
  if (!u) redirect('/login');
  const uiRole: ViewerRole = !u.isAnonymous && u.accountKind === 'instructor' ? 'staff' : 'student';
  return { ...toViewer(u), uiRole };
}
