// 운영 설정 파일 axlab.yaml — AXLAB_DATA_DIR/axlab.yaml(경로 바꾸기: AXLAB_CONFIG). 예시·설명은 레포 루트 axlab.example.yaml.
// - 운영자 정보·약관/개인정보 주소·최소 나이·로그인 공지(이 파일에만 있는 설정) → getSiteConfig()
// - 서버·로그인 설정(public_url·trust_proxy·…·oidc_providers)은 같은 이름의 환경 변수로 옮겨 기존 코드가 그대로 읽는다.
//   **환경 변수가 이긴다**: 이미 값이 있는 환경 변수는 건드리지 않고, 겹친 항목은 시작 배너에 알린다.
// - server.ts 가 시작할 때 bootConfig() 로 한 번 읽는다(형식이 틀리면 [오류] 후 종료). 바꾼 값은 다시 시작해야 반영된다.
// - 처음 실행 때 기본 경로에 파일이 없으면 모든 항목이 주석 처리된 예시를 0600 으로 만든다.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import yaml from 'js-yaml';

export interface Operator {
  name: string;
  contactEmail: string;
  contactPhone?: string;
  privacyOfficer?: { name: string; email: string };
}
export interface LegalConfig {
  termsUrl?: string;
  privacyUrl?: string;
  version?: string;
  minAge?: number;
  retentionNote?: string;
}
export interface ServerConfig {
  publicUrl?: string;
  trustProxy?: boolean;
  labDomain?: string;
  labPortRange?: string;
  maxUploadMb?: number;
}
export interface AuthConfig {
  allowSignup?: boolean;
  oidcProviders?: Record<string, unknown>[];
}
export interface AuditConfig {
  retentionDays?: number;
}
export const AUDIT_RETENTION_DEFAULT_DAYS = 365;
export interface SiteConfig {
  operator?: Operator;
  legal: LegalConfig;
  notice?: string;
  server: ServerConfig;
  auth: AuthConfig;
  audit?: AuditConfig;
}

