// 화면 공용: 운영자·약관 설정(서버 src/server/config.ts publicLegal 이 내려 준다)과 가입 동의 칸.
// 서버 강제는 src/server/consent.ts — 여기는 무엇을 보여 주고 언제 버튼을 켤지만 정한다.

export interface PublicLegal {
  termsUrl?: string;
  privacyUrl?: string;
  minAge?: number;
  retentionNote?: string;
  notice?: string;
  operator?: { name: string; contactEmail: string; contactPhone?: string; privacyOfficer?: { name: string; email: string } };
}

export type ConsentKey = 'terms' | 'privacy' | 'age';
export type ConsentValue = Partial<Record<ConsentKey, boolean>>;
export interface ConsentItem {
  key: ConsentKey;
  label: string;
  href?: string;
}

export function consentItems(legal: PublicLegal): ConsentItem[] {
  const out: ConsentItem[] = [];
  if (legal.termsUrl) out.push({ key: 'terms', label: '이용약관에 동의합니다 (필수)', href: legal.termsUrl });
  if (legal.privacyUrl) out.push({ key: 'privacy', label: '개인정보 수집·이용에 동의합니다 (필수)', href: legal.privacyUrl });
  if (legal.minAge) out.push({ key: 'age', label: `만 ${legal.minAge}세 이상입니다 (필수)` });
  return out;
}

export function consentComplete(legal: PublicLegal, value: ConsentValue): boolean {
  return consentItems(legal).every((i) => value[i.key] === true);
}

export const LICENSES_PATH = '/licenses';
