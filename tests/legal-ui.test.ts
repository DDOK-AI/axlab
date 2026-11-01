import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

// 로그인·첫 설정 화면의 동의 칸·운영자 정보·공지, 오픈소스 라이선스 링크(원본에 없음 — docs/design-notes.md "가입 동의·운영자 정보").
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {} }) }));

const { consentItems, consentComplete } = await import('@/lib/legal');
const LoginScreen = (await import('@/components/login/LoginScreen')).default;
const SetupScreen = (await import('@/components/login/SetupScreen')).default;
const LegalFooter = (await import('@/components/login/LegalFooter')).default;
const { externalLoginErrorMessage } = await import('@/server/oidc-config');

const legal = {
  termsUrl: 'https://op.example/terms',
  privacyUrl: 'https://op.example/privacy',
  minAge: 14,
  retentionNote: '수업이 끝나면 30일 뒤 지웁니다',
  notice: '이 서버는 실습용입니다',
  operator: { name: 'OO교육센터', contactEmail: 'help@op.example', contactPhone: '02-000-0000', privacyOfficer: { name: '홍길동', email: 'privacy@op.example' } },
};

describe('consentItems', () => {
  test('설정된 것만 칸으로', () => {
    expect(consentItems({})).toEqual([]);
    expect(consentItems(legal).map((i) => [i.key, i.label, i.href])).toEqual([
      ['terms', '이용약관에 동의합니다 (필수)', 'https://op.example/terms'],
      ['privacy', '개인정보 수집·이용에 동의합니다 (필수)', 'https://op.example/privacy'],
      ['age', '만 14세 이상입니다 (필수)', undefined],
    ]);
    expect(consentItems({ minAge: 19 }).map((i) => i.label)).toEqual(['만 19세 이상입니다 (필수)']);
  });
  test('모두 체크해야 완료', () => {
    expect(consentComplete(legal, { terms: true, privacy: true })).toBe(false);
    expect(consentComplete(legal, { terms: true, privacy: true, age: true })).toBe(true);
    expect(consentComplete({}, {})).toBe(true);
  });
});

describe('첫 설정 화면', () => {
  test('설정이 있으면 동의 칸(링크는 새 창)·운영자 정보', () => {
    const html = renderToStaticMarkup(createElement(SetupScreen, { minPw: 8, legal }));
    expect(html).toContain('이용약관');
    expect(html).toMatch(/href="https:\/\/op\.example\/terms"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    expect(html).toContain('만 14세 이상입니다');
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(3);
    expect(html).toContain('OO교육센터');
  });
  test('설정이 없으면 동의 칸이 없다', () => {
    const html = renderToStaticMarkup(createElement(SetupScreen, { minPw: 8 }));
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain('href="/licenses"');
  });
});

describe('로그인 화면', () => {
  test('계정 로그인에는 안내 문장이 없다(빈 자리도 없음)', () => {
    const html = renderToStaticMarkup(createElement(LoginScreen, { authError: '오류' }));
    expect(html).not.toContain('실명 또는 이메일과 비밀번호로 로그인하세요');
    expect(html).toContain('placeholder="실명 또는 이메일"');
  });
  test('바닥글: 운영자·개인정보 보호책임자·보관 안내·약관 링크·오픈소스 라이선스, 공지', () => {
    const html = renderToStaticMarkup(createElement(LoginScreen, { legal }));
    for (const s of ['OO교육센터', 'help@op.example', '02-000-0000', '개인정보 보호책임자', '홍길동', 'privacy@op.example', '수업이 끝나면 30일 뒤 지웁니다', '이 서버는 실습용입니다', 'href="/licenses"', '오픈소스 라이선스', 'href="https://op.example/privacy"']) {
      expect(html).toContain(s);
    }
  });
  test('외부 로그인이 있으면 처음 로그인용 동의 칸', () => {
    const html = renderToStaticMarkup(createElement(LoginScreen, { legal, providers: [{ id: 'kc', name: '사내 계정' }], authError: externalLoginErrorMessage('consent_required') }));
    expect(html).toContain('사내 계정로 로그인');
    expect(html).toContain('처음 외부 로그인');
    expect(html).toContain('만 14세 이상입니다');
  });
  test('consent_required 오류 문구', () => {
    expect(externalLoginErrorMessage('consent_required')).toMatch(/동의/);
  });
});

test('LegalFooter: 설정이 없어도 오픈소스 라이선스 링크는 있다', () => {
  const html = renderToStaticMarkup(createElement(LegalFooter, { legal: {} }));
  expect(html).toContain('href="/licenses"');
  expect(html).not.toContain('개인정보 보호책임자');
});

test('앱 메뉴(과정 화면·과정 목록)에 오픈소스 라이선스', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['src/components/course/shell/Sidebar.tsx', 'src/components/courses/CoursesScreen.tsx']) {
    const src = readFileSync(f, 'utf8');
    expect(src).toMatch(/href=\{LICENSES_PATH\}[\s\S]{0,600}오픈소스 라이선스/);
  }
});
