'use client';

// 가입 동의 칸(원본에 없음 — docs/design-notes.md "가입 동의·운영자 정보"). 로그인 카드의 .check 모양 그대로.
// 약관·개인정보 링크는 운영자가 정한 주소를 새 창으로 연다.
import { consentItems, type ConsentValue, type PublicLegal } from '@/lib/legal';

export default function ConsentChecks({ legal, value, onChange, idPrefix }: { legal: PublicLegal; value: ConsentValue; onChange: (v: ConsentValue) => void; idPrefix: string }) {
  const items = consentItems(legal);
  if (!items.length) return null;
  return (
    <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <legend className="field-label" style={{ padding: 0, marginBottom: 2 }}>동의</legend>
      {items.map((i) => (
        <div key={i.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <label className="check" htmlFor={`${idPrefix}-${i.key}`}>
            <input id={`${idPrefix}-${i.key}`} type="checkbox" checked={value[i.key] === true} onChange={(e) => onChange({ ...value, [i.key]: e.target.checked })} />
            {i.label}
          </label>
          {i.href && (
            <a className="link-btn" href={i.href} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', fontSize: 13 }}>보기</a>
          )}
        </div>
      ))}
    </fieldset>
  );
}
