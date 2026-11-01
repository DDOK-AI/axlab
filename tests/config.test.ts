import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inject } from 'vitest';
import { afterEach, describe, expect, test } from 'vitest';
import {
  applyConfigToEnv,
  bootConfig,
  ConfigError,
  configPath,
  getSiteConfig,
  loadConfigFile,
  parseConfig,
  publicLegal,
  resetSiteConfigForTests,
} from '@/server/config';

// 운영 설정 파일(axlab.yaml): 스키마 검증·한국어 오류, 환경 변수 우선, 처음 실행 때 주석 처리된 예시 생성(0600).
const root = join(__dirname, '..');
const example = readFileSync(join(root, 'axlab.example.yaml'), 'utf8');
const tmp = () => mkdtempSync(join(inject('axlabTestTmp') ?? tmpdir(), 'axlab-cfg-'));

afterEach(() => resetSiteConfigForTests());

// 예시 파일의 주석('# ')을 걷어 낸 것 — 모든 항목이 켜진 설정
function uncomment(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/^# ?/, ''))
    .filter((l) => /^\s*([a-zA-Z_]+:|- )/.test(l))
    .join('\n');
}

describe('parseConfig', () => {
  test('빈 문서·주석뿐인 문서는 빈 설정', () => {
    expect(parseConfig('')).toEqual({ legal: {}, server: {}, auth: {} });
    expect(parseConfig(example)).toEqual({ legal: {}, server: {}, auth: {} });
  });

  test('예시의 모든 항목을 켜면 올바른 설정이다', () => {
    const cfg = parseConfig(uncomment(example));
    expect(cfg.operator).toEqual({
      name: 'OO교육센터',
      contactEmail: 'help@example.com',
      contactPhone: '02-000-0000',
      privacyOfficer: { name: '홍길동', email: 'privacy@example.com' },
    });
    expect(cfg.legal).toEqual({
      termsUrl: 'https://example.com/terms',
      privacyUrl: 'https://example.com/privacy',
      version: '2026-11-01',
      minAge: 14,
      retentionNote: '탈퇴 요청 시 지체 없이 파기합니다',
    });
    expect(cfg.notice).toContain('실습용');
    expect(cfg.server).toEqual({
      publicUrl: 'https://lms.example.com',
      trustProxy: true,
      labDomain: 'lab.example.com',
      labPortRange: '3100-3199',
      maxUploadMb: 200,
    });
    expect(cfg.auth.allowSignup).toBe(false);
    expect(cfg.auth.oidcProviders?.[0]).toMatchObject({ id: 'keycloak', clientSecret: '<비밀>' });
  });

  test('오류는 모두 모아 한국어로(항목 경로 포함)', () => {
    const bad = [
      'opertor: {name: x}',
      'legal:',
      '  min_age: 14.5',
      '  terms_url: "ftp://x"',
      'server:',
      '  trust_proxy: "yes"',
      '  max_upload_mb: -1',
      'operator:',
      '  contact_email: nope',
    ].join('\n');
    let err: unknown;
    try {
      parseConfig(bad);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const msgs = (err as ConfigError).problems;
    expect(msgs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/opertor.*알 수 없는 항목/),
        expect.stringMatching(/legal\.min_age.*정수/),
        expect.stringMatching(/legal\.terms_url.*http/),
        expect.stringMatching(/server\.trust_proxy.*true 또는 false/),
        expect.stringMatching(/server\.max_upload_mb/),
        expect.stringMatching(/operator\.name.*필요/),
        expect.stringMatching(/operator\.contact_email.*이메일/),
      ]),
    );
    expect((err as Error).message).toMatch(/^설정 파일/);
  });

  test('YAML 문법 오류는 줄 번호와 함께', () => {
    expect(() => parseConfig('legal:\n  terms_url: "a\n  x: [')).toThrow(/줄 \d+/);
  });

  test('최상위가 객체가 아니면 오류', () => {
    expect(() => parseConfig('- a\n- b')).toThrow(ConfigError);
  });

  test('min_age 범위·privacy_officer 반쪽·lab_port_range 형식·oidc 배열', () => {
    expect(() => parseConfig('legal: {min_age: 0}')).toThrow(/min_age/);
    expect(() => parseConfig('legal: {min_age: 121}')).toThrow(/min_age/);
    expect(() => parseConfig('operator: {name: a, contact_email: a@b.co, privacy_officer: {name: b}}')).toThrow(/privacy_officer\.email/);
    expect(() => parseConfig('server: {lab_port_range: "3100"}')).toThrow(/lab_port_range/);
    expect(() => parseConfig('auth: {oidc_providers: {id: x}}')).toThrow(/oidc_providers.*목록/);
    expect(() => parseConfig('notice: ' + 'a'.repeat(1001))).toThrow(/notice/);
  });

  test('YAML 별칭 폭탄 같은 이상한 입력도 예외로 끝난다(타입 태그 금지)', () => {
    expect(() => parseConfig('legal: !!js/function "function(){}"')).toThrow(ConfigError);
  });
});

