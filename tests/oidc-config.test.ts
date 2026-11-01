import { expect, test } from 'vitest';
import { externalLoginErrorMessage, loadProviders, publicProviders, toAuthProviderOptions } from '@/server/oidc-config';

const kc = { id: 'keycloak', name: '사내 계정', type: 'oidc', discoveryUrl: 'https://sso.example.com/.well-known/openid-configuration', clientId: 'cid', clientSecret: 'S3CRET-VALUE' };
const gh = { id: 'legacy', name: '레거시', type: 'oauth2', authorizationUrl: 'https://a.example.com/auth', tokenUrl: 'https://a.example.com/token', userInfoUrl: 'https://a.example.com/me', clientId: 'c2', clientSecret: 'S3CRET-2', scopes: ['email'] };
const env = (v: unknown) => ({ AXLAB_OIDC_PROVIDERS: typeof v === 'string' ? v : JSON.stringify(v) });

test('env 없음·빈 값 → 빈 배열', () => {
  expect(loadProviders({})).toEqual([]);
  expect(loadProviders(env('  '))).toEqual([]);
  expect(loadProviders(env([]))).toEqual([]);
});

test('정상 2개 → 2개 설정, 로그인 화면용 목록은 id·이름만', () => {
  const list = loadProviders(env([kc, gh]));
  expect(list.map((p) => p.id)).toEqual(['keycloak', 'legacy']);
  expect(publicProviders(list)).toEqual([{ id: 'keycloak', name: '사내 계정' }, { id: 'legacy', name: '레거시' }]);
  const o = toAuthProviderOptions(list);
  expect(o.socialProviders).toEqual({});
  expect(o.generic.map((g) => g.providerId)).toEqual(['keycloak', 'legacy']);
  expect(o.generic[0].scopes).toEqual(['openid', 'profile', 'email']);
  expect(o.generic[1].scopes).toEqual(['email']);
});

test('잘못된 JSON → 명확한 오류, 원문(비밀)은 담기지 않는다', () => {
  expect(() => loadProviders(env('[{"id":"x","clientSecret":"TOPSECRET"'))).toThrow(/AXLAB_OIDC_PROVIDERS 가 올바른 JSON 이 아닙니다/);
  try {
    loadProviders(env('[{"id":"x","clientSecret":"TOPSECRET"'));
  } catch (e) {
    expect(String(e)).not.toContain('TOPSECRET');
  }
  expect(() => loadProviders(env('{"id":"x"}'))).toThrow(/JSON 배열/);
});

test('clientSecret 누락 항목 거부 — 항목 번호와 id 를 알려 주고 값은 담지 않는다', () => {
  const noSecret = { ...gh, clientSecret: undefined };
  expect(() => loadProviders(env([kc, noSecret]))).toThrow('AXLAB_OIDC_PROVIDERS[1] (id "legacy"): clientSecret 이 필요합니다');
  expect(() => loadProviders(env([{ ...kc, clientSecret: '  ' }]))).toThrow(/clientSecret/);
  try {
    loadProviders(env([{ ...kc, type: 'saml' }]));
  } catch (e) {
    expect(String(e)).not.toContain('S3CRET-VALUE');
  }
});

test('그 밖의 잘못된 항목: type·URL·중복·예약 id·엔드포인트 누락', () => {
  expect(() => loadProviders(env([{ ...kc, type: 'saml' }]))).toThrow(/type/);
  expect(() => loadProviders(env([{ ...kc, discoveryUrl: 'not a url' }]))).toThrow(/discoveryUrl/);
  expect(() => loadProviders(env([{ ...kc, discoveryUrl: 'ftp://x.example.com' }]))).toThrow(/http\(s\)/);
  expect(() => loadProviders(env([kc, kc]))).toThrow(/id 가 겹칩니다/);
  expect(() => loadProviders(env([{ ...kc, id: 'credential' }]))).toThrow(/id 로 쓸 수 없습니다/);
  expect(() => loadProviders(env([{ ...kc, id: 'Bad Id' }]))).toThrow(/id 는/);
  expect(() => loadProviders(env([{ ...kc, name: '' }]))).toThrow(/name/);
  const noUrl = { ...kc, discoveryUrl: undefined };
  expect(() => loadProviders(env([noUrl]))).toThrow(/discoveryUrl 또는 authorizationUrl\+tokenUrl/);
  const noInfo = { ...gh, userInfoUrl: undefined };
  expect(() => loadProviders(env([noInfo]))).toThrow(/userInfoUrl/);
});

test('google·kakao·naver 는 URL 없이 쓰면 내장 social provider 로 넘긴다', () => {
  const list = loadProviders(env([
    { id: 'kakao', name: '카카오', type: 'oauth2', clientId: 'k', clientSecret: 'ks' },
    { id: 'google', name: 'Google', type: 'oidc', clientId: 'g', clientSecret: 'gs', scopes: ['email', 'profile'] },
  ]));
  const o = toAuthProviderOptions(list);
  expect(o.generic).toEqual([]);
  expect(o.socialProviders).toEqual({
    kakao: { clientId: 'k', clientSecret: 'ks' },
    google: { clientId: 'g', clientSecret: 'gs', scope: ['email', 'profile'] },
  });
  // 같은 id 라도 URL 을 직접 주면 일반 공급자로 취급
  const custom = loadProviders(env([{ id: 'kakao', name: '카카오', type: 'oidc', discoveryUrl: 'https://k.example.com/.well-known/openid-configuration', clientId: 'k', clientSecret: 'ks' }]));
  expect(toAuthProviderOptions(custom).generic).toHaveLength(1);
});

test('외부 로그인 오류 안내 문구', () => {
  expect(externalLoginErrorMessage(undefined)).toBeNull();
  expect(externalLoginErrorMessage('account_not_linked')).toMatch(/같은 이메일/);
  expect(externalLoginErrorMessage('whatever')).toMatch(/실패/);
});
