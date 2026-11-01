// 로그인 쪽 감사 기록(auth.ts 의 Better Auth 훅이 부른다) — 서버 전체 일(과정 없음, /admin/audit).
// 로그인 성공·실패·로그아웃·비밀번호 변경·강사 가입·외부 로그인 첫 로그인.
// 실패한 로그인은 입력값을 절대 남기지 않는다(아이디 칸에 비밀번호를 치는 일이 흔하다) — 있는 계정이면 그 계정의 이름·id, 없으면 '알 수 없는 사용자'.
// audit → courses → auth 순환을 피해 audit 는 동적 import.
import { eq } from 'drizzle-orm';
import { APIError } from 'better-auth/api';
import { getDb } from './db';
import { users } from './db/schema';

export type AuditUser = { id: string; name: string; isAnonymous?: boolean | null };
export type AuthAuditAction = 'auth.login' | 'auth.login_failed' | 'auth.logout' | 'auth.password_change' | 'auth.instructor_signup' | 'auth.external_first_login';

export const AUTH_SIGN_IN_PATHS = new Set(['/sign-in/email', '/sign-in/username']);
export const UNKNOWN_LOGIN_LABEL = '알 수 없는 사용자';

const asViewer = (u: AuditUser) => ({ userId: u.id, name: u.name, kind: u.isAnonymous ? ('anonymous' as const) : ('account' as const) });

export async function auditAuth(input: { user: AuditUser | null; ip?: string; action: AuthAuditAction; summary: string; meta?: Record<string, unknown> }): Promise<void> {
  const { recordAudit } = await import('./audit');
  const actor = input.user ? asViewer(input.user) : { userId: '', name: UNKNOWN_LOGIN_LABEL, kind: 'anonymous' as const };
  recordAudit({ actor, ip: input.ip, action: input.action, targetType: 'user', targetId: input.user?.id, summary: input.summary, meta: input.meta });
}

/** 실패한 로그인 요청의 아이디(이메일·username)를 Better Auth 와 같게(소문자·trim) 맞춰 본 계정. 없으면 null. 입력값은 돌려주지 않는다. */
export function resolveLoginTarget(body: unknown): { id: string; name: string } | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const db = getDb();
  try {
    if (typeof b.email === 'string' && b.email.trim()) {
      return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.email, b.email.trim().toLowerCase())).get() ?? null;
    }
    if (typeof b.username === 'string' && b.username.trim()) {
      return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.username, b.username.trim().toLowerCase())).get() ?? null;
    }
  } catch {
    // 찾지 못하면 알 수 없는 사용자
  }
  return null;
}

/** 실패한 로그인 한 건: 대상 계정이 있으면 그 이름·targetId, 없으면 '알 수 없는 사용자'. 시도한 사람은 늘 익명(actorUserId 없음). */
export async function auditLoginFailed(body: unknown, ip: string | undefined, method: string): Promise<void> {
  const { recordAudit } = await import('./audit');
  const target = resolveLoginTarget(body);
  recordAudit({
    actor: { userId: '', name: target?.name ?? UNKNOWN_LOGIN_LABEL, kind: 'anonymous' },
    ip,
    action: 'auth.login_failed',
    targetType: 'user',
    targetId: target?.id,
    summary: target ? '이 계정으로 로그인에 실패했어요' : '없는 아이디로 로그인에 실패했어요',
    meta: { method, known: !!target },
  });
}

export const authFailed = (returned: unknown) => returned === undefined || returned instanceof APIError || (returned instanceof Response && !returned.ok);
