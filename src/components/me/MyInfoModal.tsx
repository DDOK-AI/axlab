'use client';

// 내 정보: 표시 이름 바꾸기(강사·보조강사 본인 계정, PATCH /api/me) + 비밀번호 바꾸기(계정 사용자만 — PIN 익명 사용자는 비밀번호가 없다)
import { useState, type MouseEvent } from 'react';
import { api } from '@/lib/api';
import { authClient } from '@/lib/auth-client';
import { MIN_PW } from '@/lib/course/data';

interface Props {
  name: string;
  canEditName: boolean;
  /** PIN 익명 사용자 — 별명은 Better Auth update-user 로 바꾼다(PATCH /api/me 는 계정 전용) */
  anonymous?: boolean;
  /** 비밀번호가 있는 계정(PIN 익명 사용자는 false — 비밀번호 칸을 보이지 않는다) */
  hasPassword: boolean;
  close: () => void;
  renamed: (name: string) => void;
  toast: (msg: string) => void;
}

export default function MyInfoModal({ name, canEditName, anonymous = false, hasPassword, close, renamed, toast }: Props) {
  const [nameDraft, setNameDraft] = useState(name);
  const [nameBusy, setNameBusy] = useState(false);
  const [nameErr, setNameErr] = useState('');
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwErr, setPwErr] = useState('');
  const scrim = (e: MouseEvent<HTMLDivElement>) => { if (e.target === e.currentTarget) close(); };

  const saveName = async () => {
    const n = nameDraft.trim();
    if (nameBusy || n === name) return;
    if (!n || n.length > 40) { setNameErr('표시 이름은 1~40자로 입력해 주세요'); return; }
    setNameBusy(true);
    const r = anonymous
      ? await authClient.updateUser({ name: n }).then((x) => ({ ok: !x.error, status: x.error?.status ?? 200, data: { name: n } })).catch(() => ({ ok: false, status: 0, data: null }))
      : await api<{ name: string }>('PATCH', '/api/me', { name: n });
    setNameBusy(false);
    if (!r.ok || !r.data) { setNameErr(r.status === 400 ? '표시 이름은 1~40자로 입력해 주세요' : '표시 이름을 바꾸지 못했어요. 잠시 후 다시 시도해 주세요'); return; }
    setNameErr('');
    renamed(r.data.name);
    toast('표시 이름을 바꿨어요');
  };

  const pwInvalid = !cur || next.length < MIN_PW || next !== again;
  const savePassword = async () => {
    if (pwBusy || pwInvalid) return;
    setPwBusy(true);
    setPwErr('');
    // 다른 기기의 로그인은 끊고 지금 기기는 유지한다(Better Auth revokeOtherSessions)
    const r = await authClient.changePassword({ currentPassword: cur, newPassword: next, revokeOtherSessions: true }).catch(() => null);
    setPwBusy(false);
    if (!r || r.error) {
      const status = r?.error?.status;
      setPwErr(status === 400 ? '현재 비밀번호가 맞지 않거나 새 비밀번호가 규칙에 맞지 않아요' : '비밀번호를 바꾸지 못했어요. 잠시 후 다시 시도해 주세요');
      return;
    }
    setCur(''); setNext(''); setAgain('');
    toast('비밀번호를 바꿨어요. 다른 기기에서는 다시 로그인해야 해요');
  };

  return (
    <div className="scrim" onClick={scrim}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="me-title" style={{ maxWidth: 460 }} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
        <div className="modal-head">
          <h2 id="me-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>내 정보</h2>
          <button type="button" className="icon-x" onClick={close} aria-label="닫기">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </div>
        <div className="modal-body">
          <div className="fld">
            <label htmlFor="me-name" className="field-label">{anonymous ? '별명' : '표시 이름'}</label>
            {canEditName ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <input id="me-name" className="field" type="text" autoComplete="name" maxLength={40} value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} style={{ flex: 1 }} autoFocus />
                <button type="button" className="btn btn-primary" onClick={saveName} disabled={nameBusy || !nameDraft.trim() || nameDraft.trim() === name}>저장</button>
              </div>
            ) : (
              <>
                <input id="me-name" className="field" type="text" value={name} readOnly />
                <span className="muted" style={{ fontSize: 12 }}>이름은 담당 강사가 정해요.</span>
              </>
            )}
            {nameErr && <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>{nameErr}</span>}
          </div>
          {hasPassword ? (
            <div className="fld" style={{ gap: 10 }}>
              <span className="field-label">비밀번호 바꾸기</span>
              <input className="field" type="password" autoComplete="current-password" placeholder="현재 비밀번호" aria-label="현재 비밀번호" value={cur} onChange={(e) => setCur(e.target.value)} />
              <input className="field" type="password" autoComplete="new-password" placeholder={`새 비밀번호 (${MIN_PW}자 이상)`} aria-label="새 비밀번호" value={next} onChange={(e) => setNext(e.target.value)} />
              <input className={'field' + (again && next !== again ? ' is-bad' : '')} type="password" autoComplete="new-password" placeholder="새 비밀번호 확인" aria-label="새 비밀번호 확인" value={again} onChange={(e) => setAgain(e.target.value)} />
              {again && next !== again && <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>새 비밀번호가 서로 달라요</span>}
              {pwErr && <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>{pwErr}</span>}
              <div><button type="button" className="btn btn-primary" onClick={savePassword} disabled={pwBusy || pwInvalid}>비밀번호 바꾸기</button></div>
            </div>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.6 }}>입장 번호(PIN)로 들어온 사용자는 비밀번호가 없어요.</p>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={close}>닫기</button>
        </div>
      </div>
    </div>
  );
}
