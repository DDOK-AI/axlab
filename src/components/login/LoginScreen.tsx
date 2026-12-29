'use client';

// 원본: design/source/Login.dc.html
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { makeNick } from '@/lib/login/data';
import { MIN_PW } from '@/lib/course/data';
import { authClient } from '@/lib/auth-client';
import { api } from '@/lib/api';
import PassModal from './PassModal';
import { PLATFORM_NAME } from '@/lib/brand';
import { consentComplete, consentItems, type ConsentValue, type PublicLegal } from '@/lib/legal';
import ConsentChecks from './ConsentChecks';
import LegalFooter, { NoticeBox } from './LegalFooter';

type Mode = 'pin' | 'account';
type Focus = 'pin' | 'pass' | null;

export interface CodeBox { ch: string; cls: string }

export function boxes(value: string, len: number, focused: boolean, mask: boolean): CodeBox[] {
  const out: CodeBox[] = [];
  for (let i = 0; i < len; i++) {
    const ch = value[i] || '';
    let cls = 'cbox';
    if (ch) cls += ' is-filled';
    if (focused && i === Math.min(value.length, len - 1)) cls += ' is-cur';
    out.push({ ch: ch ? (mask ? '•' : ch) : '', cls });
  }
  return out;
}

const digits = (v: string, n: number) => String(v || '').replace(/\D/g, '').slice(0, n);

const focusById = (id: string) => {
  setTimeout(() => {
    const el = document.getElementById(id);
    if (el) el.focus();
  }, 30);
};

// signupOpen: 강사 가입을 받을 때만 '강사 가입' 링크를 보인다(서버가 정함 — src/server/auth.ts isSignupOpen).
// providers: 운영자가 설정한 외부 로그인 공급자(id·표시 이름만, 서버가 정함). 없으면 버튼이 없다.
// authError: 외부 로그인이 실패해 돌아왔을 때의 안내 문구(서버가 코드를 문구로 바꿔 준다).
// next: 로그인 뒤 돌아갈 같은 출처 경로(서버가 safeNextPath 로 검증해 넘긴다 — 예: 자리 페어링 /pair?code=…). 없으면 원래 행선지.
// legal: axlab.yaml 의 약관·나이·운영자 정보·공지(서버가 정함 — src/server/config.ts publicLegal). 가입·외부 첫 로그인 동의 칸과 바닥글.
// startSignup: /signup 으로 들어오면 계정 탭의 강사 가입 폼으로 바로 연다(가입이 열려 있을 때만).
/** 입력 칸 Enter 가 로그인인가 — 한글 조합 중(isComposing)의 Enter 는 글자 확정이라 제외 */
export function enterSubmits(e: { key: string; nativeEvent: { isComposing?: boolean } }, canLogin: boolean): boolean {
  return e.key === 'Enter' && !e.nativeEvent.isComposing && canLogin;
}