describe('applyConfigToEnv — 환경 변수가 이긴다', () => {
  test('비어 있는 환경 변수만 채우고, 겹친 항목은 알려 준다', () => {
    const env: Record<string, string | undefined> = { AXLAB_PUBLIC_URL: 'https://env.example.com', AXLAB_ALLOW_SIGNUP: '' };
    const cfg = parseConfig(
      [
        'server: {public_url: "https://yaml.example.com", trust_proxy: true, lab_port_range: "3100-3199", max_upload_mb: 50, lab_domain: lab.example.com}',
        'auth:',
        '  allow_signup: true',
        '  oidc_providers: [{id: kc, name: 사내, type: oidc, discoveryUrl: "https://sso/x", clientId: a, clientSecret: b}]',
      ].join('\n'),
    );
    const overridden = applyConfigToEnv(cfg, env);
    expect(env.AXLAB_PUBLIC_URL).toBe('https://env.example.com');
    expect(env.AXLAB_TRUST_PROXY).toBe('true');
    expect(env.AXLAB_ALLOW_SIGNUP).toBe('true');
    expect(env.AXLAB_LAB_PORT_RANGE).toBe('3100-3199');
    expect(env.AXLAB_MAX_UPLOAD_MB).toBe('50');
    expect(env.AXLAB_LAB_DOMAIN).toBe('lab.example.com');
    expect(JSON.parse(env.AXLAB_OIDC_PROVIDERS!)).toEqual([{ id: 'kc', name: '사내', type: 'oidc', discoveryUrl: 'https://sso/x', clientId: 'a', clientSecret: 'b' }]);
    expect(overridden).toEqual(['server.public_url (AXLAB_PUBLIC_URL)']);
  });
});

describe('파일 읽기·처음 실행', () => {
  test('기본 경로는 AXLAB_DATA_DIR/axlab.yaml, AXLAB_CONFIG 가 있으면 그 경로', () => {
    expect(configPath({ AXLAB_DATA_DIR: '/d' })).toBe('/d/axlab.yaml');
    expect(configPath({ AXLAB_DATA_DIR: '/d', AXLAB_CONFIG: '/etc/axlab.yaml' })).toBe('/etc/axlab.yaml');
  });

  test('기본 경로에 없으면 주석 처리된 예시를 0600 으로 만들고 빈 설정', () => {
    const dir = tmp();
    const r = loadConfigFile({ AXLAB_DATA_DIR: dir }, { generate: true, exampleText: example });
    const file = join(dir, 'axlab.yaml');
    expect(r.created).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(example);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(r.config).toEqual({ legal: {}, server: {}, auth: {} });
    // 두 번째는 만들지 않는다
    expect(loadConfigFile({ AXLAB_DATA_DIR: dir }, { generate: true, exampleText: example }).created).toBe(false);
  });

  test('AXLAB_CONFIG 로 지정한 파일이 없으면 오류(오타로 설정이 빠지지 않게)', () => {
    const dir = tmp();
    expect(() => loadConfigFile({ AXLAB_DATA_DIR: dir, AXLAB_CONFIG: join(dir, 'nope.yaml') }, { generate: true, exampleText: example })).toThrow(/AXLAB_CONFIG.*없어요/);
  });

  test('다른 사람이 읽을 수 있는 파일에 clientSecret 이 있으면 경고', () => {
    if (process.platform === 'win32') return;
    const dir = tmp();
    const file = join(dir, 'axlab.yaml');
    writeFileSync(file, 'auth:\n  oidc_providers: [{id: kc, name: a, type: oidc, discoveryUrl: "https://x/y", clientId: a, clientSecret: s}]\n');
    chmodSync(file, 0o644);
    const r = loadConfigFile({ AXLAB_DATA_DIR: dir }, { generate: false, exampleText: example });
    expect(r.warnings.join('\n')).toMatch(/chmod 600/);
  });

  test('bootConfig: 읽고 환경 변수에 반영, 사이트 설정은 getSiteConfig 로', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'axlab.yaml'), 'legal: {terms_url: "https://t.example/terms", min_age: 14}\nserver: {max_upload_mb: 10}\nnotice: 안녕\n');
    const env: Record<string, string | undefined> = { AXLAB_DATA_DIR: dir };
    const r = bootConfig(env, { exampleText: example });
    expect(r.path).toBe(join(dir, 'axlab.yaml'));
    expect(env.AXLAB_MAX_UPLOAD_MB).toBe('10');
    expect(getSiteConfig(env).legal).toEqual({ termsUrl: 'https://t.example/terms', minAge: 14 });
    expect(getSiteConfig(env).notice).toBe('안녕');
  });

  test('getSiteConfig: 파일이 없으면(아직 만들기 전) 빈 설정 — 만들지 않는다', () => {
    const dir = tmp();
    expect(getSiteConfig({ AXLAB_DATA_DIR: dir })).toEqual({ legal: {}, server: {}, auth: {} });
    expect(existsSync(join(dir, 'axlab.yaml'))).toBe(false);
  });

  test('publicLegal: 화면에 내려 줄 값만(서버 설정·비밀 없음)', () => {
    const cfg = parseConfig(uncomment(example));
    const p = publicLegal(cfg);
    expect(p).toEqual({
      termsUrl: 'https://example.com/terms',
      privacyUrl: 'https://example.com/privacy',
      minAge: 14,
      retentionNote: '탈퇴 요청 시 지체 없이 파기합니다',
      notice: cfg.notice,
      operator: { name: 'OO교육센터', contactEmail: 'help@example.com', contactPhone: '02-000-0000', privacyOfficer: { name: '홍길동', email: 'privacy@example.com' } },
    });
    expect(JSON.stringify(p)).not.toMatch(/clientSecret|lms\.example/);
  });
});
