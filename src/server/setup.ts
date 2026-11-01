import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APIError } from 'better-auth/api';
import { and, eq } from 'drizzle-orm';
import { recordAudit } from './audit';
import { cleanDisplayName, getAuth, runAsSetup } from './auth';
import { CourseError } from './courses';
import { dataDir, getDb } from './db';
import { users } from './db/schema';
import { createSlidingWindow } from './sliding-window';
import { getSiteConfig } from './config';
import { checkConsent } from './consent';

// 첫 설정(/setup): 강사 계정이 하나도 없을 때만 열린다. 이름·이메일·비밀번호 + 설정 코드(+ axlab.yaml 에 약관·나이가 있으면 동의)로 첫 강사를 만든다.
// 설정 코드: 공개 주소(예: https://lab.example.com)에 띄웠을 때 처음 들어온 아무나 강사가 되지 않게 — 서버를 띄운 사람만 안다.
//  - 강사가 없으면 서버가 시작할 때 만들어 AXLAB_DATA_DIR/setup-code(0600)에 두고 시작 안내에 출력한다(server.ts).
//  - AXLAB_SETUP_CODE 가 있으면 그 값. 설정이 끝나면 파일을 지운다.
//  - 비교는 대소문자·하이픈·공백 무시, 상수 시간. 틀리면 IP 당 10분 10회까지.
//  - 서버를 띄운 PC 의 브라우저(localhost, 프록시 없음 — peer.ts isLoopbackRequest)에서 열면 코드를 묻지 않는다.
//    POST /api/setup 은 Origin 이 loopback 출처일 때만 우회한다(Origin 없는 POST 는 코드 필요). 화면은 Origin 없는 GET 에서도 칸을 숨길 수 있다.
//    공개 서버(AXLAB_TRUST_PROXY=true)·다른 PC 는 늘 코드가 필요하다.

export const SETUP_PW_MIN = 8;
const PW_MAX = 128;
// 헷갈리는 글자(0·O·1·I·L) 없이
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isSetupPending(): boolean {
  const any = getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.accountKind, 'instructor'), eq(users.isAnonymous, false)))
    .limit(1)
    .get();
  return !any;
}

const codeFile = () => join(dataDir(), 'setup-code');
// 비교용: 대소문자·하이픈·공백 무시
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

// AXLAB_SETUP_CODE 가 있는데 영문·숫자가 없어 쓸 수 없는지(시작 경고용)
export function setupCodeEnvUnusable(): boolean {
  const v = process.env.AXLAB_SETUP_CODE;
  return v !== undefined && v.trim() !== '' && !norm(v);
}

function newCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s.slice(0, 4) + '-' + s.slice(4);
}

