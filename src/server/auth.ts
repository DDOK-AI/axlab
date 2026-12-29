import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { admin, anonymous, genericOAuth, username } from 'better-auth/plugins';
import { MIN_PW } from '@/lib/course/data';
import { eq } from 'drizzle-orm';
import { dataDir, getDb } from './db';
import * as schema from './db/schema';
import { loadProviders, toAuthProviderOptions } from './oidc-config';
import { getSiteConfig } from './config';
import { CONSENT_CALLBACK_ERROR, CONSENT_ERROR_CODE, CONSENT_REQUIRED, checkConsent, consentRequired, readConsentCookie, verifyConsent, type ConsentRecord } from './consent';
import { clientIp } from './peer';
import { log } from './log';
import { AUTH_SIGN_IN_PATHS, auditAuth, auditLoginFailed, authFailed, type AuditUser } from './auth-audit';
import { loginThrottle } from './login-throttle';

// Better Auth 1.7.14 (package.json 에 정확히 고정).
// - 강사: 이메일 가입·로그인(이메일 인증 메일 없음 — OSS 에는 메일 서버가 없다) → accountKind 'instructor'
// - 수강생: 강사가 서버에서 만드는 username 계정(한글 실명 허용) → 'learner'. admin 엔드포인트는 HTTP 로 막는다(route.ts)
// - PIN: 익명 로그인 → 'learner', 표시 이름은 닉네임

export const USERNAME_MIN = 2;
export const USERNAME_MAX = 40;
// 제어문자(C0·DEL·C1) 금지
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

// normalizeUsername 을 거친 값을 받는다(validationOrder: post-normalization).
export function isValidUsername(u: string): boolean {
  return u.length >= USERNAME_MIN && u.length <= USERNAME_MAX && !CONTROL.test(u);
}

// 표시 이름(PIN 닉네임): 문자열, trim, 1~40자, 제어문자 금지. 아니면 null.
export function cleanDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return s.length >= 1 && s.length <= USERNAME_MAX && !CONTROL.test(s) ? s : null;
}

// 강사 이메일 가입(/sign-up/email): AXLAB_ALLOW_SIGNUP=true 일 때만(추가 강사).
// 첫 강사는 첫 설정(/setup, src/server/setup.ts)이 설정 코드를 확인하고 만든다 — 공개 주소에서 처음 들어온 사람이 강사가 되지 않게.
export function isSignupOpen(): boolean {
  return process.env.AXLAB_ALLOW_SIGNUP?.trim().toLowerCase() === 'true';
}

// 첫 설정이 서버 안에서 부르는 가입(auth.api.signUpEmail)만 가입 제한을 지난다. 요청이 흉내 낼 수 없도록 헤더가 아니라 비동기 문맥으로 표시한다.
// Next 번들과 server.ts 가 이 모듈을 따로 읽어도 같은 것을 보도록 globalThis 에 둔다.
const scope = ((globalThis as unknown as { __axlabSetupScope?: AsyncLocalStorage<true> }).__axlabSetupScope ??= new AsyncLocalStorage<true>());

export function runAsSetup<T>(fn: () => Promise<T>): Promise<T> {
  return scope.run(true, fn);
}

// AXLAB_SECRET 이 없으면 AXLAB_DATA_DIR/secret 에 한 번 만들어 둔다(0600) — 재시작해도 세션 유지.
export function resolveSecret(): string {
  const fromEnv = process.env.AXLAB_SECRET?.trim();
  if (fromEnv) return fromEnv;
  const dir = dataDir();
  const file = join(dir, 'secret');
  if (existsSync(file)) {
    const s = readFileSync(file, 'utf8').trim();
    if (s) return s;
  }
  mkdirSync(dir, { recursive: true });
  const s = randomBytes(32).toString('hex');
  writeFileSync(file, s + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return s;
}

function sameHostOrigins(request?: Request): string[] {
  const host = request?.headers.get('host');
  if (!host || !/^[a-z0-9.\-:[\]]+$/i.test(host)) return [];
  return [`http://${host}`, `https://${host}`];
}

const bad = (message: string) => new APIError('BAD_REQUEST', { message });
const has = (body: unknown, key: string) => !!body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, key);

