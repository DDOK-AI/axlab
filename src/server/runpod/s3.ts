// S3 호환 저장소 SigV4 쿼리 서명(presigned URL)·작은 객체 요청·연결 시험. 의존성 없음(node:crypto·http).
// 파드에는 이 서명 URL 만 간다 — 접근 키·비밀 키는 서버 밖으로 나가지 않는다(spec "실패로 볼 것").
// 서명: AWS4-HMAC-SHA256, 서명 머리글 host 하나, 본문 UNSIGNED-PAYLOAD(파드의 `curl -X PUT -T` 는 Content-Type 을 보내지 않는다 —
// lms-boot-lib.sh ws_snapshot_upload). 경로는 RFC 3986 비예약 글자 밖을 %XX 로(슬래시는 그대로, S3 는 두 번 인코딩하지 않는다).
// 주소 모양: 가상 호스트(<bucket>.<host>/<key>) 또는 경로 스타일(<host>/<bucket>/<key>) — MinIO·R2·IP 주소·점 든 버킷은 경로 스타일.
// 만료 상한 7일(604800초 — SigV4 상한). 공식 시험 벡터(AWS S3 문서 "Authenticating Requests: Using Query Parameters")로 검증한다.
// 서버가 직접 보내는 요청(연결 시험·자료 올리기)은 강사가 적은 주소로 가므로 SSRF 를 막는다(assertS3Endpoint·s3Request):
//  https 만, 이름을 풀어(dns.lookup all) 하나라도 내부 주소(루프백·0/8·RFC1918·CGNAT·링크 로컬/메타데이터·멀티캐스트·
//  fe80::/10·fc00::/7·::1·IPv4 매핑)면 거부, 검사한 주소로 연결을 고정(lookup 옵션 — DNS 리바인딩 방지), 리다이렉트는 따라가지 않는다.
//  어차피 RunPod 파드가 닿을 수 있어야 하는 주소라 공개 https 가 맞다. 예외 AXLAB_S3_ALLOW_PRIVATE=true(정확히 이 값)는 시험·개발 전용(검사 전부 끔). 이름 풀이는 5초 제한.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { log } from '../log';

export interface S3Config {
  /** http(s)://호스트[:포트] (경로 없음) */
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** true = <host>/<bucket>/<key>, false = <bucket>.<host>/<key> */
  pathStyle: boolean;
}

export type S3Method = 'GET' | 'PUT' | 'DELETE' | 'HEAD';

export const S3_MAX_EXPIRES = 604800;
const ALGO = 'AWS4-HMAC-SHA256';

/** AWS 엔드포인트이고 버킷 이름에 점이 없을 때만 가상 호스트(점이 있으면 TLS 와일드카드 인증서에 안 맞는다). 그 밖(MinIO·R2·IP)은 경로 스타일 */
export function defaultPathStyle(endpoint: string, bucket: string): boolean {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return true;
  }
  return !(host === 'amazonaws.com' || host.endsWith('.amazonaws.com')) || bucket.includes('.');
}

/** RFC 3986 비예약(A-Z a-z 0-9 - _ . ~) 밖은 %XX(대문자) — SigV4 UriEncode */
function uriEncode(s: string, keepSlash: boolean): string {
  let out = '';
  for (const b of Buffer.from(s, 'utf8')) {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9\-_.~]/.test(c) || (keepSlash && c === '/')) out += c;
    else out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();
const sha256Hex = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex');

/** 20130524T000000Z 모양 */
function amzDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function target(cfg: S3Config, key: string): { origin: string; host: string; path: string } {
  const u = new URL(cfg.endpoint);
  const k = key.replace(/^\/+/, '');
  // URL.host 는 기본 포트(80/443)를 뺀다 — 서명의 host 머리글도 같아야 한다(curl·node 가 보내는 Host 와 같은 모양)
  if (cfg.pathStyle) return { origin: `${u.protocol}//${u.host}`, host: u.host, path: '/' + uriEncode(cfg.bucket, false) + '/' + uriEncode(k, true) };
  const host = `${cfg.bucket}.${u.host}`;
  return { origin: `${u.protocol}//${host}`, host, path: '/' + uriEncode(k, true) };
}

