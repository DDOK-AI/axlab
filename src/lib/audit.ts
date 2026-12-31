// 감사 기록 — 서버(src/server/audit.ts)와 화면(과정 설정 "감사 기록"·/admin/audit·학습 화면 "내 실습 칸을 연 기록")이 함께 쓰는 모양·이름.
// 서버 의존 없음(브라우저 번들에 들어간다).
import { kstStamp, parseKst } from './time';

// 동작 이름(spec F7 목록). 화면 이름은 AUDIT_ACTION_LABEL.
export const AUDIT_ACTIONS = [
  // 서버 전체
  'setup.first',
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.password_reset',
  'auth.password_change',
  'auth.instructor_signup',
  'auth.external_first_login',
  // PIN 입장(과정 범위 — 없는 PIN 실패는 서버 범위)
  'auth.pin_join',
  'auth.pin_failed',
  // 과정
  'course.create',
  'course.settings',
  'course.pin_reissue',
  'course.entry_password',
  'course.env_saved',
  'course.env_revealed',
  'course.practice_saved',
  // 명단
  'roster.add',
  'roster.remove',
  'roster.assistant_perms',
  // 키·환경
  'keys.admin_save',
  'keys.admin_delete',
  'keys.learner_issue',
  'keys.learner_revoke',
  'keys.runpod_saved',
  'keys.runpod_removed',
  // RunPod 실습
  'runpod.settings_saved',
  'runpod.pyproject_saved',
  'runpod.start',
  'runpod.start_all',
  'runpod.schedule_start',
  'runpod.schedule_stop',
  'runpod.stop_all',
  'runpod.pod_open',
  'runpod.pod_open_failed',
  'runpod.pod_stop',
  'runpod.volume_create',
  'runpod.volume_delete',
  'runpod.budget_block',
  'runpod.pod_not_ready',
  'runpod.stop_failed',
  'runpod.key_problem',
  'runpod.volume_orphan_notice',
  // 자료
  'materials.upload',
  'materials.delete',
  'slides.upload',
  'slides.delete',
  'ink.clear_page',
  'ink.cleared_by_deck_replace',
  'files.upload',
  'files.delete',
  // 퀴즈
  'quiz.publish',
  'quiz.close',
  // 실습 칸·자리
  'lab.staff_open',
  'seat.sit',
  'seat.discard',
  // 채팅
  'chat.delete',
] as const;
// 예약 이름(기능이 아직 없음 — 그 기능을 만들 때 연결): roster.assistant_perms(보조강사 권한 바꾸기), chat.delete(채팅 관리자 삭제).

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
  'setup.first': '첫 설정',
  'auth.login': '로그인',
  'auth.login_failed': '로그인 실패',
  'auth.logout': '로그아웃',
  'auth.password_reset': '비밀번호 초기화',
  'auth.password_change': '비밀번호 변경',
  'auth.instructor_signup': '강사 가입',
  'auth.external_first_login': '외부 로그인 첫 로그인',
  'auth.pin_join': 'PIN 입장',
  'auth.pin_failed': 'PIN 입장 실패',
  'course.create': '과정 만들기',
  'course.settings': '과정 설정 변경',
  'course.pin_reissue': 'PIN 재발급',
  'course.entry_password': '입장 비밀번호 변경',
  'course.env_saved': '환경 변수 저장',
  'course.env_revealed': '환경 변수 값 보기',
  'course.practice_saved': '실습 패키지 설정',
  'roster.add': '명단 추가',
  'roster.remove': '명단에서 빼기',
  'roster.assistant_perms': '보조강사 권한 변경',
  'keys.admin_save': '관리 키 저장',
  'keys.admin_delete': '관리 키 삭제',
  'keys.learner_issue': '수강생 키 발급',
  'keys.learner_revoke': '수강생 키 회수',
  'keys.runpod_saved': 'RunPod 관리 키 저장',
  'keys.runpod_removed': 'RunPod 관리 키 삭제',
  'runpod.settings_saved': 'RunPod 실습 설정',
  'runpod.pyproject_saved': 'RunPod 실습 환경 파일',
  'runpod.start': 'RunPod 실습 시작',
  'runpod.start_all': 'RunPod 실습 모두 시작',
  'runpod.schedule_start': 'RunPod 예약 시작',
  'runpod.schedule_stop': 'RunPod 예약 종료',
  'runpod.stop_all': 'RunPod 실습 모두 정지',
  'runpod.pod_open': 'RunPod 실습 환경 열기',
  'runpod.pod_open_failed': 'RunPod 실습 환경 열기 실패',
  'runpod.volume_create': 'RunPod 네트워크 볼륨 만들기',
  'runpod.volume_delete': 'RunPod 네트워크 볼륨 지우기',
  'runpod.pod_stop': 'RunPod 실습 환경 정지',
  'runpod.budget_block': 'RunPod 예산 초과',
  'runpod.pod_not_ready': 'RunPod 실습 환경 준비 안 됨',
  'runpod.stop_failed': 'RunPod 실습 환경 정지 실패',
  'runpod.key_problem': 'RunPod 관리 키 문제',
  'runpod.volume_orphan_notice': 'RunPod 남은 볼륨 알림',
  'materials.upload': '실습 자료 올리기',
  'materials.delete': '실습 자료 지우기',
  'slides.upload': '교안 올리기',
  'slides.delete': '교안 지우기',
  'ink.clear_page': '판서 지우기',
  'ink.cleared_by_deck_replace': '교안 바꾸며 판서 지움',
  'files.upload': '자료 올리기',
  'files.delete': '자료 지우기',
  'quiz.publish': '퀴즈 공개',
  'quiz.close': '퀴즈 마감',
  'lab.staff_open': '실습 칸 열기',
  'seat.sit': '자리 앉기',
  'seat.discard': '자리 폐기',
  'chat.delete': '채팅 메시지 삭제',
};