export class ConfigError extends Error {
  constructor(
    readonly problems: string[],
    readonly file?: string,
  ) {
    super(`설정 파일${file ? `(${file})` : ''}을 읽지 못했어요:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
export const NOTICE_MAX = 1000;
const TEXT_MAX = 200;

type Obj = Record<string, unknown>;
const at = (path: string, key: string) => (path ? `${path}.${key}` : key);
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

// 검증 도우미: 문제를 모아 두었다가 한 번에 던진다.
class Checker {
  problems: string[] = [];
  bad(path: string, msg: string) {
    this.problems.push(`${path}: ${msg}`);
  }
  section(parent: Obj, key: string, path: string, allowed: string[]): Obj | undefined {
    const v = parent[key];
    if (v === undefined || v === null) return undefined;
    if (!isObj(v)) {
      this.bad(path, '항목을 묶은 객체여야 해요(아래 줄에 들여 써서 적기)');
      return undefined;
    }
    this.unknown(v, path, allowed);
    return v;
  }
  unknown(o: Obj, path: string, allowed: string[]) {
    for (const k of Object.keys(o)) {
      if (!allowed.includes(k)) this.bad(path ? `${path}.${k}` : k, `알 수 없는 항목이에요 — 오타인지 확인하세요(쓸 수 있는 항목: ${allowed.join(', ')})`);
    }
  }
  text(o: Obj, key: string, path: string, opts: { required?: boolean; max?: number; multiline?: boolean } = {}): string | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === '') {
      if (opts.required) this.bad(at(path, key), '값이 필요해요');
      return undefined;
    }
    if (typeof v !== 'string' && typeof v !== 'number') {
      this.bad(at(path, key), '글자(문자열)여야 해요');
      return undefined;
    }
    const s = String(v).trim();
    const max = opts.max ?? TEXT_MAX;
    if (s.length > max) this.bad(at(path, key), `${max}자 이하여야 해요`);
    else if (opts.multiline ? CONTROL.test(s) : /[\u0000-\u001f\u007f]/.test(s)) this.bad(at(path, key), '제어 문자를 쓸 수 없어요');
    else return s;
    return undefined;
  }
  email(o: Obj, key: string, path: string, required: boolean): string | undefined {
    const s = this.text(o, key, path, { required, max: 254 });
    if (s === undefined) return undefined;
    if (!EMAIL_RE.test(s)) {
      this.bad(at(path, key), '올바른 이메일 주소가 아니에요');
      return undefined;
    }
    return s;
  }
  url(o: Obj, key: string, path: string): string | undefined {
    const s = this.text(o, key, path, { max: 2000 });
    if (s === undefined) return undefined;
    try {
      const u = new URL(s);
      if (u.protocol === 'http:' || u.protocol === 'https:') return s;
    } catch {
      // 아래에서 알림
    }
    this.bad(at(path, key), 'http:// 또는 https:// 로 시작하는 주소여야 해요');
    return undefined;
  }
  bool(o: Obj, key: string, path: string): boolean | undefined {
    const v = o[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'boolean') {
      this.bad(at(path, key), 'true 또는 false 여야 해요(따옴표 없이)');
      return undefined;
    }
    return v;
  }
  int(o: Obj, key: string, path: string, min: number, max: number): number | undefined {
    const v = o[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      this.bad(at(path, key), `${min}~${max} 사이의 정수여야 해요`);
      return undefined;
    }
    return v;
  }
}

const TOP = ['operator', 'legal', 'notice', 'server', 'auth', 'audit'];

export function parseConfig(text: string, file?: string): SiteConfig {
  let doc: unknown;
  try {
    // CORE 스키마: 문자열·수·true/false·null 만(날짜·임의 타입 태그 없음)
    doc = yaml.load(text, { schema: yaml.CORE_SCHEMA, filename: file });
  } catch (e) {
    const ex = e as { reason?: string; mark?: { line: number; column: number }; message?: string };
    const where = ex.mark ? `줄 ${ex.mark.line + 1}, 칸 ${ex.mark.column + 1}` : '위치 모름';
    throw new ConfigError([`YAML 형식 오류(${where}): ${ex.reason ?? ex.message ?? '알 수 없는 오류'}`], file);
  }
  const out: SiteConfig = { legal: {}, server: {}, auth: {} };
  if (doc === undefined || doc === null) return out;
  if (!isObj(doc)) throw new ConfigError(['맨 위는 "항목: 값" 묶음이어야 해요(목록·글자 하나가 아니라)'], file);
  const c = new Checker();
  c.unknown(doc, '', TOP);

  const op = c.section(doc, 'operator', 'operator', ['name', 'contact_email', 'contact_phone', 'privacy_officer']);
  if (op) {
    const name = c.text(op, 'name', 'operator', { required: true });
    const contactEmail = c.email(op, 'contact_email', 'operator', true);
    const contactPhone = c.text(op, 'contact_phone', 'operator', { max: 40 });
    const po = c.section(op, 'privacy_officer', 'operator.privacy_officer', ['name', 'email']);
    let privacyOfficer: Operator['privacyOfficer'];
    if (po) {
      const pn = c.text(po, 'name', 'operator.privacy_officer', { required: true });
      const pe = c.email(po, 'email', 'operator.privacy_officer', true);
      if (pn && pe) privacyOfficer = { name: pn, email: pe };
    }
    if (name && contactEmail) out.operator = { name, contactEmail, ...(contactPhone ? { contactPhone } : {}), ...(privacyOfficer ? { privacyOfficer } : {}) };
  }

  const lg = c.section(doc, 'legal', 'legal', ['terms_url', 'privacy_url', 'version', 'min_age', 'retention_note']);
  if (lg) {
    const termsUrl = c.url(lg, 'terms_url', 'legal');
    const privacyUrl = c.url(lg, 'privacy_url', 'legal');
    const version = c.text(lg, 'version', 'legal', { max: 64 });
    const minAge = c.int(lg, 'min_age', 'legal', 1, 120);
    const retentionNote = c.text(lg, 'retention_note', 'legal', { max: 300 });
    out.legal = {
      ...(termsUrl ? { termsUrl } : {}),
      ...(privacyUrl ? { privacyUrl } : {}),
      ...(version ? { version } : {}),
      ...(minAge !== undefined ? { minAge } : {}),
      ...(retentionNote ? { retentionNote } : {}),
    };
  }

  const notice = c.text(doc, 'notice', '', { max: NOTICE_MAX, multiline: true });
  if (notice) out.notice = notice;

  const sv = c.section(doc, 'server', 'server', ['public_url', 'trust_proxy', 'lab_domain', 'lab_port_range', 'max_upload_mb']);
  if (sv) {
    const publicUrl = c.url(sv, 'public_url', 'server');
    const trustProxy = c.bool(sv, 'trust_proxy', 'server');
    const labDomain = c.text(sv, 'lab_domain', 'server', { max: 253 });
    if (labDomain && !/^[a-z0-9.-]+$/i.test(labDomain)) c.bad('server.lab_domain', '도메인 이름(영문·숫자·.·-)만 쓸 수 있어요(https:// 없이)');
    const labPortRange = c.text(sv, 'lab_port_range', 'server', { max: 20 });
    if (labPortRange && !/^\d{1,5}-\d{1,5}$/.test(labPortRange)) c.bad('server.lab_port_range', '"시작-끝" 형식이어야 해요(예: "3100-3199")');
    const maxUploadMb = c.int(sv, 'max_upload_mb', 'server', 1, 100_000);
    out.server = {
      ...(publicUrl ? { publicUrl } : {}),
      ...(trustProxy !== undefined ? { trustProxy } : {}),
      ...(labDomain && /^[a-z0-9.-]+$/i.test(labDomain) ? { labDomain } : {}),
      ...(labPortRange && /^\d{1,5}-\d{1,5}$/.test(labPortRange) ? { labPortRange } : {}),
      ...(maxUploadMb !== undefined ? { maxUploadMb } : {}),
    };
  }

  const au = c.section(doc, 'auth', 'auth', ['allow_signup', 'oidc_providers']);
  if (au) {
    const allowSignup = c.bool(au, 'allow_signup', 'auth');
    const list = au.oidc_providers;
    let oidcProviders: Obj[] | undefined;
    if (list !== undefined && list !== null) {
      if (!Array.isArray(list) || !list.every(isObj)) c.bad('auth.oidc_providers', '공급자 목록이어야 해요(각 줄을 "- id: ..." 로 시작)');
      else oidcProviders = list as Obj[];
      // 칸 하나하나는 시작할 때 외부 로그인 설정 검사(src/server/oidc-config.ts)가 본다 — 오류 문구가 한 곳에 있게
    }
    out.auth = { ...(allowSignup !== undefined ? { allowSignup } : {}), ...(oidcProviders ? { oidcProviders } : {}) };
  }

  const ad = c.section(doc, 'audit', 'audit', ['retention_days']);
  if (ad) {
    const retentionDays = c.int(ad, 'retention_days', 'audit', 1, 36_500);
    if (retentionDays !== undefined) out.audit = { retentionDays };
  }

  if (c.problems.length) throw new ConfigError(c.problems, file);
  return out;
}

// ── 환경 변수로 옮기기 ──────────────────────────────────────────────────────

const ENV_MAP: { key: string; env: string; get: (c: SiteConfig) => string | undefined }[] = [
  { key: 'server.public_url', env: 'AXLAB_PUBLIC_URL', get: (c) => c.server.publicUrl },
  { key: 'server.trust_proxy', env: 'AXLAB_TRUST_PROXY', get: (c) => (c.server.trustProxy === undefined ? undefined : String(c.server.trustProxy)) },
  { key: 'server.lab_domain', env: 'AXLAB_LAB_DOMAIN', get: (c) => c.server.labDomain },
  { key: 'server.lab_port_range', env: 'AXLAB_LAB_PORT_RANGE', get: (c) => c.server.labPortRange },
  { key: 'server.max_upload_mb', env: 'AXLAB_MAX_UPLOAD_MB', get: (c) => (c.server.maxUploadMb === undefined ? undefined : String(c.server.maxUploadMb)) },
  { key: 'auth.allow_signup', env: 'AXLAB_ALLOW_SIGNUP', get: (c) => (c.auth.allowSignup === undefined ? undefined : String(c.auth.allowSignup)) },
  { key: 'auth.oidc_providers', env: 'AXLAB_OIDC_PROVIDERS', get: (c) => (c.auth.oidcProviders ? JSON.stringify(c.auth.oidcProviders) : undefined) },
];

/** YAML 값을 비어 있는 환경 변수에만 넣는다. 환경 변수가 이겨서 쓰지 않은 YAML 항목 목록을 돌려준다. */
export function applyConfigToEnv(cfg: SiteConfig, env: Record<string, string | undefined>): string[] {
  const overridden: string[] = [];
  for (const m of ENV_MAP) {
    const v = m.get(cfg);
    if (v === undefined) continue;
    if (env[m.env] !== undefined && env[m.env]!.trim() !== '') {
      overridden.push(`${m.key} (${m.env})`);
      continue;
    }
    env[m.env] = v;
  }
  return overridden;
}

// ── 파일 ────────────────────────────────────────────────────────────────────

type Env = Record<string, string | undefined>;

export function configPath(env: Env = process.env): string {
  const explicit = env.AXLAB_CONFIG?.trim();
  if (explicit) return resolve(explicit);
  return join(resolve(env.AXLAB_DATA_DIR || './data'), 'axlab.yaml');
}

// 처음 실행 때 만들 예시: 앱 위치(AXLAB_APP_ROOT)의 axlab.example.yaml. 없으면(이상한 설치) 안내 한 줄.
export function exampleConfigText(env: Env = process.env): string {
  const file = join(resolve(env.AXLAB_APP_ROOT || process.cwd()), 'axlab.example.yaml');
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '# AXLAB 운영 설정 파일 — 항목은 레포의 axlab.example.yaml 을 참고하세요.\n';
  }
}

export interface LoadResult {
  path: string;
  config: SiteConfig;
  created: boolean;
  warnings: string[];
}

export function loadConfigFile(env: Env, opts: { generate: boolean; exampleText?: string }): LoadResult {
  const path = configPath(env);
  const explicit = !!env.AXLAB_CONFIG?.trim();
  if (!existsSync(path)) {
    if (explicit) throw new ConfigError([`AXLAB_CONFIG 로 지정한 파일이 없어요: ${path}`], path);
    if (!opts.generate) return { path, config: emptyConfig(), created: false, warnings: [] };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, opts.exampleText ?? exampleConfigText(env), { mode: 0o600, flag: 'wx' });
    chmodSync(path, 0o600);
    return { path, config: emptyConfig(), created: true, warnings: [] };
  }
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new ConfigError([`파일을 읽을 수 없어요(${(e as NodeJS.ErrnoException).code ?? 'error'})`], path);
  }
  const config = parseConfig(text, path);
  const warnings: string[] = [];
  if (process.platform !== 'win32' && config.auth.oidcProviders?.some((p) => p.clientSecret)) {
    const mode = statSync(path).mode & 0o777;
    if (mode & 0o077) warnings.push(`${path} 에 외부 로그인 비밀(clientSecret)이 있는데 다른 사용자도 읽을 수 있어요(권한 ${mode.toString(8)}) — chmod 600 ${path}`);
  }
  return { path, config, created: false, warnings };
}

const emptyConfig = (): SiteConfig => ({ legal: {}, server: {}, auth: {} });

// ── 프로세스 안 공유(server.ts 와 Next 번들이 같은 값을 보게 globalThis) ─────────

const g = globalThis as unknown as { __axlabSiteConfig?: { path: string; config: SiteConfig } };

export interface BootResult extends LoadResult {
  overridden: string[];
}

/** 시작할 때 한 번: 읽기(없으면 예시 만들기) → 환경 변수 채우기 → 사이트 설정 보관. 형식 오류는 ConfigError. */
export function bootConfig(env: Env = process.env, opts: { exampleText?: string } = {}): BootResult {
  const r = loadConfigFile(env, { generate: true, exampleText: opts.exampleText });
  const overridden = applyConfigToEnv(r.config, env);
  g.__axlabSiteConfig = { path: r.path, config: r.config };
  return { ...r, overridden };
}

/** 운영자·약관·공지 설정. 시작할 때 읽은 값(없으면 지금 읽되 파일을 만들지 않는다). */
export function getSiteConfig(env: Env = process.env): SiteConfig {
  const path = configPath(env);
  if (g.__axlabSiteConfig?.path === path) return g.__axlabSiteConfig.config;
  const { config } = loadConfigFile(env, { generate: false });
  g.__axlabSiteConfig = { path, config };
  return config;
}

export function resetSiteConfigForTests(): void {
  g.__axlabSiteConfig = undefined;
}

// ── 화면에 내려 줄 값 ─────────────────────────────────────────────────────

export interface PublicLegal {
  termsUrl?: string;
  privacyUrl?: string;
  minAge?: number;
  retentionNote?: string;
  notice?: string;
  operator?: Operator;
}

export function publicLegal(cfg: SiteConfig): PublicLegal {
  const { termsUrl, privacyUrl, minAge, retentionNote } = cfg.legal;
  return {
    ...(termsUrl ? { termsUrl } : {}),
    ...(privacyUrl ? { privacyUrl } : {}),
    ...(minAge !== undefined ? { minAge } : {}),
    ...(retentionNote ? { retentionNote } : {}),
    ...(cfg.notice ? { notice: cfg.notice } : {}),
    ...(cfg.operator ? { operator: cfg.operator } : {}),
  };
}
