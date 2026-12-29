// 구조화 로그 + 비밀값 가림 — 서버 운영 로그의 유일한 출구(시작 배너는 사람용 console 출력 그대로).
// 한 줄 = JSON 하나(ts·level·msg·fields). 파일 싱크 AXLAB_DATA_DIR/logs/axlab.log, 크기 상한에서 회전(기본 10MB × 5개).
// 파일 쓰기는 비동기 이어 쓰기 스트림 하나(fs.createWriteStream, 'a') — 요청마다 접근 로그 한 줄이 이벤트 루프를 막지 않게.
//   크기는 열 때 한 번 stat 하고 이후 쓴 바이트로 센다. 상한을 넘으면 스트림을 닫은 뒤(Windows 는 열린 파일 이름을 못 바꾼다) 회전하고,
//   그동안 온 줄은 모아 두었다가 새 파일에 쓴다. flushLog() 는 지금까지의 줄이 파일에 다 써질 때까지 기다린다(종료·시험).
// 환경 변수: AXLAB_LOG_LEVEL(debug|info|warn|error, 기본 info), AXLAB_LOG_MAX_BYTES(기본 10MB), AXLAB_LOG_FILES(회전본 개수, 기본 5).
// 의존성 없음(Node fs). 로거는 절대 던지지 않는다.
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './db';

export const REDACTED = '[가림]';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

// 키 이름: 낱말(camelCase·snake·kebab 경계)로 쪼개 본다 — statusCode·keyboard·tokenCount 는 남기고 apiKey·setupCode·x-api-key 는 가린다
const STRONG_WORDS = new Set(['password', 'passwd', 'secret', 'authorization', 'cookie', 'credential', 'credentials', 'bearer', 'jwt', 'otp', 'pin']);
const TOKEN_SAFE_NEXT = new Set(['count', 'limit', 'usage', 'type']);
const KEYCODE_ALLOW = new Set(['statuscode', 'errorcode', 'exitcode', 'itemkey', 'keycount', 'sortkey', 'messagekey', 'ruletype']);

function isSecretKey(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (!words.length) return false;
  const joined = words.join('');
  if (/apikey|privatekey/.test(joined)) return true;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (STRONG_WORDS.has(w)) return true;
    if (w === 'token' && !TOKEN_SAFE_NEXT.has(words[i + 1] ?? '')) return true;
    if (w === 'session' && (words[i + 1] === 'token' || words[i + 1] === 'id')) return true;
  }
  const last = words[words.length - 1];
  return (last === 'key' || last === 'code') && !KEYCODE_ALLOW.has(joined);
}