// 가입 동의(src/server/consent.ts): 이메일 가입은 본문의 consent, 외부 로그인 새 계정은 동의 쿠키. 빠지면 계정을 만들지 않는다.
function signupConsent(body: unknown): ConsentRecord | null {
  try {
    return checkConsent((body as Record<string, unknown> | undefined)?.consent, getSiteConfig().legal);
  } catch {
    throw new APIError('BAD_REQUEST', { code: CONSENT_ERROR_CODE, message: CONSENT_REQUIRED });
  }
}
function oauthConsent(cookieHeader: string | null | undefined): ConsentRecord | null {
  const legal = getSiteConfig().legal;
  if (!consentRequired(legal)) return null;
  const rec = verifyConsent(readConsentCookie(cookieHeader), legal);
  // 콜백은 이 코드로 /login?error=consent_required 에 돌려보낸다(계정은 만들지 않음)
  if (!rec) throw new APIError('BAD_REQUEST', { code: CONSENT_CALLBACK_ERROR, message: CONSENT_REQUIRED });
  return rec;
}
const isOAuthCallback = (path: string | undefined) => !!path && /^\/(oauth2\/)?callback\//.test(path);

// 감사 기록(로그인 쪽) — src/server/auth-audit.ts. PIN 익명 로그인(/sign-in/anonymous)은 여기서 남기지 않는다(과정 입장은 courses.joinByPin 이 auth.pin_join·auth.pin_failed 로).
// IP 는 라우트가 clientIp() 로 정해 넣은 헤더(withAuthClientIp) — 없으면 'local'. 서버 안 호출(헤더 없음)은 비운다.
const auditIp = (h: Headers | undefined | null) => (h ? h.get(AUTH_IP_HEADER) || 'local' : undefined);

function checkPassword(pw: unknown) {
  if (typeof pw !== 'string' || pw.length < MIN_PW) throw bad(`Password must be at least ${MIN_PW} characters`);
}

