import { eq } from 'drizzle-orm';
import { cleanDisplayName } from './auth';
import { CourseError } from './courses';
import { getDb } from './db';
import { courseMembers, users } from './db/schema';

// 내 표시 이름 바꾸기(PATCH /api/me). 강사 계정, 그리고 어느 과정에서도 수강생이 아닌 보조강사 본인 계정만.
// 수강생 이름은 강사가 명단에서 정한다. PIN 익명 사용자의 닉네임은 Better Auth /update-user(src/server/auth.ts).

export function canEditOwnName(userId: string): boolean {
  const db = getDb();
  const u = db.select({ kind: users.accountKind, anon: users.isAnonymous }).from(users).where(eq(users.id, userId)).get();
  if (!u || u.anon) return false;
  if (u.kind === 'instructor') return true;
  const roles = db.select({ role: courseMembers.role }).from(courseMembers).where(eq(courseMembers.userId, userId)).all().map((r) => r.role);
  return roles.includes('assistant') && !roles.includes('learner');
}

export function updateOwnName(userId: string, raw: unknown): { name: string } {
  if (!canEditOwnName(userId)) throw new CourseError(403, 'Name is set by the instructor');
  const name = cleanDisplayName(raw);
  if (!name) throw new CourseError(400, 'Invalid name');
  getDb().update(users).set({ name, updatedAt: new Date() }).where(eq(users.id, userId)).run();
  return { name };
}