function removeCodeFile() {
  try {
    unlinkSync(codeFile());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

// 설정 중이면 설정 코드(없으면 만든다), 끝났으면 null(남은 코드 파일도 지운다).
// quiet: 새로 만들어도 로그를 남기지 않는다(server.ts 가 시작 안내에 직접 출력).
export function ensureSetupCode(opts: { quiet?: boolean } = {}): string | null {
  if (!isSetupPending()) {
    removeCodeFile();
    return null;
  }
  // 영문·숫자가 하나도 없는 값(예: '----')은 비교할 수 없다 — 무시하고 파일 코드를 쓴다(시작 경고: setupCodeEnvUnusable)
  const fromEnv = process.env.AXLAB_SETUP_CODE?.trim();
  if (fromEnv && norm(fromEnv)) return fromEnv;
  const file = codeFile();
  if (existsSync(file)) {
    const s = readFileSync(file, 'utf8').trim();
    if (s) return s;
  }
  mkdirSync(dataDir(), { recursive: true });
  const code = newCode();
  writeFileSync(file, code + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  // server.ts 없이 띄웠거나 서버가 도는 중에 지워졌으면 여기서 처음 만든다 — 운영자가 로그에서 볼 수 있게
  if (!opts.quiet) console.log(`[설정] 첫 설정 코드: ${code}`);
  return code;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

export function checkSetupCode(input: unknown): boolean {
  const expected = ensureSetupCode();
  if (!expected || !norm(expected)) return false;
  const got = typeof input === 'string' ? norm(input) : '';
  // 길이가 달라도 같은 시간 — 해시를 비교한다
  return timingSafeEqual(digest(got), digest(norm(expected))) && got.length > 0;
}

// ── 틀린 코드 제한(메모리 — 단일 프로세스) ─────────────────────────────────

export const SETUP_WINDOW_MS = 10 * 60 * 1000;
export const SETUP_MAX_FAILS = 10;

export function createSetupLimiter(clock: () => number = Date.now) {
  const fails = createSlidingWindow(SETUP_WINDOW_MS, clock);
  return {
    blocked: (ip: string) => fails.recent(ip).length >= SETUP_MAX_FAILS,
    fail: (ip: string) => {
      fails.push(ip);
    },
    reset: () => fails.clear(),
    /** 기록이 남은 IP 수(테스트·관찰용) */
    size: () => fails.size,
  };
}
export type SetupLimiter = ReturnType<typeof createSetupLimiter>;

const g = globalThis as unknown as { __axlabSetupLimiter?: SetupLimiter; __axlabSetupLock?: Promise<unknown> };
export const setupLimiter: SetupLimiter = (g.__axlabSetupLimiter ??= createSetupLimiter());

// 확인과 만들기 사이에 다른 설정 요청이 끼어들지 않게 한 줄로 세운다(단일 프로세스).
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__axlabSetupLock ?? Promise.resolve();
  const run = prev.then(fn, fn);
  g.__axlabSetupLock = run.catch(() => {});
  return run;
}

// ── 설정 ───────────────────────────────────────────────────────────────────

export const SETUP_DONE = 'Setup is already done';

// 성공하면 로그인 쿠키(Set-Cookie)를 담은 머리글을 돌려준다.
export async function runSetup(input: Record<string, unknown>, opts: { ip: string; local?: boolean; limiter?: SetupLimiter }): Promise<Headers> {
  const limiter = opts.limiter ?? setupLimiter;
  if (!isSetupPending()) throw new CourseError(409, SETUP_DONE);
  if (limiter.blocked(opts.ip)) throw new CourseError(429, 'Too many attempts');
  if (!opts.local && !checkSetupCode(input.code)) {
    limiter.fail(opts.ip);
    throw new CourseError(403, 'Wrong setup code');
  }
  const name = cleanDisplayName(input.name);
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = input.password;
  if (!name) throw new CourseError(400, 'Invalid name');
  if (!EMAIL_RE.test(email) || email.length > 254) throw new CourseError(400, 'Invalid email');
  if (typeof password !== 'string' || password.length < SETUP_PW_MIN || password.length > PW_MAX) throw new CourseError(400, 'Invalid password');
  // 가입 동의(axlab.yaml legal — src/server/consent.ts): 빠지면 400 'Consent required'. 기록은 가입 훅(auth.ts)이 남긴다
  checkConsent(input.consent, getSiteConfig().legal);

  // consent 는 Better Auth 본문 타입에 없는 칸 — 가입 훅(auth.ts signupConsent)이 읽는다
  const signUpBody = { name, email, password, consent: input.consent } as { name: string; email: string; password: string };
  return serialized(async () => {
    if (!isSetupPending()) throw new CourseError(409, SETUP_DONE);
    let res;
    try {
      // 이메일 가입 경로라 계정 종류는 instructor(auth.ts databaseHooks). 가입 제한은 runAsSetup 으로만 지난다.
      res = await runAsSetup(() => getAuth().api.signUpEmail({ body: signUpBody, returnHeaders: true }));
    } catch (e) {
      if (e instanceof APIError) {
        const code = (e.body as { code?: string } | undefined)?.code ?? '';
        if (/ALREADY_EXISTS/.test(code) || e.statusCode === 422) throw new CourseError(409, 'Email already in use');
        throw new CourseError(400, e.message || 'Invalid input');
      }
      throw e;
    }
    // 첫 강사 = 서버 관리자(isOwner). 메일 서버가 없으므로 이메일은 설정한 사람이 정한 값 그대로 확인됨으로 둔다
    getDb().update(users).set({ emailVerified: true, isOwner: true }).where(eq(users.id, res.response.user.id)).run();
    removeCodeFile();
    const u = res.response.user;
    recordAudit({ actor: { userId: u.id, name: u.name, kind: 'account' }, ip: opts.ip, action: 'setup.first', targetType: 'user', targetId: u.id, summary: `첫 설정을 마쳤어요 — 서버 관리자 ${u.name} 님`, meta: { local: !!opts.local } });
    return res.headers;
  });
}