/**
 * SigV4 쿼리 서명 URL. expiresSec 1~604800. now 는 시험용(기본 지금).
 * 서명 머리글은 host 하나뿐이라 받는 쪽은 Content-Type 등을 마음대로 보내도 된다.
 */
export function presign(cfg: S3Config, method: S3Method, key: string, expiresSec: number, now: Date = new Date()): string {
  if (!Number.isInteger(expiresSec) || expiresSec < 1 || expiresSec > S3_MAX_EXPIRES) throw new Error('presign: expires must be 1..604800');
  const { origin, host, path } = target(cfg, key);
  const date = amzDate(now);
  const day = date.slice(0, 8);
  const scope = `${day}/${cfg.region}/s3/aws4_request`;
  const query: [string, string][] = [
    ['X-Amz-Algorithm', ALGO],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', date],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  const canonicalQuery = query
    .map(([k, v]) => [uriEncode(k, false), uriEncode(v, false)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalRequest = [method, path, canonicalQuery, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = [ALGO, date, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + cfg.secretAccessKey, day), cfg.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  return `${origin}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}


// ── 주소 검사(SSRF) ─────────────────────────────────────────────────────────────

/** 저장·연결 시험 화면 문구 */
export const S3_ENDPOINT_NOT_PUBLIC = 'S3 주소는 RunPod 파드가 닿을 수 있는 공개 https 주소여야 해요 (내부·사설 주소나 찾을 수 없는 주소는 쓸 수 없어요)';
export const S3_UNREACHABLE = 'S3 저장소에 연결하지 못했어요';

// 두 목록을 따로 둔다 — 한 BlockList 에 IPv6 매핑 대역(::ffff:0:0/96)을 넣으면 모든 IPv4 가 거기에 맞는다
const BLOCKED4 = new BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOCKED4.addSubnet(addr, bits, 'ipv4');
// IPv4 매핑(::ffff:0:0/96)·NAT64(64:ff9b::/96)는 통째로 막는다 — 공개 S3 가 이 모양으로 풀릴 일이 없고, 안쪽 IPv4 판정을 건너뛰는 길이 된다
const BLOCKED6 = new BlockList();
for (const [addr, bits] of [
  // ::/96(IPv4 호환, :: ·::1 포함)·IPv4 매핑·NAT64(전역·로컬 64:ff9b:1::/48)·버림 100::/64·Teredo 2001::/32·문서 2001:db8::/32·
  // 6to4 2002::/16(IPv4 를 품는다)·링크 로컬·옛 사이트 로컬 fec0::/10·ULA·멀티캐스트
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['2002::', 16], ['fe80::', 10], ['fec0::', 10], ['fc00::', 7], ['ff00::', 8],
] as const) BLOCKED6.addSubnet(addr, bits, 'ipv6');

/** 내부·사설 주소인가(주소 모양이 아니면 true) */
export function isBlockedAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return BLOCKED4.check(ip, 'ipv4');
  if (v === 6) return BLOCKED6.check(ip, 'ipv6');
  return true;
}

type Resolved = { address: string; family: 4 | 6 };
type Resolver = (host: string) => Promise<Resolved[]>;
/** 이름 풀이 시간 제한 — getaddrinfo 는 스스로 끝나지 않을 수 있다(저장·연결 시험 요청이 매달리지 않게) */
export const S3_DNS_TIMEOUT_MS = 5000;
const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const timer = new Promise<never>((_r, reject) => {
    t = setTimeout(() => reject(Object.assign(new Error('lookup timed out'), { code: 'ETIMEOUT' })), ms);
  });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}
let net: { resolve: Resolver; isBlocked: (ip: string) => boolean } = { resolve: systemResolver, isBlocked: isBlockedAddress };

/** 시험용: 이름 풀이·차단 판정을 바꾼다(null = 원래대로) */
export function setS3NetForTests(n: Partial<typeof net> | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  net = { resolve: n?.resolve ?? systemResolver, isBlocked: n?.isBlocked ?? isBlockedAddress };
}

/** 정확히 `true` 일 때만(TRUE·공백 붙은 값은 꺼짐) */
export const s3AllowPrivate = () => process.env.AXLAB_S3_ALLOW_PRIVATE === 'true';

export class S3EndpointError extends Error {
  constructor(public reason: string) {
    super(`S3 endpoint rejected: ${reason}`);
    this.name = 'S3EndpointError';
  }
}

/**
 * 요청할 주소 검사 → 연결에 쓸 주소 하나(예외 켜짐이면 null = 시스템 이름 풀이 그대로).
 * https 아님·이름 못 풂·풀린 주소 중 하나라도 내부 주소면 S3EndpointError.
 */
export async function resolveS3Target(url: string | URL): Promise<Resolved | null> {
  if (s3AllowPrivate()) return null;
  const u = typeof url === 'string' ? new URL(url) : url;
  if (u.protocol !== 'https:') throw new S3EndpointError('https required');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addrs: Resolved[];
  try {
    addrs = isIP(host) ? [{ address: host, family: isIP(host) === 6 ? 6 : 4 }] : await withTimeout(net.resolve(host), S3_DNS_TIMEOUT_MS);
  } catch (e) {
    throw new S3EndpointError(`lookup failed (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  if (!addrs.length) throw new S3EndpointError('no address');
  const bad = addrs.find((a) => net.isBlocked(a.address));
  if (bad) throw new S3EndpointError(`blocked address ${bad.address}`);
  return addrs[0];
}

/** 저장할 때 검사(가상 호스트면 버킷 이름이 붙은 호스트도). 틀리면 S3EndpointError */
export async function assertS3Endpoint(endpoint: string, bucket: string): Promise<void> {
  await resolveS3Target(endpoint);
  if (!defaultPathStyle(endpoint, bucket)) {
    const u = new URL(endpoint);
    u.hostname = `${bucket}.${u.hostname}`;
    await resolveS3Target(u);
  }
}

const pinnedLookup = (r: Resolved): LookupFunction => (_host, opts, cb) => {
  if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: Resolved[]) => void)(null, [r]);
  else cb(null, r.address, r.family);
};

// ── 서버가 직접 보내는 요청(자료 올리기·연결 시험) ─────────────────────────────────────

export interface S3Response {
  status: number;
  body: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

const TIMEOUT_MS = 20_000;
const MAX_BODY = 1024 * 1024;

/**
 * 서명 URL 로 요청 하나. body 가 스트림이면 length 가 꼭 있어야 한다(S3 는 chunked PUT 을 받지 않는다 — Content-Length 필수).
 * 보내기 전에 주소를 검사하고 그 주소로 연결을 고정한다(S3EndpointError). 리다이렉트(3xx)는 따라가지 않고 그대로 돌려준다.
 * 응답 본문은 1MB 까지만 모은다(오류 XML·작은 객체용). 시간 제한: 연결·무응답 20초(본문 전송 중에는 소켓 무응답 기준).
 */
export async function s3Request(url: string, method: S3Method, body?: { data: Buffer } | { stream: Readable; length: number }): Promise<S3Response> {
  const u = new URL(url);
  let pinned: Resolved | null;
  try {
    pinned = await resolveS3Target(u);
  } catch (e) {
    if (body && 'stream' in body) body.stream.destroy();
    throw e;
  }
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (body) headers['content-length'] = String('data' in body ? body.data.length : body.length);
    const opts = { method, headers, timeout: TIMEOUT_MS, ...(pinned ? { lookup: pinnedLookup(pinned) } : {}) };
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, opts, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size <= MAX_BODY) chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), headers: res.headers }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('S3 request timed out')));
    req.on('error', reject);
    if (!body) req.end();
    else if ('data' in body) req.end(body.data);
    else {
      body.stream.on('error', (e) => req.destroy(e));
      body.stream.pipe(req);
    }
  });
}

