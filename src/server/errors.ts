import { CourseError } from './courses';

// 도메인 오류 분류(HTTP 라우트·소켓 공통). 도메인 오류면 { status, error }, 아니면 null —
// null 일 때 무엇을 할지(HTTP 는 다시 던져 500, 소켓은 'Internal error'·500 + 로그)는 전송마다 정한다.
export interface DomainError {
  status: CourseError['status'];
  error: string;
  // 오류에 덧붙는 정보(예: 409 판서 삭제 확인의 개수)
  extra?: Record<string, unknown>;
}

export function classifyDomainError(e: unknown): DomainError | null {
  return e instanceof CourseError ? { status: e.status, error: e.message, ...(e.extra ? { extra: e.extra } : {}) } : null;
}
