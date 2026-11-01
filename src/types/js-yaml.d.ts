// js-yaml 4.x 는 타입을 함께 내지 않는다 — 우리가 쓰는 부분만 선언한다(@types 패키지를 더하지 않으려고).
declare module 'js-yaml' {
  export class YAMLException extends Error {
    reason: string;
    mark?: { line: number; column: number };
  }
  export const FAILSAFE_SCHEMA: unknown;
  export const JSON_SCHEMA: unknown;
  export const CORE_SCHEMA: unknown;
  export const DEFAULT_SCHEMA: unknown;
  export function load(text: string, opts?: { schema?: unknown; json?: boolean; filename?: string }): unknown;
}
