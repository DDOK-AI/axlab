'use client';

// 첫 설정(원본에 없음 — docs/design-notes.md "첫 설정"). 로그인 카드와 같은 틀·클래스(.s-login)를 쓴다.
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { PLATFORM_NAME } from '@/lib/brand';
import { consentComplete, type ConsentValue, type PublicLegal } from '@/lib/legal';
import ConsentChecks from './ConsentChecks';
import LegalFooter, { NoticeBox } from './LegalFooter';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// legal: axlab.yaml 의 약관·나이·운영자 정보(서버가 정함) — 있으면 동의 칸(서버도 강제)과 바닥글
// 설정 코드 칸은 늘 있다. 주소 조각(#code=XXXX-XXXX — 서버 시작 배너가 알려 주는 링크)이 있으면 채우고 조각은 지운다.
export default function SetupScreen({ minPw, legal = {} }: { minPw: number; legal?: PublicLegal }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [code, setCode] = useState('');
  const [consent, setConsent] = useState<ConsentValue>({});
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => {
    const m = /^#code=([A-Za-z0-9_-]{1,64})$/.exec(window.location.hash);
    if (!m) return;
    // 상태 설정과 조각 제거를 같이 미룬다 — 개발 모드(StrictMode)에서 효과가 두 번 돌아도 정리 때 타이머만 취소되고 조각은 남아 있다
    const t = window.setTimeout(() => {
      setCode(m[1]);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  const toastMsg = (m: string, ms = 2400) => {
    clearTimeout(toastTimer.current);
    setToast(m);
    toastTimer.current = setTimeout(() => setToast(''), ms);
  };

  const emailOk = EMAIL_RE.test(email.trim());
  const emailBad = email.trim().length > 3 && !emailOk;
  const pwMismatch = pw2.length > 0 && pw !== pw2;
  const ok = name.trim().length > 0 && emailOk && pw.length >= minPw && pw === pw2 && code.trim().length > 0 && consentComplete(legal, consent);

  const onSubmit = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    const r = await api('POST', '/api/setup', { name: name.trim(), email: email.trim(), password: pw, code: code.trim(), consent });
    if (r.ok) {
      // 로그인 쿠키를 받았다 — 과정 목록으로(서버가 새로 그리게 전체 이동)
      window.location.assign('/courses');
      return;
    }
    setBusy(false);
    if (r.status === 409 && (r.data as { error?: string } | null)?.error === 'Setup is already done') {
      router.replace('/login');
      return;
    }
    toastMsg(
      r.status === 403 ? '설정 코드를 확인해 주세요'
        : r.status === 429 ? '시도가 너무 많아요. 잠시 후 다시 시도해 주세요'
        : r.status === 409 ? '이미 가입된 이메일이에요'
        : r.status === 400 && (r.data as { error?: string } | null)?.error === 'Consent required' ? '필수 항목에 동의해 주세요'
        : r.status === 400 ? '입력한 내용을 확인해 주세요'
        : '설정하지 못했어요. 잠시 후 다시 시도해 주세요',
    );
  };

  return (
    <div className="s-login">
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, padding: '40px 16px', background: '#F6F7F9' }}>
        <main style={{ width: '100%', maxWidth: 408, background: '#FFFFFF', border: '1px solid #E6E8EC', borderRadius: 16, padding: '36px 32px 32px', display: 'flex', flexDirection: 'column', gap: 24 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div className="logo" aria-hidden="true" style={{ width: 44, height: 44, borderRadius: 12 }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7l8-4 8 4-8 4z"></path><path d="M4 12l8 4 8-4"></path><path d="M4 17l8 4 8-4"></path></svg>
              </div>
              <h1 style={{ margin: 0, fontSize: 30, fontWeight: 700, letterSpacing: '-.02em' }}>{PLATFORM_NAME}</h1>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>처음 한 번, 이 서버를 관리할 강사 계정을 만드세요. 설정 코드는 서버를 시작한 터미널에 나와 있어요.</p>
          </div>

          <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="st-name" className="field-label">이름</label>
                <input id="st-name" className="field" type="text" autoComplete="name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="st-email" className="field-label">이메일</label>
                <input id="st-email" className={emailBad ? 'field is-error' : 'field'} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={emailBad} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="st-pw" className="field-label">비밀번호 <span className="muted" style={{ fontWeight: 400 }}>· {minPw}자 이상</span></label>
                <input id="st-pw" className="field" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="st-pw2" className="field-label">비밀번호 확인</label>
                <input id="st-pw2" className={pwMismatch ? 'field is-error' : 'field'} type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} aria-invalid={pwMismatch} />
                {pwMismatch && <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>비밀번호가 서로 달라요.</span>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="st-code" className="field-label">설정 코드</label>
                <input id="st-code" className="field mono" type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} />
              </div>
            </div>
            <ConsentChecks legal={legal} value={consent} onChange={setConsent} idPrefix="st-consent" />
            <button type="submit" className="btn" disabled={!ok || busy}>강사 계정 만들기</button>
          </form>
        </main>

        <NoticeBox notice={legal.notice} />
        <LegalFooter legal={legal} />

        {!!toast && (
          <div className="toast" role="status">{toast}</div>
        )}
      </div>
    </div>
  );
}