// 값 모양: 키 이름이 평범해도(예: msg, 에러 문구) 비밀처럼 생긴 조각은 가린다
const SETUP_CHARS = '[ABCDEFGHJKMNPQRSTUVWXYZ23456789]';
const SETUP_CODE_RE = new RegExp(`(?<![A-Za-z0-9-])${SETUP_CHARS}{4}-${SETUP_CHARS}{4}(?![A-Za-z0-9-])`, 'g');
const SECRET_VALUE: RegExp[] = [
  /\b(password|passwd|secret|token|api[_-]?key)(\s*=\s*)[^\s,;&"']+/gi, // password=… 같은 조각(이름은 남긴다)
  /\bsk-[A-Za-z0-9_-]{8,}/g, // OpenAI·OpenRouter(sk-or-…)·Anthropic(sk-ant-…)
  /\bglpat-[A-Za-z0-9_-]{8,}/g, // GitLab
  /\brpa_[A-Za-z0-9]{8,}/g, // RunPod API 키
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  // 설정 코드(setup.ts 글자표) — 더 긴 하이픈·영숫자 토큰(UUID 의 가운데 조각 등) 안에서는 맞추지 않는다
  SETUP_CODE_RE,
  /\b[a-f0-9]{64}\b/gi, // 64자 hex 토큰
];

function redactString(s: string, rules: readonly RegExp[] = SECRET_VALUE): string {
  let out = s;
  for (const re of rules) out = out.replace(re, (_m, name, eq) => (typeof name === 'string' && typeof eq === 'string' ? `${name}${eq}${REDACTED}` : REDACTED));
  return out;
}

// 식별자(감사 targetId·courseId·userId·actorId)용: 짧은 모양 규칙(설정 코드 XXXX-XXXX)은 빼고 분명한 토큰 모양(sk-·glpat-·Bearer·64자 hex·password=…)만 가린다 —
// 식별자의 조각이 우연히 짧은 모양에 걸려 기록이 망가지지 않게.
const ID_SECRET_VALUE = SECRET_VALUE.filter((re) => re !== SETUP_CODE_RE);
export function redactId(id: string): string {
  return redactString(id, ID_SECRET_VALUE);
}

// 접근 로그 경로: 쿼리는 버리고(토큰이 있을 수 있다), 경로에 든 능력 토큰도 가린다 —
// RunPod 파드 자료 받기(/api/runpod/fetch/<토큰>, 7일 유효)는 토큰이 경로에 있다.
const PATH_TOKEN_RE: RegExp[] = [/^(\/api\/runpod\/fetch\/)[^/]+/];
export function accessLogPath(url: string): string {
  let path = url.split('?')[0];
  for (const re of PATH_TOKEN_RE) path = path.replace(re, `$1${REDACTED}`);
  return path;
}

// 값 전체를 가린 복사본(원본은 건드리지 않는다). 중첩·배열·Error·순환 참조 안전.
export function redact(value: unknown): unknown {
  return walk(value, new WeakSet());
}

// env 맵: 이름은 남기고 값은 모두 가린다
function redactEnv(x: unknown): unknown {
  if (x === null || typeof x !== 'object' || Array.isArray(x)) return REDACTED;
  return Object.fromEntries(Object.keys(x).map((k) => [k, REDACTED]));
}

function walk(v: unknown, seen: WeakSet<object>): unknown {
  if (typeof v === 'string') return redactString(v);
  if (v === null || typeof v !== 'object') return typeof v === 'bigint' ? v.toString() : v;
  if (seen.has(v)) return '[순환]';
  seen.add(v);
  try {
    if (v instanceof Error) {
      const o: Record<string, unknown> = { name: v.name, message: walk(v.message, seen) };
      if (v.stack) o.stack = walk(v.stack, seen);
      return o;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, seen));
    if (v instanceof Date) return v.toISOString();
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (isSecretKey(k)) out[k] = REDACTED;
      else if (k.toLowerCase() === 'env') out[k] = redactEnv(x);
      else out[k] = walk(x, seen);
    }
    return out;
  } finally {
    // 같은 객체가 형제 자리에 두 번 나오는 건 순환이 아니다 — 가는 길 위에 있을 때만 막는다
    seen.delete(v);
  }
}

// ---- 파일 싱크 ----

function envInt(name: string, dflt: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
}

function logFile(): string | null {
  // 테스트가 데이터 폴더를 정하지 않았으면 레포 안 ./data 를 어지럽히지 않는다
  if (process.env.NODE_ENV === 'test' && !process.env.AXLAB_DATA_DIR) return null;
  return join(dataDir(), 'logs', 'axlab.log');
}

function rotate(file: string, keep: number): void {
  try {
    unlinkSync(`${file}.${keep}`);
  } catch {
    // 없으면 그만
  }
  for (let i = keep - 1; i >= 1; i--) {
    if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
  }
  renameSync(file, `${file}.1`);
}

/** 파일 하나에 이어 쓰는 비동기 싱크(회전 포함). 던지지 않는다 — 스트림 오류면 그 줄들은 버리고 다음 줄에서 다시 연다. */
class FileSink {
  private stream: WriteStream | null = null;
  private size = 0;
  private rotating: Promise<void> | null = null;
  private pending: string[] = [];

  constructor(readonly file: string) {}

  write(line: string, max: number, keep: number): void {
    if (this.rotating) {
      this.pending.push(line);
      return;
    }
    const s = this.open();
    if (!s) return;
    const n = Buffer.byteLength(line);
    if (this.size > 0 && this.size + n > max) {
      this.pending.push(line);
      this.rotating = this.rotate(max, keep);
      return;
    }
    s.write(line);
    this.size += n;
  }