/** 서버 범위(/admin/audit)에 나오는 동작 — 과정에 속하지 않는 일 */
export const SERVER_AUDIT_ACTIONS: AuditAction[] = ['setup.first', 'auth.login', 'auth.login_failed', 'auth.logout', 'auth.password_change', 'auth.instructor_signup', 'auth.external_first_login', 'auth.pin_failed', 'runpod.volume_orphan_notice'];
/** 과정 범위(과정 설정 "감사 기록")에 나오는 동작 — PIN 입장 실패는 양쪽(있는 PIN 이면 과정, 없는 PIN 이면 서버) */
export const COURSE_AUDIT_ACTIONS: AuditAction[] = AUDIT_ACTIONS.filter((a) => a === 'auth.pin_failed' || a === 'runpod.volume_orphan_notice' || !SERVER_AUDIT_ACTIONS.includes(a));

export const auditActionLabel = (a: string): string => AUDIT_ACTION_LABEL[a as AuditAction] ?? a;

export type AuditActorKind = 'instructor' | 'assistant' | 'learner' | 'anonymous' | 'system';
export const AUDIT_KIND_LABEL: Record<AuditActorKind, string> = { instructor: '강사', assistant: '보조강사', learner: '수강생', anonymous: '익명', system: '시스템' };

/** GET /api/courses/<id>/audit · /api/admin/audit 의 항목 */
export interface AuditItemDto {
  id: string;
  at: number;
  actorUserId: string | null;
  actorLabel: string;
  actorKind: AuditActorKind;
  ip: string | null;
  courseId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  meta: Record<string, unknown> | null;
}

/** GET /api/me/lab-opens 의 항목 */
export interface LabOpenDto {
  at: number;
  by: string;
  courseId: string | null;
}

export interface AuditFilter {
  /** 'YYYY-MM-DD'(KST, 그날 0시부터) — 빈 값이면 제한 없음 */
  from: string;
  /** 'YYYY-MM-DD'(KST, 그날 끝까지) */
  to: string;
  /** 동작 이름 — 빈 값이면 전부 */
  action: string;
  /** 사람(사용자 id) — 빈 값이면 전부 */
  actor: string;
}

export const EMPTY_AUDIT_FILTER: AuditFilter = { from: '', to: '', action: '', actor: '' };

const DAY_MS = 86_400_000;

/** 필터 → 조회 질의(epoch ms). cursor 를 주면 다음 쪽. */
export function auditQueryString(f: AuditFilter, cursor?: string | null): string {
  const q = new URLSearchParams();
  const from = f.from ? parseKst(f.from) : NaN;
  const to = f.to ? parseKst(f.to) : NaN;
  if (Number.isFinite(from)) q.set('from', String(from));
  if (Number.isFinite(to)) q.set('to', String(to + DAY_MS - 1));
  if (f.action) q.set('action', f.action);
  if (f.actor) q.set('actorId', f.actor);
  if (cursor) q.set('cursor', cursor);
  const s = q.toString();
  return s ? '?' + s : '';
}

export const auditStamp = (at: number) => kstStamp(at);
