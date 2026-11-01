// 원본: design/source/Courses.dc.html 의 상단 const. 예시 과정·사용자는 비웠다(2026-10-30).
import { parseKst } from '@/lib/time';

export type CourseState = 'live' | 'soon' | 'done';
export type CourseIde = 'Jupyter' | 'VS Code';

export interface CourseSummary {
  id: string;
  title: string;
  state: CourseState;
  /** 'YYYY.MM.DD' */
  start: string;
  /** 같은 해면 'MM.DD', 아니면 'YYYY.MM.DD' */
  end: string;
  ide: string;
  teacher: string;
  progress: number;
  week: string;
  next: string;
  unread: number;
  opensAt?: string;
}

// 과정 단위 역할(서버 course_members) — 목록 카드는 이 역할로 강사용/학습자용 문구를 고른다
export type CourseRole = 'instructor' | 'assistant' | 'learner';
// 목록 API·페이지가 넘기는 항목: 카드 모양 + 내 역할 + 학습자 수
export type CourseListItem = CourseSummary & { role: CourseRole; learners: number };

// 배정·담당 과정 목록 (서버에서 받는다 — 지금은 비어 있다)
export const COURSES: readonly CourseSummary[] = [];

export const PER_PAGE = 6;
export const STAFF_TEXT: Record<CourseState, string> = { live: '교육 중', soon: '교육 예정', done: '교육 완료' };
// 과정별 학습자 수 (서버에서 받는다)
export const LEARNERS: Readonly<Record<string, number>> = {};
export const STATE_TEXT: Record<CourseState, string> = { live: '수강 중', soon: '수강 예정', done: '수강 완료' };
export const STATE_PILL: Record<CourseState, string> = { live: 'pill pill-blue', soon: 'pill', done: 'pill pill-ok' };

export interface Me { init: string; name: string; sub: string }
// 상단 사용자 표시 — 세션 이름에서 만든다
export function meOf(isStaff: boolean, name: string): Me {
  const n = String(name || '').trim() || '사용자';
  return { init: n.charAt(0), name: n, sub: isStaff ? '강사' : '학습자' };
}

/** 과정 만들기 폼 */
export interface NewCourseDraft { title: string; start: string; end: string; ide: string }

// 원본 submit: 상태 판정 기준 시각은 원본의 고정값(2026-10-28T15:00) 대신 지금, 담당 강사는 로그인한 사용자
export function buildNewCourse(n: NewCourseDraft, id: string, teacher: string, now: Date = new Date()): CourseSummary {
  // 과정 기간은 KST 날짜(src/lib/time.ts)
  const NOW = now.getTime();
  const st: CourseState = NOW < parseKst(n.start + 'T00:00') ? 'soon' : (NOW > parseKst(n.end + 'T23:59') ? 'done' : 'live');
  const dot = (v: string) => v.replace(/-/g, '.');
  return {
    id, title: n.title.trim(), state: st, start: dot(n.start), end: n.start.slice(0, 4) === n.end.slice(0, 4) ? dot(n.end).slice(5) : dot(n.end),
    ide: n.ide, teacher: teacher, progress: 0, week: st === 'live' ? '1주차' : '', next: '', unread: 0,
    opensAt: (Number(n.start.slice(5, 7))) + '월 ' + Number(n.start.slice(8, 10)) + '일 09:00부터 들어갈 수 있어요',
  };
}
