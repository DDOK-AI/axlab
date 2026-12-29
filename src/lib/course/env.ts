// 과정 환경 변수 규칙(spec F3) — 서버(src/server/course-env.ts)와 과정 설정 화면이 같은 규칙으로 검사한다. 서버 의존 없음.

export const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const ENV_MAX_ROWS = 50;
/** 값 하나 최대 바이트(UTF-8) */
export const ENV_VALUE_MAX_BYTES = 4096;
/** 이름 + 값 합계 최대 바이트 — course 프레임(제어 프레임 상한 128KB) 안에 들도록 */
export const ENV_TOTAL_MAX_BYTES = 64 * 1024;

/** 시스템·실습 환경이 쓰는 이름 — 과정 환경 변수로 저장하지 않는다. client 가 교육생 PC 에서 막는 이름(course_apply._BLOCKED:
 * IDE 자식 환경 허용 목록 — 로캘·터미널·Windows 시스템 이름 포함, 사람별 상태 IPYTHONDIR·HISTFILE)과 같다 — 여기서 받아 주면
 * 교육생 PC 에서 조용히 빠진다. 목록은 tests/fixtures/reserved-env.json 과 같아야 한다(TS·Python 시험이 둘 다 본다). */
export const RESERVED_ENV: readonly string[] = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'LANG', 'TERM', 'TZ', 'TMPDIR', 'TEMP', 'TMP',
  'VIRTUAL_ENV', 'NODE_OPTIONS', 'IPYTHONDIR', 'HISTFILE',
  'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMDRIVE', 'WINDIR',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
  'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH', 'COMPUTERNAME', 'OS',
  'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432', 'NUMBER_OF_PROCESSORS',
  'OPENROUTER_API_KEY',
  // RunPod 실습 이미지가 쓰는 이름(이미지 README — 작업 보존·인증·허용 출처)
  'PASSWORD', 'HASHED_PASSWORD', 'CS_TRUSTED_ORIGINS',
];
/** 이 접두사로 시작하는 이름도 예약: AXLAB 이 넣을 자리(AXLAB_ — 지금은 비어 있음), 설치기·인터프리터·로더·IDE 설정
 * (UV_·PIP_ — 패키지 주소를 바꿈, PYTHON — PYTHONPATH·PYTHONSTARTUP 등 시작 코드, LD_·DYLD_ — 라이브러리 주입, JUPYTER_·CONDA_), 로캘(LC_),
 * RunPod 실습 이미지 예약(WS_ — 자료·작업 보존 주소, LMS_ — 허용 출처·부팅 설정, RUNPOD_ — RunPod 가 넣는 값) */
export const RESERVED_ENV_PREFIXES: readonly string[] = ['AXLAB_', 'UV_', 'PIP_', 'PYTHON', 'LD_', 'DYLD_', 'JUPYTER_', 'CONDA_', 'LC_', 'WS_', 'LMS_', 'RUNPOD_'];

/** 예약 이름인지. openaiCompat(학습자 .env 에 OPENAI_* 도 넣기)이 켜져 있으면 OPENAI_ 로 시작하는 이름도 예약 */
export function isReservedEnv(name: string, opts: { openaiCompat?: boolean } = {}): boolean {
  return RESERVED_ENV.includes(name) || RESERVED_ENV_PREFIXES.some((p) => name.startsWith(p)) || (!!opts.openaiCompat && name.startsWith('OPENAI_'));
}

/** 과정 설정 환경 변수 목록: 예약 목록이 넓어지기 전에 저장된 이름(서버 EnvItem.reserved) 옆 안내 */
export const ENV_RESERVED_NOTE = '예약된 이름이라 전달되지 않아요';

export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** 과정 설정 화면: 저장 상태 비교용 스냅샷. keep 행(저장된 값을 아직 받지 않음)은 값 대신 ENV_KEEP_MARK — "값 보기"로 값을 받으면 행과 스냅샷을 함께 채운다 */
export interface EnvRowLike {
  k: string;
  v: string;
  keep?: boolean;
}
export const ENV_KEEP_MARK = '\u0000keep';
export const envSnapshot = (rows: readonly EnvRowLike[]): string =>
  JSON.stringify(rows.filter((r) => r.k.trim() || r.v || r.keep).map((r) => [r.k.trim(), r.keep ? ENV_KEEP_MARK : r.v]));
