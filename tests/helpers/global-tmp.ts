import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

// 테스트 실행 하나의 임시 폴더 — withTempDb 가 이 안에 만든다(tests/helpers/db.ts).
// 파일 cleanup 뒤에 늦게 도는 타이머·요청이 getDb() 로 폴더를 다시 만들어도, 실행이 끝나면 통째로 지운다.
declare module 'vitest' {
  export interface ProvidedContext {
    axlabTestTmp: string;
  }
}

export default function setup(project: TestProject) {
  const dir = mkdtempSync(join(tmpdir(), 'axlab-test-run-'));
  project.provide('axlabTestTmp', dir);
  return () => rmSync(dir, { recursive: true, force: true });
}