/** S3 오류 XML 의 <Code> (없으면 HTTP 상태). 메시지·요청 id 는 버린다(서명 URL·키 조각이 섞이지 않게) */
export function s3ErrorCode(r: S3Response): string {
  const m = /<Code>([A-Za-z0-9.]{1,64})<\/Code>/.exec(r.body.toString('utf8'));
  return m ? m[1] : `HTTP ${r.status}`;
}

export type S3TestResult =
  | { ok: true }
  /** 저장소가 S3 오류로 답함(<Code>) — 자격증명·버킷 문제를 고칠 수 있게 코드만 */
  | { ok: false; step: 'put' | 'get' | 'delete'; code: string }
  /** 그 밖(연결 실패·막힌 주소·S3 가 아닌 응답) — 포트·시간 단서를 주지 않게 한 문구로. 자세한 까닭은 서버 로그에만 */
  | { ok: false; code: 'unreachable'; message: string };

const S3_CODE_RE = /<Code>([A-Za-z0-9.]{1,64})<\/Code>/;

/**
 * 연결 시험: prefix 아래 작은 객체를 PUT → GET(내용 비교) → DELETE. S3 오류 응답이면 단계와 <Code> 만,
 * 그 밖의 실패는 모두 { code: 'unreachable', message: S3_UNREACHABLE } 하나로(자세한 까닭은 로그 — 서명 URL 은 남기지 않는다).
 */