export default function LoginScreen({ signupOpen = false, providers = [], authError = null, next = null, legal = {}, startSignup = false }: { signupOpen?: boolean; providers?: { id: string; name: string }[]; authError?: string | null; next?: string | null; legal?: PublicLegal; startSignup?: boolean }) {
  const openSignup = startSignup && signupOpen;
  const [mode, setMode] = useState<Mode>(authError || openSignup ? 'account' : 'pin');
  const [pin, setPin] = useState('');
  const [pass4, setPass4] = useState('');
  const [focus, setFocus] = useState<Focus>(null);
  const [passOpen, setPassOpen] = useState(false);
  // 닉네임은 모달을 열어야 보이므로 서버/클라이언트 첫 값이 달라도 하이드레이션에 영향이 없다.
  const [nickState, setNickState] = useState(() => {
    const nick = makeNick([]);
    return { nick, seen: [nick] };
  });
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pwShown, setPwShown] = useState(false);
  const [keep, setKeep] = useState(true);
  // 강사 가입(원본에 없음 — docs/design-notes.md)
  const [signup, setSignup] = useState(openSignup);
  const [suName, setSuName] = useState('');
  const [suEmail, setSuEmail] = useState('');
  const [suPw, setSuPw] = useState('');
  const [suConsent, setSuConsent] = useState<ConsentValue>({});
  // 외부 로그인으로 처음 들어올 때(새 계정)의 동의 — 체크했으면 시작 전에 서버에 알린다(이미 계정이 있으면 필요 없음)
  const [extConsent, setExtConsent] = useState<ConsentValue>({});
  const [busy, setBusy] = useState(false);
  // 외부 로그인 실패로 돌아왔으면 그 안내로 시작한다(6초 뒤 닫힘 — 아래 effect). authError 가 바뀌면(다시 실패) 새 안내.
  const [toast, setToast] = useState(authError ?? '');
  const [shownAuthError, setShownAuthError] = useState(authError);
  if (authError !== shownAuthError) {
    setShownAuthError(authError);
    if (authError) setToast(authError);
  }

  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinGoRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const toastMsg = (m: string, ms = 2400) => {
    clearTimeout(toastTimer.current);
    setToast(m);
    toastTimer.current = setTimeout(() => setToast(''), ms);
  };
  useEffect(() => {
    if (!authError) return;
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 6000);
  }, [authError]);

  const openPass = (force?: boolean) => {
    if (!force && pin.length !== 6) return;
    setPassOpen(true);
    setPass4('');
    focusById('lg-pass4');
  };

  const closePass = () => {
    setPassOpen(false);
    setPass4('');
    focusById('lg-pin');
  };

  // 아이디는 실명 또는 이메일. @가 들어가면 이메일 형식만 확인한다.
  const idv = email.trim();
  const looksEmail = idv.indexOf('@') >= 0;
  const emailOk = looksEmail ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(idv) : idv.length >= 2;
  const emailBad = looksEmail && idv.length > 3 && !emailOk;
  const ok = mode === 'pin' ? (pin.length === 6 && pass4.length === 4) : (emailOk && pw.length > 0);

  const tab = (m: Mode) => ({
    on: mode === m,
    cls: mode === m ? 'seg-btn is-active' : 'seg-btn',
    set: () => setMode(m),
  });
  const tabPin = tab('pin');
  const tabAcc = tab('account');
  // 안내 문장은 강사 가입 폼에만(로그인은 간결하게 — 사용자 요청, docs/design-notes.md). 없으면 자리도 두지 않는다.
  const hasIntro = mode !== 'pin' && signup;
  const intro = '이름, 이메일, 비밀번호로 강사 계정을 만드세요.';
  const isPin = mode === 'pin';
  const isAcc = mode === 'account';
  const canLogin = ok;
  const cannotLogin = !ok;

  const pinBoxes = boxes(pin, 6, focus === 'pin', false);
  const passBoxes = boxes(pass4, 4, focus === 'pass', false);

  const onPin = (e: ChangeEvent<HTMLInputElement>) => {
    const v = digits(e.target.value, 6);
    const justFilled = v.length === 6 && pin.length !== 6;
    setPin(v);
    if (justFilled) openPass(true);
  };
  const onPass4 = (e: ChangeEvent<HTMLInputElement>) => setPass4(digits(e.target.value, 4));
  const focusPin = () => setFocus('pin');
  const focusPass = () => setFocus('pass');
  const blurCode = () => setFocus(null);
  const pinIncomplete = pin.length !== 6;
  const onKeep = (e: ChangeEvent<HTMLInputElement>) => setKeep(e.target.checked);

  const emailCls = emailBad ? 'field is-error' : 'field';
  const pwType = pwShown ? 'text' : 'password';
  const pwToggleLabel = pwShown ? '비밀번호 숨기기' : '비밀번호 보기';
  const togglePw = () => setPwShown((v) => !v);
  const forgotPw = () => toastMsg('비밀번호는 담당 강사에게 초기화를 요청해 주세요');

  const regen = () => {
    const n = makeNick(nickState.seen);
    setNickState((p) => ({ nick: n, seen: p.seen.concat([n]) }));
    setTimeout(() => {
      const el = document.getElementById('lg-pass4') as HTMLInputElement | null;
      if (el && el.value.length < 4) el.focus();
    }, 30);
  };
  const changePin = () => {
    setPin('');
    closePass();
  };
  const modalKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') closePass();
    if (e.key === 'Enter' && pass4.length === 4) {
      const a = pinGoRef.current;
      if (a) a.click();
    }
  };

  // 원본 href: PIN 입장 → Main.dc.html, 계정 로그인 → Courses.dc.html
  // 세션·권한은 서버(Better Auth)가 정한다 — 원본의 "로그인 역할" 선택은 사용자 요청으로 뺐다.
  // PIN 입장: 남은 세션 로그아웃 → 익명 로그인 → POST /api/courses/join(PIN·비밀번호 확인, 닉네임 저장, learner 소속) → 그 과정 학습 화면.
  const router = useRouter();
  const pinHref = '/courses';
  const onPinGo = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    // 공용 PC: 남아 있는 세션(이전 사람)을 먼저 끝낸다
    await authClient.signOut().catch(() => {});
    const r = await authClient.signIn.anonymous();
    const j = r.error ? null : await api<{ courseId: string }>('POST', '/api/courses/join', { pin, password: pass4, nick: nickState.nick });
    setBusy(false);
    if (j && j.ok && j.data) {
      router.push(next ?? '/courses/' + encodeURIComponent(j.data.courseId) + '/learn');
      return;
    }
    // 실패하면 모달을 연 채로 둔다
    const st = j ? j.status : 0;
    // 없는 PIN·틀린 비밀번호는 서버가 같은 403 으로 돌려준다(어떤 PIN 이 있는지 알려 주지 않으려고)
    toastMsg(st === 403 ? 'PIN 또는 입장 비밀번호를 확인해 주세요' : st === 429 ? '시도가 너무 많아요. 잠시 후 다시 시도해 주세요' : '입장하지 못했어요. 잠시 후 다시 시도해 주세요');
  };
  const onAccGo = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const r = looksEmail
      ? await authClient.signIn.email({ email: idv, password: pw, rememberMe: keep })
      : await authClient.signIn.username({ username: idv, password: pw, rememberMe: keep });
    setBusy(false);
    if (!r.error) router.push(next ?? '/courses');
    else toastMsg(r.error.status === 401 ? '아이디 또는 비밀번호를 확인해 주세요' : '로그인하지 못했어요. 잠시 후 다시 시도해 주세요');
  };

  // 아이디·비밀번호 칸에서 Enter = 로그인(폼이 아니라 링크 단추라 기본 제출이 없다 — 2026-11-02 QA)
  const onAccEnter = (e: { key: string; nativeEvent: { isComposing?: boolean }; preventDefault(): void }) => {
    if (enterSubmits(e, canLogin)) void onAccGo(e);
  };

  // 외부 로그인: 공급자 화면으로 이동 → 돌아오면 /courses. 실패하면 /login?error=코드.
  const onExternal = async (id: string) => {
    if (busy) return;
    setBusy(true);
    await authClient.signOut().catch(() => {});
    // 동의 칸이 있고 모두 체크했으면 동의 쿠키를 받는다(서버가 새 계정을 만들 때만 확인 — src/server/consent.ts)
    if (consentItems(legal).length && consentComplete(legal, extConsent)) {
      const c = await api('POST', '/api/consent', extConsent);
      if (!c.ok) {
        setBusy(false);
        toastMsg('동의를 저장하지 못했어요. 잠시 후 다시 시도해 주세요');
        return;
      }
    }
    const r = await authClient.signIn.social({ provider: id, callbackURL: next ?? '/courses', errorCallbackURL: next ? '/login?next=' + encodeURIComponent(next) : '/login' });
    if (r.error) {
      setBusy(false);
      toastMsg('외부 로그인을 시작하지 못했어요. 잠시 후 다시 시도해 주세요');
    }
  };

  const suEmailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suEmail.trim());
  const suEmailBad = suEmail.trim().length > 3 && !suEmailOk;
  const suOk = suName.trim().length > 0 && suEmailOk && suPw.length >= MIN_PW && consentComplete(legal, suConsent);
  const onSignUp = async () => {
    if (!suOk || busy) return;
    setBusy(true);
    // consent 는 Better Auth 가입 본문에 없는 칸 — 서버 가입 훅(src/server/auth.ts)이 읽고 기록한다
    const body = { name: suName.trim(), email: suEmail.trim(), password: suPw, consent: suConsent } as { name: string; email: string; password: string };
    const r = await authClient.signUp.email(body);
    setBusy(false);
    if (!r.error) router.push(next ?? '/courses');
    else toastMsg(r.error.status === 422 ? '이미 가입된 이메일이에요' : r.error.status === 403 ? '지금은 강사 가입을 받지 않아요' : r.error.code === 'CONSENT_REQUIRED' ? '필수 항목에 동의해 주세요' : '가입하지 못했어요. 잠시 후 다시 시도해 주세요');
  };
  const toggleSignup = () => setSignup((v) => !v);

  return (
    <div className="s-login">
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, padding: '40px 16px', background: '#F6F7F9' }}>
        <main style={{ width: '100%', maxWidth: 408, background: '#FFFFFF', border: '1px solid #E6E8EC', borderRadius: 16, padding: '36px 32px 32px', display: 'flex', flexDirection: 'column', gap: 24 }}>
          {/* 원본은 작은 플랫폼명 + "로그인" 제목 — 사용자 요청으로 플랫폼명을 키워 제목으로 쓴다 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div className="logo" aria-hidden="true" style={{ width: 44, height: 44, borderRadius: 12 }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7l8-4 8 4-8 4z"></path><path d="M4 12l8 4 8-4"></path><path d="M4 17l8 4 8-4"></path></svg>
              </div>
              <h1 style={{ margin: 0, fontSize: 30, fontWeight: 700, letterSpacing: '-.02em' }}>{PLATFORM_NAME}</h1>
            </div>
            {hasIntro && <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{intro}</p>}
          </div>

          <div className="seg" role="group" aria-label="로그인 방식">
            <button type="button" className={tabPin.cls} onClick={tabPin.set} aria-pressed={tabPin.on}>PIN 입장</button>
            <button type="button" className={tabAcc.cls} onClick={tabAcc.set} aria-pressed={tabAcc.on}>계정 로그인</button>
          </div>

          {/* PIN 로그인 */}
          {isPin && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label htmlFor="lg-pin" className="field-label">과정 PIN <span className="muted" style={{ fontWeight: 400 }}>· 숫자 6자리</span></label>
                <div className="code six">
                  {pinBoxes.map((b, i) => <div key={i} className={b.cls} aria-hidden="true">{b.ch}</div>)}
                  <input id="lg-pin" className="code-input" type="text" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={onPin} onFocus={focusPin} onBlur={blurCode} />
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <label className="check"><input type="checkbox" checked={keep} onChange={onKeep} />로그인 상태 유지</label>
              </div>
            </div>
          )}

          {/* 계정 로그인 */}
          {isAcc && !signup && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="lg-email" className="field-label">아이디</label>
                <input id="lg-email" className={emailCls} type="text" autoComplete="username" placeholder="실명 또는 이메일" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={onAccEnter} aria-invalid={emailBad} />
                {emailBad && (
                  <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>이메일로 입력했다면 형식을 확인해 주세요.</span>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="lg-pw" className="field-label">비밀번호</label>
                <div style={{ position: 'relative' }}>
                  <input id="lg-pw" className="field" type={pwType} autoComplete="current-password" placeholder="비밀번호" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={onAccEnter} style={{ paddingRight: 48 }} />
                  <button type="button" className="eye" onClick={togglePw} aria-label={pwToggleLabel} aria-pressed={pwShown}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <label className="check"><input type="checkbox" checked={keep} onChange={onKeep} />로그인 상태 유지</label>
                <button type="button" className="link-btn" onClick={forgotPw}>비밀번호 찾기</button>
              </div>
            </div>
          )}

          {isPin && (
            <button type="button" className="btn" onClick={() => openPass()} disabled={pinIncomplete}>다음</button>
          )}
          {/* 강사 가입 (원본에 없음) */}
          {isAcc && signup && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="su-name" className="field-label">이름</label>
                <input id="su-name" className="field" type="text" autoComplete="name" value={suName} onChange={(e) => setSuName(e.target.value)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="su-email" className="field-label">이메일</label>
                <input id="su-email" className={suEmailBad ? 'field is-error' : 'field'} type="email" autoComplete="email" value={suEmail} onChange={(e) => setSuEmail(e.target.value)} aria-invalid={suEmailBad} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="su-pw" className="field-label">비밀번호 <span className="muted" style={{ fontWeight: 400 }}>· {MIN_PW}자 이상</span></label>
                <input id="su-pw" className="field" type="password" autoComplete="new-password" value={suPw} onChange={(e) => setSuPw(e.target.value)} />
              </div>
              <ConsentChecks legal={legal} value={suConsent} onChange={setSuConsent} idPrefix="su-consent" />
            </div>
          )}

          {isAcc && signup && (
            <>
              <button type="button" className="btn" onClick={onSignUp} disabled={!suOk || busy}>가입하기</button>
              <button type="button" className="link-btn" onClick={toggleSignup}>로그인으로 돌아가기</button>
            </>
          )}
          {isAcc && !signup && (
            <>
              {canLogin && (
                <Link className="btn" href="/courses" prefetch={false} onClick={onAccGo}>로그인</Link>
              )}
              {cannotLogin && (
                <button type="button" className="btn" disabled={true}>로그인</button>
              )}
              {providers.map((p) => (
                <button key={p.id} type="button" className="btn btn-secondary" onClick={() => onExternal(p.id)} disabled={busy}>{p.name}로 로그인</button>
              ))}
              {providers.length > 0 && consentItems(legal).length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>처음 외부 로그인으로 들어오면 계정이 만들어져요. 아래 항목에 동의해 주세요.</p>
                  <ConsentChecks legal={legal} value={extConsent} onChange={setExtConsent} idPrefix="ext-consent" />
                </div>
              )}
              {signupOpen && <button type="button" className="link-btn" onClick={toggleSignup}>강사 가입</button>}
            </>
          )}
        </main>

        <NoticeBox notice={legal.notice} />
        <LegalFooter legal={legal} />

        {/* 비밀번호 + 닉네임 모달 */}
        {passOpen && (
          <PassModal
            pinMasked={pin}
            pass4={pass4}
            passBoxes={passBoxes}
            nickname={nickState.nick}
            nickInitial={nickState.nick.split(' ').pop()!.charAt(0)}
            canLogin={canLogin}
            cannotLogin={cannotLogin}
            pinGoHref={pinHref}
            pinGoRef={pinGoRef}
            onPinGo={onPinGo}
            onPass4={onPass4}
            focusPass={focusPass}
            blurCode={blurCode}
            changePin={changePin}
            closePass={closePass}
            regen={regen}
            modalKey={modalKey}
          />
        )}

        {!!toast && (
          <div className="toast" role="status">{toast}</div>
        )}
      </div>
    </div>
  );
}
