'use client';

// 원본: design/source/Login.dc.html — "비밀번호 + 닉네임 모달"
import type { ChangeEvent, KeyboardEvent, RefObject } from 'react';
import Link from 'next/link';
import type { CodeBox } from './LoginScreen';

interface Props {
  pinMasked: string;
  pass4: string;
  passBoxes: CodeBox[];
  nickname: string;
  nickInitial: string;
  canLogin: boolean;
  cannotLogin: boolean;
  pinGoHref: string;
  pinGoRef: RefObject<HTMLAnchorElement | null>;
  onPinGo: (e: { preventDefault(): void }) => void;
  onPass4: (e: ChangeEvent<HTMLInputElement>) => void;
  focusPass: () => void;
  blurCode: () => void;
  changePin: () => void;
  closePass: () => void;
  regen: () => void;
  modalKey: (e: KeyboardEvent<HTMLDivElement>) => void;
}

// 링크 ref 는 따로 받는다 — props 묶음(p)에 ref 가 섞이면 렌더 중 p.* 읽기가 ref 읽기로 보인다(react-hooks/refs)
export default function PassModal({ pinGoRef, ...p }: Props) {
  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pw-title" onKeyDown={p.modalKey}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <h2 id="pw-title" style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>비밀번호 입력</h2>
            <span className="muted" style={{ fontSize: 13 }}>PIN <span style={{ fontFamily: "'IBM Plex Mono', 'D2Coding', Consolas, Menlo, ui-monospace, monospace", fontWeight: 600, color: '#16181D', letterSpacing: '.08em' }}>{p.pinMasked}</span> · <button type="button" className="link-btn" style={{ minHeight: 0, fontSize: 13, textDecoration: 'underline' }} onClick={p.changePin}>PIN 다시 입력</button></span>
          </div>
          <button type="button" className="eye" style={{ position: 'static', transform: 'none' }} onClick={p.closePass} aria-label="닫기">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
          <label htmlFor="lg-pass4" className="field-label" style={{ alignSelf: 'stretch' }}>비밀번호 <span className="muted" style={{ fontWeight: 400 }}>· 숫자 4자리</span></label>
          <div className="code four" style={{ alignSelf: 'stretch' }}>
            {p.passBoxes.map((b, i) => <div key={i} className={b.cls} aria-hidden="true">{b.ch}</div>)}
            <input id="lg-pass4" className="code-input" type="text" inputMode="numeric" autoComplete="off" maxLength={4} value={p.pass4} onChange={p.onPass4} onFocus={p.focusPass} onBlur={p.blurCode} />
          </div>
        </div>

        <div className="nick">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="field-label">내 닉네임</span>
            <button type="button" className="regen" onClick={p.regen}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"></path><path d="M20 4v7h-7"></path></svg>
              다른 닉네임
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="nick-av" aria-hidden="true">{p.nickInitial}</div>
            <strong aria-live="polite" style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-.01em' }}>{p.nickname}</strong>
          </div>
        </div>

        {p.canLogin && (
          <Link className="btn" id="pin-go" href={p.pinGoHref} prefetch={false} ref={pinGoRef} onClick={p.onPinGo}>입장하기</Link>
        )}
        {p.cannotLogin && (
          <button type="button" className="btn" disabled={true}>로그인</button>
        )}
      </div>
    </div>
  );
}