export async function testS3(cfg: S3Config, prefix: string): Promise<S3TestResult> {
  const key = `${prefix.replace(/^\/+|\/+$/g, '')}/.axlab-connection-test-${randomBytes(6).toString('hex')}`;
  const data = Buffer.from(`axlab s3 test ${new Date().toISOString()}\n`, 'utf8');
  const unreachable = (step: string, cause: string): S3TestResult => {
    log.warn('runpod s3 test failed', { step, cause });
    return { ok: false, code: 'unreachable', message: S3_UNREACHABLE };
  };
  const step = async (name: 'put' | 'get' | 'delete', fn: () => Promise<S3Response>, ok: (r: S3Response) => boolean): Promise<S3TestResult | null> => {
    let r: S3Response;
    try {
      r = await fn();
    } catch (e) {
      return unreachable(name, (e as Error).message);
    }
    if (ok(r)) return null;
    const m = S3_CODE_RE.exec(r.body.toString('utf8'));
    return m ? { ok: false, step: name, code: m[1] } : unreachable(name, `HTTP ${r.status}`);
  };
  const ok2xx = (r: S3Response) => r.status >= 200 && r.status < 300;
  const put = await step('put', () => s3Request(presign(cfg, 'PUT', key, 300), 'PUT', { data }), ok2xx);
  if (put) return put;
  let deleted = false;
  try {
    const got = await step('get', () => s3Request(presign(cfg, 'GET', key, 300), 'GET'), (r) => ok2xx(r) && r.body.equals(data));
    if (got) return got;
    const del = await step('delete', () => s3Request(presign(cfg, 'DELETE', key, 300), 'DELETE'), ok2xx);
    deleted = !del;
    return del ?? { ok: true };
  } finally {
    // PUT 이 됐으면 시험 객체를 남기지 않는다 — GET 이 실패했거나 DELETE 를 못 했을 때 한 번 더(결과는 보지 않음)
    if (!deleted) await s3Request(presign(cfg, 'DELETE', key, 300), 'DELETE').catch(() => {});
  }
}
