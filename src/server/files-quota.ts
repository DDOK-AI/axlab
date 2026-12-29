// 자료 도메인(files.ts)의 저장 공간 한도 — 파일 하나의 상한(AXLAB_MAX_UPLOAD_MB)과 별개로, 디스크가 차지 않게 합계를 막는다.
//  - 학습자(과정 역할 learner — PIN 익명 입장 포함): 과정마다 사람당 합계 AXLAB_UPLOAD_QUOTA_MB(기본 500)
//  - 과정 전체(강사·보조강사 올린 것·교안 포함): AXLAB_COURSE_QUOTA_MB(기본 5120 = 5GB). 스태프 업로드는 과정 한도에만 센다.
// 합계는 DB 의 files.size 로 센다(풀어 둔 HTML 교안 폴더는 원본 zip 크기로만). 실습 자료 묶음(course_materials.size — tar.gz 하나)도
// 과정 합계에 센다. 넘으면 413 'Storage quota exceeded'. files.ts·materials.ts 가 부른다(DB 접근은 이 두 저장 도메인 안).
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { CourseError } from './courses';
import { getDb } from './db';
import { courseMaterials, courseMembers, files } from './db/schema';

export const QUOTA_EXCEEDED = 'Storage quota exceeded';

function envMb(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
export const uploadQuotaMb = () => envMb('AXLAB_UPLOAD_QUOTA_MB', 500);
export const courseQuotaMb = () => envMb('AXLAB_COURSE_QUOTA_MB', 5120);
const bytes = (mb: number) => Math.floor(mb * 1024 * 1024);

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

function usedBytes(db: Db | Tx, courseId: string, ownerId?: string): number {
  const where = ownerId ? and(eq(files.courseId, courseId), eq(files.ownerId, ownerId)) : eq(files.courseId, courseId);
  const own = db.select({ n: sql<number>`coalesce(sum(${files.size}), 0)` }).from(files).where(where).get()?.n ?? 0;
  if (ownerId) return own;
  const materials = db
    .select({ n: sql<number>`coalesce(sum(${courseMaterials.size}), 0)` })
    .from(courseMaterials)
    .where(and(eq(courseMaterials.courseId, courseId), isNotNull(courseMaterials.storagePath)))
    .get()?.n;
  return own + (materials ?? 0);
}

function isLearner(db: Db | Tx, courseId: string, userId: string): boolean {
  const m = db
    .select({ role: courseMembers.role })
    .from(courseMembers)
    .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)))
    .get();
  return m?.role === 'learner';
}

/** 이 사람이 이 과정에 더 올릴 수 있는 바이트(0 이하면 꽉 참). 학습자는 사람 한도와 과정 한도 중 작은 쪽 */
export function quotaRemaining(courseId: string, ownerId: string, db: Db | Tx = getDb()): number {
  const course = bytes(courseQuotaMb()) - usedBytes(db, courseId);
  if (!isLearner(db, courseId, ownerId)) return course;
  return Math.min(course, bytes(uploadQuotaMb()) - usedBytes(db, courseId, ownerId));
}

/** 다 쓴 뒤 DB 에 넣기 직전(같은 트랜잭션 안에서) 다시 확인 — 동시에 올린 파일들이 함께 한도를 넘지 않게 */
export function assertQuota(tx: Db | Tx, courseId: string, ownerId: string, addBytes: number): void {
  if (addBytes > quotaRemaining(courseId, ownerId, tx)) throw new CourseError(413, QUOTA_EXCEEDED);
}
