'use client';

// 과정 설정 · 입장 설정
import { useCourse } from '@/lib/course/CourseStoreContext';

const digits4 = (v: string) => String(v || '').replace(/\D/g, '').slice(0, 4);

export default function EntrySection() {
  const en = useCourse((s) => s.entry);
  const setForm = useCourse((s) => s.setForm);
  const entryToggle = useCourse((s) => s.entryToggle);
  const entryToggleAccount = useCourse((s) => s.entryToggleAccount);
  const entryCopyPin = useCourse((s) => s.entryCopyPin);
  const entryRegenPin = useCourse((s) => s.entryRegenPin);
  const entrySave = useCourse((s) => s.entrySave);

  // 다른 과정과 겹치는지는 서버가 저장할 때 본다(409 → '이미 다른 과정에서 쓰는 PIN이에요')
  const pinErr = !/^\d{6}$/.test(en.pinDraft) ? '숫자 6자리를 입력해 주세요' : '';
  const pinFresh = en.pin === '' && en.pinDraft === '';
  const pinBad = pinErr ? ('true' as const) : undefined;
  const pinCls = 'field mono' + (pinErr && !pinFresh ? ' is-bad' : '');
  const pinMsg = pinErr || (en.pinDraft !== en.pin ? '쓸 수 있는 PIN이에요' : '다른 과정과 겹치지 않아야 해요');
  // 서버는 저장된 입장 비밀번호를 돌려주지 않는다 — 이미 저장돼 있으면(pwSet) 칸을 비워 둔 채 PIN 만 바꿀 수 있다
  const pwKeep = en.pwDraft === '' && !!en.pwSet;
  const cannotSave = !!pinErr || (!/^\d{4}$/.test(en.pwDraft) && !pwKeep) || (en.pinDraft === en.pin && (en.pwDraft === en.pw || pwKeep));

  return (
    <div className="sblk sblk-tall">
      <h3 className="ssec">입장 설정</h3>
      <section className="sc">
        <label className="srow" style={{ cursor: 'pointer' }}>
          <span className="k">계정 로그인</span>
          <span className="v"><input type="checkbox" role="switch" className="switch" checked={en.account} onChange={(e) => entryToggleAccount(e.target.checked)} aria-label="계정 로그인" /></span>
        </label>
        <label className="srow" style={{ cursor: 'pointer' }}>
          <span className="k">PIN 입장</span>
          <span className="v"><input type="checkbox" role="switch" className="switch" checked={en.enabled} onChange={(e) => entryToggle(e.target.checked)} aria-label="PIN 입장" /></span>
        </label>
        {en.enabled && (
          <>
            <div className="srow">
              <label htmlFor="cs-entry-pin" className="k">과정 PIN</label>
              <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input id="cs-entry-pin" className={pinCls} type="text" inputMode="numeric" maxLength={6} autoComplete="off" value={en.pinDraft} onChange={(e) => setForm('entry', { pinDraft: String(e.target.value || '').replace(/\D/g, '').slice(0, 6) })} aria-invalid={pinFresh ? undefined : pinBad} style={{ letterSpacing: '.2em', fontWeight: 600, maxWidth: 180 }} />
                  <button type="button" className="btn tip" data-tip="새 PIN" style={{ width: 40, padding: 0 }} onClick={entryRegenPin} aria-label="새 PIN 생성"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"></path><path d="M20 4v7h-7"></path></svg></button>
                  <button type="button" className="btn tip" data-tip="복사" style={{ width: 40, padding: 0 }} onClick={entryCopyPin} aria-label="PIN 복사"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h9"></path></svg></button>
                </div>
                {/* 아직 PIN 이 없는 새 과정: 빈 칸을 오류로 보이지 않고 안내만(저장은 그대로 막힘) */}
                {pinBad && (pinFresh ? <span className="muted" style={{ fontSize: 12 }}>입장 비밀번호를 넣고 새 PIN 단추를 누르거나, 숫자 6자리를 직접 넣으세요</span> : <span className="serr">{pinMsg}</span>)}
              </div>
            </div>
            <div className="srow">
              <label htmlFor="cs-entry-pw" className="k">입장 비밀번호</label>
              <div className="v"><input id="cs-entry-pw" className="field mono" type="text" inputMode="numeric" maxLength={4} autoComplete="off" placeholder={en.pwSet ? '••••' : '숫자 4자리'} value={en.pwDraft} onChange={(e) => setForm('entry', { pwDraft: digits4(e.target.value) })} style={{ letterSpacing: '.2em', fontWeight: 600, maxWidth: 180 }} /></div>
            </div>
            <div className="sfoot">
              <button type="button" className="btn btn-primary" onClick={entrySave} disabled={cannotSave}>저장</button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
