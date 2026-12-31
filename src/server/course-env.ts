// 과정 환경 변수(spec F3) — 수강생 실습 폴더의 .env 로 전달되는 이름·값. 값은 secrets.ts 로 암호화해 둔다.
// 권한: 목록(이름·값 있음)은 강사·보조강사, 값 보기(reveal)와 저장은 강사만(과정 설정 저장과 같은 규칙).
// 값은 강사 화면의 "값 보기"에서만 평문으로 나간다(수강생에게는 어차피 .env 로 가는 값). 로그·감사에는 이름만.
import { asc, eq } from 'drizzle-orm';
import { recordAudit } from './audit';
import { notifyCourseChanged } from './course-frame';
import { CourseError, requireCourseRole } from './courses';
import { getDb } from './db';
import { courseEnv, courses } from './db/schema';
import { open, seal } from './secrets';
import type { Viewer } from './viewer';
import { ENV_MAX_ROWS, ENV_NAME_RE, ENV_TOTAL_MAX_BYTES, ENV_VALUE_MAX_BYTES, isReservedEnv, utf8Bytes } from '@/lib/course/env';

export { RESERVED_ENV, isReservedEnv } from '@/lib/course/env';

export interface EnvItem {
  name: string;
  /** 저장된 값을 지금 비밀값으로 풀 수 있음. false 면(비밀값이 바뀐 경우) 다시 저장해야 한다 */
  hasValue: boolean;
  /** reveal 일 때만 */
  value?: string;
  /** 예약 이름(예약 목록이 넓어지기 전에 저장된 값) — 저장은 남지만 수강생 PC·RunPod 파드에는 전달되지 않는다(화면: ENV_RESERVED_NOTE) */
  reserved?: true;
}

/** 저장 요청의 한 줄: value 를 주면 그 값, value 없이 keep 이면 이미 저장된 값을 그대로(가려진 채 저장해도 지워지지 않게) */
export interface EnvSaveRow {
  name: string;
  value?: string;
  keep?: true;
}

function readRows(courseId: string) {
  return getDb().select().from(courseEnv).where(eq(courseEnv.courseId, courseId)).orderBy(asc(courseEnv.position)).all();
}

/** reveal 은 강사만이고 감사 `course.env_revealed` 한 줄(meta 는 값이 풀린 이름 목록만 — 값 없음). 풀린 값이 없으면 기록하지 않는다 */
export function getEnv(viewer: Viewer, courseId: string, opts: { reveal?: boolean; ip?: string } = {}): EnvItem[] {
  requireCourseRole(courseId, viewer.userId, opts.reveal ? ['instructor'] : ['instructor', 'assistant']);
  const items = readRows(courseId).map((r) => {
    const plain = open(courseId, 'env', r.name, r.valueEnc);
    const item: EnvItem = { name: r.name, hasValue: plain !== null };
    if (isReservedEnv(r.name)) item.reserved = true;
    if (opts.reveal && plain !== null) item.value = plain;
    return item;
  });
  const names = items.filter((i) => i.value !== undefined).map((i) => i.name);
  if (opts.reveal && names.length) {
    recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'course.env_revealed', targetType: 'course', targetId: courseId, summary: `환경 변수 값을 열어 봤어요 (${names.length}개)`, meta: { names } });
  }
  return items;
}

/** 과정 env 이름 → 값(course 프레임·RunPod 파드 env 조립용, 권한 확인 없음 — 서버 안에서만). 풀 수 없는 값·예약 이름(예약 목록이 넓어지기 전에 저장된 것)은 뺀다 */
export function courseEnvValues(courseId: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of readRows(courseId)) {
    if (isReservedEnv(r.name)) continue;
    const plain = open(courseId, 'env', r.name, r.valueEnc);
    if (plain !== null) out[r.name] = plain;
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 저장할 목록 전체(순서 = 화면 순서)로 바꾼다. 목록에 없는 이름은 지운다 */
export function saveEnv(viewer: Viewer, courseId: string, rows: readonly EnvSaveRow[], opts: { ip?: string } = {}): EnvItem[] {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (!Array.isArray(rows)) throw new CourseError(400, 'Invalid env');
  if (rows.length > ENV_MAX_ROWS) throw new CourseError(400, `Too many env vars (max ${ENV_MAX_ROWS})`);
  const db = getDb();
  const course = db.select({ openaiCompat: courses.openaiCompat }).from(courses).where(eq(courses.id, courseId)).get();
  if (!course) throw new CourseError(404, 'Course not found');
  const existing = new Map(readRows(courseId).map((r) => [r.name, r.valueEnc]));

  const seen = new Set<string>();
  let total = 0;
  const next: { name: string; valueEnc: string }[] = [];
  // 라우트가 받은 JSON 그대로 올 수 있다 — 모양은 여기서 검사
  for (const raw of rows as readonly unknown[]) {
    if (!isObj(raw) || typeof raw.name !== 'string') throw new CourseError(400, 'Invalid env');
    const name = raw.name;
    if (!ENV_NAME_RE.test(name)) throw new CourseError(400, 'Invalid env name');
    // 예약 이름은 새로 넣지 못한다. 예약 목록이 넓어지기 전에 저장된 것은 그대로 두기(keep)만 된다(전달은 안 됨 — getEnv reserved)
    if (isReservedEnv(name, { openaiCompat: course.openaiCompat }) && !(raw.keep === true && raw.value === undefined && existing.has(name) && isReservedEnv(name)))
      throw new CourseError(400, 'Reserved env name');
    if (seen.has(name)) throw new CourseError(400, 'Duplicate env name');
    seen.add(name);
    let value: string;
    let valueEnc: string;
    if (raw.value !== undefined) {
      if (typeof raw.value !== 'string' || raw.value.includes('\0')) throw new CourseError(400, 'Invalid env value');
      value = raw.value;
      valueEnc = seal(courseId, 'env', name, value);
    } else if (raw.keep === true) {
      const enc = existing.get(name);
      const plain = enc === undefined ? null : open(courseId, 'env', name, enc);
      // 저장된 적 없거나 지금 비밀값으로 풀 수 없으면 값을 다시 넣어야 한다
      if (enc === undefined || plain === null) throw new CourseError(400, 'Env value must be entered again');
      value = plain;
      valueEnc = enc;
    } else throw new CourseError(400, 'Invalid env value');
    const bytes = utf8Bytes(value);
    if (bytes > ENV_VALUE_MAX_BYTES) throw new CourseError(413, 'Env value too large');
    total += utf8Bytes(name) + bytes;
    if (total > ENV_TOTAL_MAX_BYTES) throw new CourseError(413, 'Env vars too large in total');
    next.push({ name, valueEnc });
  }

  db.transaction((tx) => {
    tx.delete(courseEnv).where(eq(courseEnv.courseId, courseId)).run();
    if (next.length) tx.insert(courseEnv).values(next.map((r, i) => ({ courseId, name: r.name, valueEnc: r.valueEnc, position: i }))).run();
  });
  // 감사에는 이름 목록만(값 없음)
  const names = next.map((r) => r.name);
  recordAudit({ actor: viewer, ip: opts.ip, courseId, action: 'course.env_saved', targetType: 'course', targetId: courseId, summary: `환경 변수를 저장했어요 (${names.length}개)`, meta: { names } });
  notifyCourseChanged(courseId);
  return getEnv(viewer, courseId);
}

