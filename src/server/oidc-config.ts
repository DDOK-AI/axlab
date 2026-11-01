// 외부 로그인 공급자 설정 — AXLAB_OIDC_PROVIDERS (JSON 배열). 설정하지 않으면 외부 로그인은 꺼져 있다.
//   [{ "id": "keycloak", "name": "사내 계정", "type": "oidc", "discoveryUrl": "https://.../.well-known/openid-configuration",
//      "clientId": "...", "clientSecret": "...", "scopes": ["openid","profile","email"] }]
// - id 가 google·kakao·naver 이고 discoveryUrl/authorizationUrl/tokenUrl/userInfoUrl 이 하나도 없으면 Better Auth 내장 social provider 를 쓴다.
// - 그 밖에는 genericOAuth 플러그인: oidc 는 discoveryUrl(또는 authorizationUrl+tokenUrl), oauth2 는 authorizationUrl+tokenUrl+userInfoUrl(또는 discoveryUrl).
// 오류 메시지에는 항목 번호·id 와 문제 칸 이름만 담는다(clientSecret 값은 절대 담지 않는다).

export type ProviderType = 'oidc' | 'oauth2';

export interface ProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  discoveryUrl?: string;
  authorizationUrl?: string;
  tokenUrl?: string;
  userInfoUrl?: string;
  clientId: string;
  clientSecret: string;
  scopes?: string[];
}

export const BUILTIN_SOCIAL_IDS = ['google', 'kakao', 'naver'] as const;
// 비밀번호 계정(credential)·익명 등 Better Auth 가 이미 쓰는 이름과 겹치면 안 된다
const RESERVED_IDS = new Set(['credential', 'anonymous', 'email', 'username']);
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const URL_FIELDS = ['discoveryUrl', 'authorizationUrl', 'tokenUrl', 'userInfoUrl'] as const;

export function isBuiltinSocial(p: ProviderConfig): boolean {
  return (BUILTIN_SOCIAL_IDS as readonly string[]).includes(p.id) && !URL_FIELDS.some((f) => p[f]);
}

function fail(index: number, id: unknown, problem: string): never {
  const who = typeof id === 'string' && id ? ` (id "${id.slice(0, 40)}")` : '';
  throw new Error(`AXLAB_OIDC_PROVIDERS[${index}]${who}: ${problem}`);
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

function validateEntry(raw: unknown, index: number): ProviderConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(index, undefined, '항목은 JSON 객체여야 합니다');
  const o = raw as Record<string, unknown>;
  if (!nonEmpty(o.id)) fail(index, undefined, 'id 가 필요합니다');
  const id = o.id.trim();
  if (!ID_RE.test(id)) fail(index, id, 'id 는 영문 소문자·숫자·-·_ 로 1~32자여야 합니다');
  if (RESERVED_IDS.has(id)) fail(index, id, '이미 쓰이는 이름이라 id 로 쓸 수 없습니다');
  if (!nonEmpty(o.name)) fail(index, id, 'name(버튼에 보일 이름)이 필요합니다');
  if (o.type !== 'oidc' && o.type !== 'oauth2') fail(index, id, 'type 은 "oidc" 또는 "oauth2" 여야 합니다');
  if (!nonEmpty(o.clientId)) fail(index, id, 'clientId 가 필요합니다');
  if (!nonEmpty(o.clientSecret)) fail(index, id, 'clientSecret 이 필요합니다');
  const out: ProviderConfig = { id, name: o.name.trim(), type: o.type, clientId: o.clientId.trim(), clientSecret: o.clientSecret.trim() };
  for (const f of URL_FIELDS) {
    const v = o[f];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') fail(index, id, `${f} 는 문자열이어야 합니다`);
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      fail(index, id, `${f} 가 올바른 URL 이 아닙니다`);
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') fail(index, id, `${f} 는 http(s) URL 이어야 합니다`);
    out[f] = v.trim();
  }
  if (o.scopes !== undefined) {
    if (!Array.isArray(o.scopes) || !o.scopes.every(nonEmpty)) fail(index, id, 'scopes 는 문자열 배열이어야 합니다');
    out.scopes = (o.scopes as string[]).map((s) => s.trim());
  }
  if (!isBuiltinSocial(out)) {
    const hasEndpoints = !!(out.authorizationUrl && out.tokenUrl);
    if (!out.discoveryUrl && !hasEndpoints) fail(index, id, 'discoveryUrl 또는 authorizationUrl+tokenUrl 이 필요합니다');
    if (out.type === 'oauth2' && !out.discoveryUrl && !out.userInfoUrl) fail(index, id, 'oauth2 는 userInfoUrl 이 필요합니다');
  }
  return out;
}

// env 에서 공급자 목록을 읽어 검증한다. 비었거나 없으면 []. 잘못되면 Error(어느 항목이 왜 틀렸는지).
export function loadProviders(env: Record<string, string | undefined>): ProviderConfig[] {
  const text = env.AXLAB_OIDC_PROVIDERS?.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    // JSON 오류 메시지에 원문 조각이 섞일 수 있어 위치 정보만 남긴다
    const pos = /position (\d+)/.exec(e instanceof Error ? e.message : '')?.[1];
    throw new Error(`AXLAB_OIDC_PROVIDERS 가 올바른 JSON 이 아닙니다${pos ? ` (위치 ${pos})` : ''}`);
  }
  if (!Array.isArray(parsed)) throw new Error('AXLAB_OIDC_PROVIDERS 는 JSON 배열이어야 합니다');
  const list = parsed.map(validateEntry);
  const seen = new Set<string>();
  list.forEach((p, i) => {
    if (seen.has(p.id)) fail(i, p.id, 'id 가 겹칩니다');
    seen.add(p.id);
  });
  return list;
}

// 로그인 화면에 내려 줄 값 — id 와 표시 이름만(비밀·URL 은 서버에만).
export function publicProviders(list: ProviderConfig[]): { id: string; name: string }[] {
  return list.map((p) => ({ id: p.id, name: p.name }));
}

// Better Auth 옵션 조각: 내장 social provider 와 genericOAuth 설정으로 나눈다.
export function toAuthProviderOptions(list: ProviderConfig[]) {
  const socialProviders: Record<string, { clientId: string; clientSecret: string; scope?: string[] }> = {};
  const generic = [];
  for (const p of list) {
    if (isBuiltinSocial(p)) {
      socialProviders[p.id] = { clientId: p.clientId, clientSecret: p.clientSecret, ...(p.scopes ? { scope: p.scopes } : {}) };
    } else {
      generic.push({
        providerId: p.id,
        name: p.name,
        clientId: p.clientId,
        clientSecret: p.clientSecret,
        discoveryUrl: p.discoveryUrl,
        authorizationUrl: p.authorizationUrl,
        tokenUrl: p.tokenUrl,
        userInfoUrl: p.userInfoUrl,
        scopes: p.scopes ?? (p.type === 'oidc' ? ['openid', 'profile', 'email'] : undefined),
      });
    }
  }
  return { socialProviders, generic };
}

// 로그인 화면 오류 안내(콜백 실패 시 /login?error=코드).
export function externalLoginErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  if (code === 'account_not_linked') return '같은 이메일의 계정이 이미 있어요. 그 계정의 아이디와 비밀번호로 로그인해 주세요';
  if (code === 'email_not_found') return '로그인 공급자가 이메일을 알려 주지 않았어요';
  if (code === 'consent_required') return '처음 로그인이라 동의가 필요해요. 아래 필수 항목에 동의한 뒤 다시 눌러 주세요';
  return '외부 로그인에 실패했어요. 잠시 후 다시 시도해 주세요';
}
