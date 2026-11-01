// 로그인·첫 설정 화면 아래(원본에 없음 — docs/design-notes.md "가입 동의·운영자 정보"): 운영자가 axlab.yaml 에 적은 공지·운영자 정보·
// 개인정보 보호책임자·보관 안내·약관 링크, 그리고 늘 '오픈소스 라이선스'. 카드 밖, 카드 폭에 맞춘 작은 글씨(.muted).
import Link from 'next/link';
import { LICENSES_PATH, type PublicLegal } from '@/lib/legal';

const sep = <span aria-hidden="true"> · </span>;

export function NoticeBox({ notice }: { notice?: string }) {
  if (!notice) return null;
  return (
    <aside aria-label="공지" style={{ width: '100%', maxWidth: 408, background: '#FFFFFF', border: '1px solid #E6E8EC', borderRadius: 12, padding: '12px 16px', fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-line', color: '#16181D' }}>
      {notice}
    </aside>
  );
}

export default function LegalFooter({ legal }: { legal: PublicLegal }) {
  const op = legal.operator;
  const links: { href: string; label: string; external?: boolean }[] = [];
  if (legal.termsUrl) links.push({ href: legal.termsUrl, label: '이용약관', external: true });
  if (legal.privacyUrl) links.push({ href: legal.privacyUrl, label: '개인정보 처리방침', external: true });
  return (
    <footer className="muted" style={{ width: '100%', maxWidth: 408, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, lineHeight: 1.6, textAlign: 'center' }}>
      {op && (
        <p style={{ margin: 0 }}>
          운영: {op.name}{sep}문의 <a href={`mailto:${op.contactEmail}`} style={{ color: 'inherit' }}>{op.contactEmail}</a>
          {op.contactPhone && <>{sep}{op.contactPhone}</>}
        </p>
      )}
      {op?.privacyOfficer && (
        <p style={{ margin: 0 }}>
          개인정보 보호책임자: {op.privacyOfficer.name} (<a href={`mailto:${op.privacyOfficer.email}`} style={{ color: 'inherit' }}>{op.privacyOfficer.email}</a>)
        </p>
      )}
      {legal.retentionNote && <p style={{ margin: 0 }}>{legal.retentionNote}</p>}
      <p style={{ margin: 0 }}>
        {links.map((l) => (
          <span key={l.href}>
            <a href={l.href} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', fontWeight: l.label === '개인정보 처리방침' ? 600 : 400 }}>{l.label}</a>
            {sep}
          </span>
        ))}
        <Link href={LICENSES_PATH} prefetch={false} style={{ color: 'inherit' }}>오픈소스 라이선스</Link>
      </p>
    </footer>
  );
}
