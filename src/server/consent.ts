// 가입 동의 — axlab.yaml 의 legal.terms_url·privacy_url·min_age(src/server/config.ts).
// 스스로 계정을 만드는 경로만 대상: 첫 설정(/setup), 강사 이메일 가입(/sign-up/email), 외부 로그인으로 처음 들어올 때(콜백에서 새 계정).
// 강사가 명단으로 만드는 수강생 계정·PIN 익명 입장은 대상이 아니다(그 수강생의 동의는 강사·운영자가 받는다 — docs/privacy-data-inventory.md).
// 서버가 강제한다: 동의가 빠지면 계정을 만들지 않는다. 만든 계정에는 동의 시각·그때의 주소·판·최소 나이를 남긴다(users.consent_*).
//
// 외부 로그인은 공급자 화면을 다녀오므로 요청 본문으로 동의를 실어 보낼 수 없다 → 로그인 화면이 시작 전에 POST /api/consent 로
// 서명한 짧은 쿠키(axlab_consent, 10분, httpOnly, SameSite=Lax — 공급자에서 돌아오는 최상위 GET 에 실린다)를 받고, 콜백에서 새 계정을
// 만들 때만 그 쿠키를 확인한다. 이미 있는 계정의 로그인에는 필요 없다.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { resolveSecret } from './auth';
import type { LegalConfig } from './config';
import { CourseError } from './courses';

export const CONSENT_REQUIRED = 'Consent required';
// Better Auth 오류 코드(콜백 실패는 /login?error=consent_required 로 돌아간다)
export const CONSENT_ERROR_CODE = 'CONSENT_REQUIRED';
export const CONSENT_CALLBACK_ERROR = 'consent_required';
export const CONSENT_COOKIE = 'axlab_consent';
export const CONSENT_COOKIE_TTL_S = 600;

export interface ConsentRecord {
  consentAt: Date;
  consentTermsUrl: string | null;
  consentPrivacyUrl: string | null;
  consentMinAge: number | null;
  consentVersion: string | null;
}

type Legal = Pick<LegalConfig, 'termsUrl' | 'privacyUrl' | 'minAge' | 'version'>;

export function consentRequired(legal: Legal): boolean {
  return !!(legal.termsUrl || legal.privacyUrl || legal.minAge);
}

const yes = (o: unknown, k: string) => !!o && typeof o === 'object' && (o as Record<string, unknown>)[k] === true;

/** 동의가 필요 없으면 null, 필요한데 빠지면 CourseError(400), 다 있으면 남길 기록. 값은 정확히 true 여야 한다. */
export function checkConsent(input: unknown, legal: Legal, now = Date.now()): ConsentRecord | null {
  if (!consentRequired(legal)) return null;
  const ok = (!legal.termsUrl || yes(input, 'terms')) && (!legal.privacyUrl || yes(input, 'privacy')) && (!legal.minAge || yes(input, 'age'));
  if (!ok) throw new CourseError(400, CONSENT_REQUIRED);
  return recordOf(legal, now);
}

const recordOf = (legal: Legal, at: number): ConsentRecord => ({
  consentAt: new Date(at),
  consentTermsUrl: legal.termsUrl ?? null,
  consentPrivacyUrl: legal.privacyUrl ?? null,
  consentMinAge: legal.minAge ?? null,
  consentVersion: legal.version ?? null,
});

// ── 외부 로그인용 동의 쿠키 ────────────────────────────────────────────────

let cachedKey: { secret: string; key: Buffer } | null = null;
function key(): Buffer {
  const secret = resolveSecret();
  if (cachedKey?.secret !== secret) cachedKey = { secret, key: createHmac('sha256', secret).update('axlab-consent-v1').digest() };
  return cachedKey.key;
}
const mac = (payload: string) => createHmac('sha256', key()).update(payload).digest('base64url');

// 값: base64url(JSON{at,t,p,a,v}).서명 — 동의한 시각과 그때의 주소·나이·판
export function signConsent(r: ConsentRecord, at = r.consentAt.getTime()): string {
  const payload = Buffer.from(JSON.stringify({ at, t: r.consentTermsUrl, p: r.consentPrivacyUrl, a: r.consentMinAge, v: r.consentVersion })).toString('base64url');
  return `${payload}.${mac(payload)}`;
}

/** 서명·10분·지금 설정과 같은 문서인지 확인. 맞으면 기록(동의한 시각 그대로), 아니면 null. */
export function verifyConsent(value: string | undefined, legal: Legal, now = Date.now()): ConsentRecord | null {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const got = Buffer.from(value.slice(dot + 1));
  const want = Buffer.from(mac(payload));
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let o: { at?: unknown; t?: unknown; p?: unknown; a?: unknown; v?: unknown };
  try {
    o = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof o.at !== 'number' || o.at > now + 60_000 || now - o.at > CONSENT_COOKIE_TTL_S * 1000) return null;
  const cur = recordOf(legal, o.at);
  if (o.t !== cur.consentTermsUrl || o.p !== cur.consentPrivacyUrl || o.a !== cur.consentMinAge || o.v !== cur.consentVersion) return null;
  return cur;
}

export function consentCookieHeader(value: string, secure: boolean): string {
  return `${CONSENT_COOKIE}=${value}; Path=/; Max-Age=${CONSENT_COOKIE_TTL_S}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function readConsentCookie(cookieHeader: string | null | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === CONSENT_COOKIE) return part.slice(i + 1).trim();
  }
  return undefined;
}