  private open(): WriteStream | null {
    if (this.stream) return this.stream;
    try {
      mkdirSync(join(this.file, '..'), { recursive: true });
      try {
        this.size = statSync(this.file).size;
      } catch {
        this.size = 0; // 아직 없음
      }
      const s = createWriteStream(this.file, { flags: 'a', mode: 0o600 });
      s.on('error', () => {
        if (this.stream === s) this.stream = null;
      });
      this.stream = s;
      return s;
    } catch {
      return null;
    }
  }

  private async rotate(max: number, keep: number): Promise<void> {
    const s = this.stream;
    this.stream = null;
    if (s) await new Promise<void>((r) => s.end(() => r()));
    try {
      rotate(this.file, keep);
    } catch {
      // 못 바꾸면 이어 쓴다
    }
    this.size = 0;
    this.rotating = null;
    const lines = this.pending;
    this.pending = [];
    for (const l of lines) this.write(l, max, keep);
  }

  async flush(): Promise<void> {
    while (this.rotating) await this.rotating;
    const s = this.stream;
    if (s && !s.destroyed) await new Promise<void>((r) => s.write('', () => r()));
  }

  close(): Promise<void> {
    const s = this.stream;
    this.stream = null;
    return s ? new Promise<void>((r) => s.end(() => r())) : Promise.resolve();
  }
}

let sink: FileSink | null = null;

function writeFile(line: string): void {
  const file = logFile();
  if (!file) return;
  if (!sink || sink.file !== file) {
    // 데이터 폴더가 바뀜(시험) — 옛 파일 스트림은 남은 줄을 쓰고 닫는다
    void sink?.close();
    sink = new FileSink(file);
  }
  sink.write(line, envInt('AXLAB_LOG_MAX_BYTES', 10 * 1024 * 1024), envInt('AXLAB_LOG_FILES', 5));
}

/** 지금까지 남긴 줄이 파일에 다 써질 때까지 기다린다(서버 종료 직전·시험). 던지지 않는다 */
export async function flushLog(): Promise<void> {
  try {
    await sink?.flush();
  } catch {
    // 로거는 던지지 않는다
  }
}

// ---- 로거 ----

function threshold(): number {
  const l = process.env.AXLAB_LOG_LEVEL?.trim().toLowerCase() as LogLevel | undefined;
  return l && l in RANK ? RANK[l] : RANK.info;
}

function emit(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
  try {
    if (RANK[level] < threshold()) return;
    const safeFields = fields ? (redact(fields) as Record<string, unknown>) : undefined;
    const safeMsg = redactString(String(msg));
    const rec = { ts: new Date().toISOString(), level, msg: safeMsg, ...(safeFields && Object.keys(safeFields).length ? { fields: safeFields } : {}) };
    const line = JSON.stringify(rec) + '\n';
    try {
      writeFile(line);
    } catch {
      // 파일을 못 써도 콘솔로는 남긴다
    }
    if (process.env.NODE_ENV !== 'test') {
      const out = level === 'error' || level === 'warn' ? console.error : console.log;
      out(`[${level}] ${safeMsg}${rec.fields ? ' ' + JSON.stringify(rec.fields) : ''}`);
    }
  } catch {
    // 로거는 던지지 않는다
  }
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

function make(base?: Record<string, unknown>): Logger {
  const f = (fields?: Record<string, unknown>) => (base ? { ...base, ...fields } : fields);
  return {
    debug: (m, x) => emit('debug', m, f(x)),
    info: (m, x) => emit('info', m, f(x)),
    warn: (m, x) => emit('warn', m, f(x)),
    error: (m, x) => emit('error', m, f(x)),
  };
}

export const log: Logger = make();

// 요청 하나에 묶인 로거: 모든 줄에 reqId(+ 넘긴 필드)가 붙는다
export function withRequest(reqId: string, fields?: Record<string, unknown>): Logger {
  return make({ reqId, ...fields });
}
