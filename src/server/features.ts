import { and, eq } from 'drizzle-orm';
import type { FeatureId, Features } from '@/lib/course/types';
import { CourseError } from './courses';
import { getDb } from './db';
import { courseMembers, courses, type MemberRole } from './db/schema';

// 과정 기능(과정 설정 > 기능) 켜기·끄기를 서버에서 지킨다.
// 꺼진 기능은 학습자만 막는다 — 강사·보조강사는 꺼져 있어도 준비할 수 있다. 소속 확인은 각 도메인 함수가 따로 한다(여기서는 소속이 아니면 막지 않는다).

export const FEATURE_OFF = 'Feature is turned off';

export function courseFeatures(courseId: string): Features | null {
  const r = getDb().select({ features: courses.features }).from(courses).where(eq(courses.id, courseId)).get();
  if (!r) return null;
  return { slides: true, practice: true, quiz: true, files: true, chat: true, tutor: true, ...(r.features ?? {}) };
}

// 소속을 이미 확인한 쪽이 역할을 넘기면 소속을 다시 읽지 않는다(role: 소속이 아니면 null).
export function featureBlockedForRole(courseId: string, role: MemberRole | null | undefined, f: FeatureId): boolean {
  if (role !== 'learner') return false;
  return courseFeatures(courseId)?.[f] === false;
}

export function requireFeatureForRole(courseId: string, role: MemberRole | null | undefined, f: FeatureId): void {
  if (featureBlockedForRole(courseId, role, f)) throw new CourseError(403, FEATURE_OFF);
}

// 이 사람에게 이 기능이 막혀 있는지: 학습자이고 기능이 꺼져 있을 때만 true.
export function featureBlocked(courseId: string, userId: string, f: FeatureId): boolean {
  const m = getDb()
    .select({ role: courseMembers.role })
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
  return featureBlockedForRole(courseId, m?.role, f);
}

export function requireFeature(courseId: string, userId: string, f: FeatureId): void {
  if (featureBlocked(courseId, userId, f)) throw new CourseError(403, FEATURE_OFF);
}