// genericOAuth 는 시작할 때 discovery 문서를 timeout 없이 기다린다 — 인터넷이 없으면 로컬 로그인·PIN 까지 막힌다.
// 그래서 시작 대기를 DISCOVERY_STARTUP_MS 로 제한하고, 늦으면 공급자를 '대기' 로 둔다.
// 대기 공급자는 그 공급자로 로그인을 시도할 때만 플러그인이 10초 제한으로 다시 가져온다(다른 요청은 기다리지 않는다).
const DISCOVERY_STARTUP_MS = 1500;
function failSoftGenericOAuth(config: Parameters<typeof genericOAuth>[0]['config']) {
  const plugin = genericOAuth({ config });
  const init = plugin.init;
  plugin.init = async (ctx) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Awaited<ReturnType<typeof init>>>((resolve) => {
      timer = setTimeout(() => {
        log.warn(`[auth] 외부 로그인 공급자 discovery 가 ${DISCOVERY_STARTUP_MS}ms 안에 끝나지 않았어요 — 로그인 시도 때 다시 시도합니다`);
        // 형 변환을 쓰지 않는다 — 플러그인이 대기 목록의 모양을 바꾸면 여기서 타입 오류로 드러나야 한다
        resolve({ context: { socialProviders: ctx.socialProviders, genericOAuthPendingDiscovery: new Map(config.map((c) => [c.providerId, c])) } });
      }, DISCOVERY_STARTUP_MS);
      timer.unref?.();
    });
    const first = init(ctx);
    first.catch(() => {});
    try {
      return await Promise.race([first, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  return plugin;
}

// ── 로그인 빈도 제한(Better Auth 내장, 운영에서만 켜진다) ─────────────────────
// Better Auth 는 IP 를 x-forwarded-for 에서만 읽는다 — 교육장 LAN(프록시 없음)에서는 그 헤더가 없어 반 전체가 한 칸을 나눠 쓰고
// (/sign-in/* 10초 3회 → 수업 시작 때 429), 헤더를 위조하면 제한을 피한다. 그래서 IP 는 clientIp()(PIN 입장 제한과 같은 값)로 정해
// 라우트(src/app/api/auth/[...all]/route.ts)가 AUTH_IP_HEADER 에 넣고, Better Auth 는 그 헤더만 읽는다.
// 믿을 IP 가 없으면(clientIp 'local') 헤더를 넣지 않고 Better Auth 제한을 건너뛴다 — 모두가 한 칸을 나눠 쓰지 않게.
// 그때는 우리 제한(PIN 입장 joinLimiter)만 남는다.
export const AUTH_IP_HEADER = 'x-axlab-client-ip';

// 로그인 요청에서 잠금 기준 아이디 — 경로가 실제로 쓰는 필드만(Better Auth 도 /sign-in/email 은 email, /sign-in/username 은 username 만 본다).
// 두 필드를 다 넣어 잠금 기준을 딴 곳으로 돌리는 우회(parser differential)를 막는다.
const loginId = (path: string, body: Record<string, unknown> | undefined): string => {
  const v = path === '/sign-in/email' ? body?.email : path === '/sign-in/username' ? body?.username : undefined;
  return typeof v === 'string' ? v : '';
};

export function withAuthClientIp(req: Request): Request {
  const headers = new Headers(req.headers);
  headers.delete(AUTH_IP_HEADER); // 클라이언트가 보낸 값은 버린다
  const ip = clientIp(req.headers);
  if (ip !== 'local') headers.set(AUTH_IP_HEADER, ip);
  // new Request(req, …) 는 req 가 이 런타임의 Request 라고 보고 비공개 상태(#state)를 읽는다 — Next 가 넘긴 요청이 다른 undici 의
  // Request 면 Node 25 에서 500. 필요한 필드만 읽어 새로 만든다(바디는 스트림 그대로 — duplex 'half').
  const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers, signal: req.signal ?? undefined, redirect: req.redirect ?? undefined };
  if (req.body) {
    init.body = req.body;
    init.duplex = 'half';
  }
  return new Request(req.url, init);
}

// IP 하나당 한도. 수업 시작 때 30명이 몇 초 안에 들어와도(각자 다른 IP) 통과하고, 한 사람이 몇 번 다시 눌러도 막히지 않게
// 로그인은 10초 10회. 비밀번호 추측은 IP 하나당 분당 60회로 묶인다.
export const AUTH_SIGN_IN_LIMIT = { window: 10, max: 10 };
// PIN 익명 로그인은 비밀번호 추측이 아니다(PIN·입장 비밀번호 추측은 우리 joinLimiter 가 막는다).
// 회사 교육장은 NAT IP 하나 뒤에 반 전체가 있을 수 있다 — 30~40명이 한꺼번에 들어와도 통과하게 IP 당 분당 120회.
export const AUTH_ANON_SIGN_IN_LIMIT = { window: 60, max: 120 };
type Rule = { window: number; max: number };
const perIp = (rule?: Rule) => (req: Request, current: Rule) => (req.headers.get(AUTH_IP_HEADER) ? (rule ?? current) : false);

// https 공개 주소의 Better Auth 쿠키 이름(`__Host-better-auth.<이름>`) — Path=/ · Secure · Domain 없음은 Better Auth 기본 속성
export const AUTH_COOKIE_NAMES = ['session_token', 'session_data', 'account_data', 'dont_remember', 'oauth_state', 'admin_session'] as const;
const HOST_COOKIES = {
  useSecureCookies: false, // 접두(`__Secure-`)를 붙이지 않는다 — 이름은 아래에서 직접
  defaultCookieAttributes: { secure: true },
  cookies: Object.fromEntries(AUTH_COOKIE_NAMES.map((n) => [n, { name: `__Host-better-auth.${n}` }])),
};

/**
 * Better Auth 로그를 우리 구조화 로그(logs/axlab.log, 가림 규칙)로 보낸다. 공개 주소가 없을 때의 'Base URL is not set' 경고는
 * 교육장 LAN 모드(요청 Host 를 그대로 출처로 — 의도한 설계)에서 늘 나와 처음 쓰는 강사에게 영어 경고로만 보였다(2026-11-02 QA) — 뺀다.
 */
export function betterAuthLog(level: 'debug' | 'info' | 'warn' | 'error', message: string, ...args: unknown[]): void {
  if (/Base URL is not set/.test(message)) return;
  const err = args.find((a) => a instanceof Error);
  const fields: Record<string, unknown> = { source: 'better-auth', ...(err ? { err } : {}) };
  if (level === 'error') log.error(message, fields);
  else if (level === 'warn') log.warn(message, fields);
  else if (level === 'info') log.info(message, fields);
  else log.debug(message, fields);
}

function build(opts: { rateLimit?: boolean } = {}) {
  // 외부 로그인 공급자 — 설정이 틀리면 여기서(첫 getAuth) 바로 멈춘다
  const external = toAuthProviderOptions(loadProviders(process.env));
  const publicUrl = process.env.AXLAB_PUBLIC_URL?.trim() || undefined;
  return betterAuth({
    // 공개 주소가 없으면 요청 주소(http://<IPv4>:<포트>)를 그대로 쓴다.
    baseURL: publicUrl,
    // 브라우저가 접속한 주소(Host)는 같은 출처로 믿는다 — 교육장마다 IPv4 가 달라도 로그인되게.
    // (Origin 헤더는 브라우저가 붙이므로 다른 사이트가 이 출처를 흉내 낼 수 없다.)
    trustedOrigins: (request) => sameHostOrigins(request),
    secret: resolveSecret(),
    logger: { log: betterAuthLog },
    database: drizzleAdapter(getDb(), {
      provider: 'sqlite',
      usePlural: true,
      schema: { users: schema.users, sessions: schema.sessions, accounts: schema.accounts, verifications: schema.verifications },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: MIN_PW,
    },
    socialProviders: external.socialProviders,
    account: {
      // 이메일이 같다고 외부 계정을 기존 계정에 붙이지 않는다 — 명단 계정의 이메일은 강사가 적은 미확인 값이다.
      // 같은 이메일 계정이 있으면 로그인이 account_not_linked 오류로 끝난다.
      accountLinking: { disableImplicitLinking: true },
    },
    user: {
      additionalFields: {
        accountKind: { type: 'string', required: false, input: false, defaultValue: 'learner' },
        // 명단에서 만든 계정의 소유 과정 — createLearnerAccount 만 정한다
        createdByCourseId: { type: 'string', required: false, input: false },
        // 가입 동의 기록(src/server/consent.ts) — 아래 databaseHooks 만 정한다. 요청 본문으로는 넣을 수 없다(input: false → 400)
        consentAt: { type: 'date', required: false, input: false },
        consentTermsUrl: { type: 'string', required: false, input: false },
        consentPrivacyUrl: { type: 'string', required: false, input: false },
        consentMinAge: { type: 'number', required: false, input: false },
        consentVersion: { type: 'string', required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          // 계정 종류는 가입 경로로만 정한다. 클라이언트 값은 쓰지 않는다.
          // 이메일 가입(/sign-up/email)만 강사 — 외부 로그인(/callback/:id)으로 생긴 계정은 늘 수강생이다.
          // 가입 동의: 이메일 가입(첫 설정 포함)·외부 로그인 새 계정만. 강사가 만드는 명단 계정(/admin/create-user)·익명은 대상이 아니다.
          before: async (user, ctx) => {
            const path = ctx?.path;
            const consent = path === '/sign-up/email' ? signupConsent(ctx?.body) : isOAuthCallback(path) ? oauthConsent(ctx?.headers?.get('cookie')) : null;
            return { data: { ...user, accountKind: path === '/sign-up/email' ? 'instructor' : 'learner', ...(consent ?? {}) } };
          },
          // 감사: 강사 이메일 가입(첫 설정은 setup.ts 가 setup.first 로 남긴다) · 외부 로그인 첫 로그인(새 계정)
          after: async (user, ctx) => {
            const path = ctx?.path;
            if (path === '/sign-up/email' && !scope.getStore()) {
              await auditAuth({ user, ip: auditIp(ctx?.headers), action: 'auth.instructor_signup', summary: `강사 ${user.name} 님이 가입했어요` });
            } else if (isOAuthCallback(path)) {
              // 경로는 틀(/callback/:id · /oauth2/callback/:providerId) — 공급자 id 는 매개변수에서
              const params = (ctx?.params ?? {}) as { id?: unknown; providerId?: unknown };
              const provider = String(params.id ?? params.providerId ?? '').slice(0, 64);
              await auditAuth({ user, ip: auditIp(ctx?.headers), action: 'auth.external_first_login', summary: `외부 로그인(${provider})으로 처음 들어왔어요`, meta: { provider } });
            }
          },
        },
      },
    },
    hooks: {
      // - username 은 서버(createLearnerAccount)만 정한다: 가입·정보 수정 요청의 username/displayUsername 거부.
      // - 정보 수정은 PIN 익명 사용자의 닉네임(name)만 — 계정 사용자 이름은 강사가 정한다(이후 명단 API).
      // - 강사 가입은 isSignupOpen() 일 때만(또는 첫 설정 — runAsSetup).
      // - admin 플러그인은 비밀번호 길이를 검사하지 않는다 — 서버 호출에도 MIN_PW 를 건다.
      //   (username 형식·중복은 username 플러그인의 DB 훅이 admin 경로에서도 검사한다.)
      before: createAuthMiddleware(async (ctx) => {
        const body = ctx.body as Record<string, unknown> | undefined;
        if (ctx.path === '/sign-up/email') {
          if (has(body, 'username') || has(body, 'displayUsername')) throw bad('Username cannot be set here');
          if (!isSignupOpen() && !scope.getStore()) throw new APIError('FORBIDDEN', { message: 'Sign-up is closed' });
          // 동의를 먼저 본다(계정을 만들기 전에 400). 기록은 databaseHooks 가 다시 계산해 넣는다
          signupConsent(body);
        }
        // 계정 단위 잠금(login-throttle.ts) — 틀린 횟수가 늘수록 길게. 막힌 동안에는 비밀번호를 확인하지도 않고,
        // 같은 아이디는 동시에 한 건만 확인한다(병렬 요청으로 잠금 전에 추측을 쏟아붓지 못하게).
        if (AUTH_SIGN_IN_PATHS.has(ctx.path)) {
          const r = loginThrottle.begin(loginId(ctx.path, body));
          if (!r.ok) throw new APIError('TOO_MANY_REQUESTS', { message: r.reason === 'locked' ? `Too many attempts. Try again in ${r.retryAfter} seconds` : 'Another sign-in attempt for this account is in progress' });
        }
        if (ctx.path === '/update-user') {
          const keys = body && typeof body === 'object' ? Object.keys(body) : [];
          if (keys.some((k) => k !== 'name')) throw bad('Only name can be updated');
          if (has(body, 'name')) {
            const session = await getSessionFromCtx(ctx);
            if (!session) throw new APIError('UNAUTHORIZED');
            if (!(session.user as { isAnonymous?: boolean | null }).isAnonymous) throw bad('Name cannot be changed');
            const name = cleanDisplayName(body!.name);
            if (!name) throw bad('Name is invalid');
            return { context: { body: { name } } };
          }
        }
        if (ctx.path === '/admin/create-user') {
          const pw = body?.password;
          if (pw !== undefined) checkPassword(pw);
        }
        if (ctx.path === '/admin/set-user-password') checkPassword(body?.newPassword);
        // 로그아웃: 그 사람의 자리 착석을 끝낸다(공용 PC — 다음 사람이 앉기 전에 이전 사람 실습을 닫는다).
        // 세션이 지워지기 전에 누구인지 읽어야 해서 before 에서 한다. devices → courses → auth 순환을 피해 동적 import.
        if (ctx.path === '/sign-out') {
          const session = await getSessionFromCtx(ctx).catch(() => null);
          if (session) {
            const { endSeatsForUser } = await import('./devices');
            endSeatsForUser(session.user.id);
            if (!(session.user as AuditUser).isAnonymous) await auditAuth({ user: session.user, ip: auditIp(ctx.headers), action: 'auth.logout', summary: '로그아웃했어요' });
          }
        }
      }),
      // 비밀번호 바꾸기(admin): 성공했을 때만 그 사람의 자리 착석을 끝낸다(옛 비밀번호로 앉은 사람이 계속 쓰지 않게 — 로그아웃과 같게)
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        // 감사: 계정 로그인(성공 = 새 세션이 생김)·실패, 외부 로그인 콜백 성공, 비밀번호 바꾸기(본인)
        if (AUTH_SIGN_IN_PATHS.has(ctx.path) || isOAuthCallback(ctx.path)) {
          const user = ctx.context.newSession?.user as AuditUser | undefined;
          if (user && !user.isAnonymous) await auditAuth({ user, ip: auditIp(ctx.headers), action: 'auth.login', summary: '로그인했어요', meta: { method: ctx.path.startsWith('/sign-in/') ? ctx.path.slice(9) : 'external' } });
          else if (AUTH_SIGN_IN_PATHS.has(ctx.path) && authFailed(returned)) await auditLoginFailed(ctx.body, auditIp(ctx.headers), ctx.path.slice(9));
          if (AUTH_SIGN_IN_PATHS.has(ctx.path)) {
            const id = loginId(ctx.path, ctx.body as Record<string, unknown> | undefined);
            if (user) loginThrottle.success(id);
            else if (authFailed(returned)) loginThrottle.fail(id);
            else loginThrottle.release(id); // 그 밖의 결과 — 확인 중 표시만 푼다
          }
          return;
        }
        if (ctx.path === '/change-password') {
          if (authFailed(returned)) return;
          const session = ctx.context.newSession ?? (await getSessionFromCtx(ctx).catch(() => null));
          if (session) await auditAuth({ user: session.user, ip: auditIp(ctx.headers), action: 'auth.password_change', summary: '비밀번호를 바꿨어요' });
          return;
        }
        if (ctx.path !== '/admin/set-user-password') return;
        if (returned === undefined || returned instanceof APIError || (returned instanceof Response && !returned.ok)) return;
        const userId = (ctx.body as Record<string, unknown> | undefined)?.userId;
        if (typeof userId !== 'string' || !userId) return;
        const { endSeatsForUser } = await import('./devices');
        endSeatsForUser(userId);
      }),
    },
    rateLimit: {
      // 기본: 운영(NODE_ENV=production)에서만 켠다. 테스트는 buildAuth({ rateLimit: true }) 로 켠다.
      ...(opts.rateLimit !== undefined ? { enabled: opts.rateLimit } : {}),
      // 앞의 것부터 맞춰 본다 — 나머지 경로('/**')는 Better Auth 기본 한도(로그인·가입 10초 3회, 그 밖 10초 100회)를 IP 별로.
      customRules: {
        '/sign-in/anonymous': perIp(AUTH_ANON_SIGN_IN_LIMIT),
        '/sign-in/username': perIp(AUTH_SIGN_IN_LIMIT),
        '/sign-in/email': perIp(AUTH_SIGN_IN_LIMIT),
        '/**': perIp(),
      },
    },
    advanced: {
      // IP 는 라우트가 clientIp() 로 정해 넣은 헤더에서만(위 withAuthClientIp)
      ipAddress: { ipAddressHeaders: [AUTH_IP_HEADER] },
      // Secure 쿠키는 공개 주소가 https 일 때만 — 교육장 http://<IPv4> 에서도 로그인되게.
      // https 에서는 이름을 `__Host-` 로(Better Auth 의 `__Secure-` 접두 대신): 브라우저가 Domain·Path≠/ 없이 Secure 로만 받으므로
      // 같은 사이트의 실습 하위 도메인(<labId>.lab.<도메인>) 스크립트가 상위 도메인 쿠키로 LMS 세션을 덮거나 끼우지 못한다.
      ...(publicUrl?.startsWith('https:') ? HOST_COOKIES : { useSecureCookies: false }),
      // 출처 검사는 항상 켠다(Better Auth 는 NODE_ENV=test 에서 기본으로 끈다 — 테스트도 실제와 같게).
      disableOriginCheck: false,
    },
    telemetry: { enabled: false },
    plugins: [
      username({
        minUsernameLength: USERNAME_MIN,
        maxUsernameLength: USERNAME_MAX,
        usernameNormalization: normalizeUsername,
        usernameValidator: isValidUsername,
        validationOrder: { username: 'post-normalization' },
        immutableUsername: true,
      }),
      // 익명 사용자가 나중에 계정으로 로그인해도 익명 사용자(그가 쓴 글의 작성자)를 지우지 않는다.
      anonymous({ disableDeleteAnonymousUser: true }),
      admin(),
      ...(external.generic.length ? [failSoftGenericOAuth(external.generic)] : []),
    ],
  });
}

export type Auth = ReturnType<typeof build>;

// 테스트용: 캐시하지 않는 새 인스턴스(예: 빈도 제한을 켠 것)
export const buildAuth = build;

// 인스턴스는 AXLAB_DATA_DIR 의 DB·secret 에 묶인다 — 처음 쓸 때 만들고, 폴더가 바뀌면(테스트) 다시 만든다.
const g = globalThis as unknown as { __axlabAuth?: { dir: string; auth: Auth } };

export function getAuth(): Auth {
  const dir = dataDir();
  if (!g.__axlabAuth || g.__axlabAuth.dir !== dir) g.__axlabAuth = { dir, auth: build() };
  return g.__axlabAuth.auth;
}

// import 시점에 DB 를 열지 않도록 지연 프록시로 내보낸다. auth.api.* / auth.handler 로 쓴다.
export const auth = new Proxy({} as Auth, {
  get: (_t, key) => Reflect.get(getAuth(), key),
});

// 강사가 수강생·보조강사 계정을 만든다(서버 전용).
// - 이메일이 있으면 그 이메일이 로그인 아이디(username 없음).
// - 없으면 username(이름)이 로그인 아이디이고, 이메일 칸에는 겹치지 않는 자리표시 주소를 넣는다.
export const PLACEHOLDER_EMAIL_DOMAIN = '@axlab.invalid';

// createdByCourseId: 계정을 만든 과정(소유 과정) — 초기화·다른 과정에 붙이기 권한의 근거(src/server/roster.ts).
export async function createLearnerAccount(input: { username?: string; email?: string; name: string; password: string; createdByCourseId?: string }) {
  const email = input.email?.trim().toLowerCase();
  const res = await getAuth().api.createUser({
    body: {
      email: email || `learner-${randomUUID()}${PLACEHOLDER_EMAIL_DOMAIN}`,
      password: input.password,
      name: input.name.trim(),
      data: email ? {} : { username: (input.username ?? '').trim() },
    },
  });
  if (input.createdByCourseId) {
    getDb().update(schema.users).set({ createdByCourseId: input.createdByCourseId }).where(eq(schema.users.id, res.user.id)).run();
  }
  return res.user as typeof res.user & { username?: string | null };
}
