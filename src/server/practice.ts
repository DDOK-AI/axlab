// 실습 패키지(spec F5) — 과정의 IDE·패키지 묶음·직접 추가 요구사항. client 가 과정별 venv 에 uv 로 설치한다(Task 9).
// 묶음 표·요구사항 검사는 화면과 함께 src/lib/course/practice.ts. 저장은 강사만, 감사 course.practice_saved.
// IDE 는 과정 PATCH(`courses.ts updateCourse` — 같은 감사 이름·같은 알림)만 바꾼다. 여기서는 읽기만.
import { eq } from 'drizzle-orm';
import { recordAudit } from './audit';
import { notifyCourseChanged } from './course-frame';
import { CourseError, requireCourseRole } from './courses';
import { getDb } from './db';
import { courses } from './db/schema';
import type { Viewer } from './viewer';
import type { Ide } from '@/lib/course/types';
import { PRACTICE_EXTRA_MAX, isPracticePreset, requirementProblem, validateRequirement, type PracticePreset } from '@/lib/course/practice';

export { resolvePackages, validateRequirement } from '@/lib/course/practice';

export interface Practice {
  ide: Ide;
  preset: PracticePreset;
  extra: string[];
}

export function getPractice(courseId: string): Practice {
  const r = getDb()
    .select({ ide: courses.ide, preset: courses.practicePreset, extra: courses.practiceExtra })
    .from(courses)
    .where(eq(courses.id, courseId))
    .get();
  if (!r) throw new CourseError(404, 'Course not found');
  return { ide: r.ide === 'vscode' ? 'vscode' : 'jupyter', preset: isPracticePreset(r.preset) ? r.preset : 'base', extra: Array.isArray(r.extra) ? r.extra : [] };
}

/** 화면·API 용 조회 — 그 과정 강사·보조강사만(아니면 403) */
export function getPracticeFor(viewer: Viewer, courseId: string): Practice {
  requireCourseRole(courseId, viewer.userId, ['instructor', 'assistant']);
  return getPractice(courseId);
}

export const KERNEL_FIXED = 'ipykernel is fixed by the preset';

/** 직접 추가 줄 검사: 빈 줄은 뺀다. 형식이 틀린 줄이 있으면 400(그 줄을 문구에), 50줄 넘으면 400, 같은 줄이 두 번이면 하나만 */
export function cleanExtra(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new CourseError(400, 'Invalid extra');
  const out: string[] = [];
  for (const line of raw) {
    if (typeof line !== 'string') throw new CourseError(400, 'Invalid extra');
    if (!line.trim()) continue;
    const ok = validateRequirement(line);
    if (!ok) throw new CourseError(400, requirementProblem(line) === 'kernel' ? KERNEL_FIXED : `Invalid requirement: ${line.trim().slice(0, 80)}`);
    if (!out.includes(ok)) out.push(ok);
  }
  if (out.length > PRACTICE_EXTRA_MAX) throw new CourseError(400, `Too many requirements (max ${PRACTICE_EXTRA_MAX})`);
  return out;
}

/** 준 칸만 바꾼다(preset·extra). IDE 는 과정 PATCH 로 — 여기로 오면 400 */
export function savePractice(viewer: Viewer, courseId: string, p: { preset?: unknown; extra?: unknown; ide?: unknown }, opts: { ip?: string } = {}): Practice {
  requireCourseRole(courseId, viewer.userId, ['instructor']);
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new CourseError(400, 'Invalid body');
  if (p.ide !== undefined) throw new CourseError(400, 'Change ide with the course settings');
  const cur = getPractice(courseId);
  const set: Partial<typeof courses.$inferInsert> = {};
  if (p.preset !== undefined) {
    if (!isPracticePreset(p.preset)) throw new CourseError(400, 'Invalid preset');
    set.practicePreset = p.preset;
  }
  if (p.extra !== undefined) set.practiceExtra = cleanExtra(p.extra);

  const changed: string[] = [];
  if (set.practicePreset !== undefined && set.practicePreset !== cur.preset) changed.push('preset');
  if (set.practiceExtra !== undefined && JSON.stringify(set.practiceExtra) !== JSON.stringify(cur.extra)) changed.push('extra');
  if (!changed.length) return cur;

  getDb().update(courses).set(set).where(eq(courses.id, courseId)).run();
  const next = getPractice(courseId);
  recordAudit({
    actor: viewer,
    ip: opts.ip,
    courseId,
    action: 'course.practice_saved',
    targetType: 'course',
    targetId: courseId,
    summary: `실습 패키지 설정을 바꿨어요 (${changed.length}개 항목)`,
    meta: { changed, preset: next.preset, extraCount: next.extra.length },
  });
  notifyCourseChanged(courseId);
  // 프리셋이 바뀌면 RunPod 프리셋 pyproject 도 바뀐다 — S3 보존 과정이면 미리 올리기(runpod/delivery.ts, 순환 import 를 피해 늦게)
  void import('./runpod/delivery').then((d) => d.kickDeliveryUpload(courseId)).catch(() => {});
  return next;
}
