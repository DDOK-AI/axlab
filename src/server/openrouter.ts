// OpenRouter 관리(Provisioning) API 클라이언트 — 학습자별 키 발급·조회·회수. 여기서만 OpenRouter 로 요청을 보낸다.
// 주소는 AXLAB_OPENROUTER_API(테스트의 가짜 서버·사설 프록시), 없으면 공식 주소. 모든 호출 15초 제한.
// 키(관리 키·발급된 키)는 요청 헤더·응답 본문에만 있고, 오류 문구·로그에는 넣지 않는다.
import { log } from './log';

export const OPENROUTER_API = 'https://openrouter.ai/api/v1';
const TIMEOUT_MS = 15_000;

export const openrouterBase = (): string => (process.env.AXLAB_OPENROUTER_API?.trim() || OPENROUTER_API).replace(/\/+$/, '');

/** kind: auth = 키가 거부됨(401·403), unreachable = 연결·시간 초과·5xx, other = 그 밖의 응답(404·4xx) */
export class OpenRouterError extends Error {
  constructor(
    public kind: 'auth' | 'unreachable' | 'other',
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'OpenRouterError';
  }
}

async function call(mgmtKey: string, method: string, path: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(openrouterBase() + path, {
      method,
      headers: { authorization: `Bearer ${mgmtKey}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    log.warn('openrouter unreachable', { method, path: path.replace(/\/[^/]+$/, '/:hash') });
    throw new OpenRouterError('unreachable', 0, 'OpenRouter unreachable');
  }
  if (!res.ok) {
    log.warn('openrouter error status', { method, status: res.status });
    const kind = res.status === 401 || res.status === 403 ? 'auth' : res.status >= 500 || res.status === 429 ? 'unreachable' : 'other';
    throw new OpenRouterError(kind, res.status, `OpenRouter ${res.status}`);
  }
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new OpenRouterError('other', res.status, 'OpenRouter invalid response');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 목록 조회 — 관리 키가 맞는지 확인하는 데 쓴다(실패하면 OpenRouterError) */
export async function verifyManagementKey(mgmtKey: string): Promise<void> {
  await call(mgmtKey, 'GET', '/keys');
}

export interface CreatedKey {
  hash: string;
  key: string;
}

export async function createKey(mgmtKey: string, name: string, limitUsd: number): Promise<CreatedKey> {
  const r = await call(mgmtKey, 'POST', '/keys', { name, limit: limitUsd });
  const hash = isObj(r) && isObj(r.data) ? r.data.hash : undefined;
  const key = isObj(r) ? r.key : undefined;
  if (typeof hash !== 'string' || !hash || typeof key !== 'string' || !key) throw new OpenRouterError('other', 200, 'OpenRouter invalid response');
  return { hash, key };
}

export interface KeyInfo {
  usage: number;
  limit: number | null;
  disabled: boolean;
}

export async function getKey(mgmtKey: string, hash: string): Promise<KeyInfo> {
  const r = await call(mgmtKey, 'GET', '/keys/' + encodeURIComponent(hash));
  const d = isObj(r) && isObj(r.data) ? r.data : null;
  if (!d) throw new OpenRouterError('other', 200, 'OpenRouter invalid response');
  return {
    usage: typeof d.usage === 'number' && Number.isFinite(d.usage) ? d.usage : 0,
    limit: typeof d.limit === 'number' && Number.isFinite(d.limit) ? d.limit : null,
    disabled: d.disabled === true,
  };
}

export async function disableKey(mgmtKey: string, hash: string): Promise<void> {
  await call(mgmtKey, 'PATCH', '/keys/' + encodeURIComponent(hash), { disabled: true });
}

export async function deleteKey(mgmtKey: string, hash: string): Promise<void> {
  await call(mgmtKey, 'DELETE', '/keys/' + encodeURIComponent(hash));
}
