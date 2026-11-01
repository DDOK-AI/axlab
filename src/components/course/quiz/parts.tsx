'use client';

// 평가 화면들이 같이 쓰는 조각 (목록 버튼, 문제 이미지·코드 블록, 아이콘)
import type { QMedia } from '@/lib/course/types';

// 원본: <button class="btn btn-ghost" onClick="{{backToList}}"> 목록
export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn btn-ghost" onClick={onClick} style={{ padding: '0 10px', marginLeft: -10 }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>
      목록
    </button>
  );
}

// 응시·결과 화면의 문제 이미지 / 이미지 자리 / 코드 블록
export function QMediaView({ m }: { m: QMedia }) {
  return (
    <>
      {m.hasImgUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="q-img" src={m.imgUrl} alt={m.imgAlt} />
      )}
      {m.hasImgPh && (
        <div className="q-img-ph" role="img" aria-label={m.imgAlt}><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><circle cx="9" cy="10" r="2"></circle><path d="m21 16-5-5-9 9"></path></svg><span>{m.imgAlt}</span></div>
      )}
      {m.hasCode && <pre className="q-code mono">{m.code}</pre>}
    </>
  );
}

export function PlusIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>;
}

export function PencilIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"></path><path d="m14 6 4 4"></path></svg>;
}

export function TrashIcon({ size = 15 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"></path></svg>;
}

export function CloseIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>;
}

export const typeLabel = (t: 'mc' | 'sa') => (t === 'mc' ? '객관식' : '단답형');
