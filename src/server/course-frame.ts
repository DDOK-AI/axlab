// 터널 course 프레임(spec "server ↔ client 프로토콜") — 앉은 자리의 client 가 실습 폴더 .env·실습 자료·과정 venv 를 맞추는 데 쓴다.
// 조립(buildCourseFrame)은 여기, 보내기(앉은 자리에만·앉은 사람 몫으로·크기 상한)는 tunnel/hub.ts(course 옵션 — server.ts 가 연결).
// 설정 저장 경로(환경 변수·실습 패키지·관리 키·학습자 키·실습 자료·OpenAI 호환 이름·IDE)가 저장 뒤 notifyCourseChanged 를 부른다.
// env 에 비밀값(과정 env 값·학습자 키·평가 토큰)이 들어 있다 — 로그에는 이름 수·크기만 남긴다.
import { courseEnvValues } from './course-env';
import { courseFeatures } from './features';
import { learnerEnv } from './learner-keys';
import { log } from './log';
import { currentMaterials } from './materials';
import { getPractice, resolvePackages } from './practice';
import { getTunnelHub } from './tunnel/hub';
import type { CourseFrame } from './tunnel/protocol';
import { ENV_TOTAL_MAX_BYTES, utf8Bytes } from '@/lib/course/env';

export type { CourseFrame } from './tunnel/protocol';

/** env 를 더 보태는 공급자 — 평가 제출 주소·토큰(AXLAB_EVAL_URL·AXLAB_EVAL_TOKEN, Task 11). 없으면 null/빈 객체 */
export type CourseEnvSupplier = (courseId: string, userId: string) => Record<string, string> | null | undefined;

const g = globalThis as unknown as { __axlabCourseEnvSuppliers?: Set<CourseEnvSupplier> };
// Next 번들과 server.ts 가 모듈을 따로 읽어도 같은 목록을 보도록 globalThis 에 둔다(hub 와 같은 방식)
const suppliers = (g.__axlabCourseEnvSuppliers ??= new Set());

/** env 공급자를 붙인다. 돌려준 함수로 뗀다 */
export function registerCourseEnvSupplier(fn: CourseEnvSupplier): () => void {
  suppliers.add(fn);
  return () => suppliers.delete(fn);
}

/** env 합계 바이트 — 이름 + 값(UTF-8), 저장 검사(course-env.ts saveEnv)와 같은 셈 */
function envBytes(env: Record<string, string>): number {
  let n = 0;
  for (const [k, v] of Object.entries(env)) n += utf8Bytes(k) + utf8Bytes(v);
  return n;
}

/** 그 사람(userId)이 그 과정 자리에 앉았을 때 받을 프레임. 권한 확인 없음 — 허브가 지금 앉은 사람으로만 부른다.
 *  env = 과정 env + 그 사람의 학습자 키 + 공급자(평가). 합계가 ENV_TOTAL_MAX_BYTES 를 넘으면 자르지 않고 env: null("지금 줄 수 없음" —
 *  client 는 있는 .env 를 그대로 둔다, 오류 로그). 변수가 하나도 없으면 env: {}(빈 .env).
 *  과정의 실습 기능이 꺼져 있으면 practice·materials 는 null(자료 내려받기 라우트도 그때 404). */
export function buildCourseFrame(courseId: string, userId: string): CourseFrame {
  const env: Record<string, string> = { ...courseEnvValues(courseId), ...learnerEnv(courseId, userId) };
  for (const fn of suppliers) {
    try {
      Object.assign(env, fn(courseId, userId) ?? {});
    } catch (e) {
      // 공급자 오류 문구엔 토큰 조각이 섞일 수 있다 — 종류 이름만
      log.error('[course-frame] env supplier failed', { courseId, error: e instanceof Error ? e.name : typeof e });
    }
  }
  const bytes = envBytes(env);
  const tooBig = bytes > ENV_TOTAL_MAX_BYTES;
  if (tooBig) log.error('[course-frame] env too large — sent without env', { courseId, userId, names: Object.keys(env).length, bytes, max: ENV_TOTAL_MAX_BYTES });

  // 실습 기능이 꺼지면 앉은 사람이 강사·보조강사여도 null(결정: 자리는 과정 단위로 같은 상태 — 자료 라우트도 역할 없이 404)
  const practiceOn = courseFeatures(courseId)?.practice !== false;
  let practice: CourseFrame['practice'] = null;
  let materials: CourseFrame['materials'] = null;
  if (practiceOn) {
    const p = getPractice(courseId);
    practice = { preset: p.preset, packages: resolvePackages(p) };
    const m = currentMaterials(courseId);
    if (m) materials = { version: m.version, sha256: m.sha256, size: m.size };
  }
  // 평가 주소는 비밀값이 아니고 짧다 — env 를 못 줄 때도 알린다
  const evalUrl = env.AXLAB_EVAL_URL;
  return { t: 'course', env: tooBig ? null : env, materials, practice, eval: evalUrl ? { url: evalUrl } : null };
}

/** 과정 설정이 바뀌었다 — 그 과정에 앉은 자리마다 그 사람의 course 프레임을 다시 보낸다. 저장 경로를 실패시키지 않는다. */
export function notifyCourseChanged(courseId: string): void {
  try {
    getTunnelHub()?.refreshCourse(courseId);
  } catch (e) {
    log.error('[course-frame] notify failed', { courseId, error: (e as Error).message });
  }
}
