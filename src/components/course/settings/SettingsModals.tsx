'use client';

// 과정 설정 모달 — 보조강사 추가, 수강생 개별·엑셀 등록 (원본 Main.dc.html 2316–2429), 비밀번호 초기화(신규)
// 초기 비밀번호는 강사가 직접 정한다: 자동 생성 선택지 없음 (docs/design-notes.md)
import { useCourse } from '@/lib/course/CourseStoreContext';
import { EMAIL_RE, MIN_PW, PERM_LABEL } from '@/lib/course/data';
import type { PermKey } from '@/lib/course/types';
import { CloseIcon } from './icons';
import ExcelModal from './ExcelModal';
import { cleanPw, useCloseCsModal, useModalKey } from './modalUtils';

function AssistModal() {
  const asF = useCourse((s) => s.asForm);
  const csAssist = useCourse((s) => s.csAssist);
  const csStudents = useCourse((s) => s.csStudents);
  const setForm = useCourse((s) => s.setForm);
  const addAssist = useCourse((s) => s.addAssist);
  const modalKey = useModalKey();
  const closeCsModal = useCloseCsModal();

  const asEmail = asF.email.trim();
  const asHint = asEmail && !EMAIL_RE.test(asEmail) ? '이메일 형식을 확인해 주세요.'
    : (asEmail && csAssist.some((x) => x.email === asEmail) ? '이미 보조강사로 등록된 이메일이에요.'
    : (asEmail && csStudents.some((x) => x.email === asEmail) ? '이 과정의 수강생으로 등록된 이메일이에요.' : ''));
  const pwHint = asF.pw && asF.pw.length < MIN_PW ? '비밀번호는 ' + MIN_PW + '자 이상으로 정해 주세요.' : '';
  const asOk = !!asF.name.trim() && EMAIL_RE.test(asEmail) && !asHint && asF.pw.length >= MIN_PW;

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="as-title" onKeyDown={modalKey} style={{ maxWidth: 460 }}>
        <div className="modal-head">
          <h2 id="as-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>보조강사 추가</h2>
          <button type="button" className="icon-btn" onClick={closeCsModal} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="fld">
            <label htmlFor="as-name" className="field-label">이름</label>
            <input id="as-name" className="field" type="text" autoComplete="off" value={asF.name} onChange={(e) => setForm('asForm', { name: e.target.value })} />
          </div>
          <div className="fld">
            <label htmlFor="as-email" className="field-label">이메일 <span style={{ fontWeight: 400 }}>· 계정 로그인 아이디로 쓰여요</span></label>
            <input id="as-email" className="field" type="email" autoComplete="off" placeholder="name@example.com" value={asF.email} onChange={(e) => setForm('asForm', { email: e.target.value })} />
          </div>
          {/* 원본은 초대 메일 — OSS 는 메일 서버가 없어 강사가 초기 비밀번호를 정한다 (docs/design-notes.md) */}
          <div className="fld">
            <label htmlFor="as-pwv" className="field-label">초기 비밀번호 <span style={{ fontWeight: 400 }}>· 이미 계정이 있으면 바뀌지 않아요</span></label>
            <input id="as-pwv" className="field mono" type="text" autoComplete="off" maxLength={20} placeholder={MIN_PW + '자 이상'} value={asF.pw} onChange={(e) => setForm('asForm', { pw: cleanPw(e.target.value) })} />
          </div>
          <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend className="field-label" style={{ padding: 0, marginBottom: 6 }}>권한</legend>
            {(Object.keys(PERM_LABEL) as PermKey[]).map((k) => (
              <label key={k} className="check"><input type="checkbox" checked={!!asF.perms[k]} onChange={(e) => setForm('asForm', { perms: Object.assign({}, asF.perms, { [k]: e.target.checked }) })} /><span>{PERM_LABEL[k]}</span></label>
            ))}
          </fieldset>
        </div>
        <div className="modal-foot">
          {!!(asHint || pwHint) && <span role="alert" style={{ fontSize: 13, color: '#A12D17', marginRight: 'auto', alignSelf: 'center' }}>{asHint || pwHint}</span>}
          <button type="button" className="btn" onClick={closeCsModal}>취소</button>
          <button type="button" className="btn btn-primary" onClick={addAssist} disabled={!asOk}>추가</button>
        </div>
      </div>
    </div>
  );
}

function StudentModal() {
  const stF = useCourse((s) => s.stForm);
  const csStudents = useCourse((s) => s.csStudents);
  const setForm = useCourse((s) => s.setForm);
  const addStudent = useCourse((s) => s.addStudent);
  const modalKey = useModalKey();
  const closeCsModal = useCloseCsModal();

  const stName = stF.name.trim();
  const stEmail = stF.email.trim();
  const stTaken = (v: string) => !!v && csStudents.some((x) => x.name === v || x.email === v.toLowerCase());
  let stHint = '';
  if (stEmail && !EMAIL_RE.test(stEmail)) stHint = '이메일 형식을 확인해 주세요.';
  else if (stTaken(stEmail)) stHint = '이미 등록된 이메일이에요.';
  else if (!stEmail && stName.includes('@')) stHint = '이메일은 이메일 칸에 적어 주세요.';
  else if (!stEmail && stTaken(stName)) stHint = '같은 이름의 수강생이 있어요. 아이디가 겹치지 않도록 이메일을 함께 입력해 주세요.';
  else if (stF.pw && stF.pw.length < MIN_PW) stHint = '비밀번호는 ' + MIN_PW + '자 이상으로 정해 주세요.';
  const stOk = !!(stName || stEmail) && !stHint && stF.pw.length >= MIN_PW;

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="st-title" onKeyDown={modalKey} style={{ maxWidth: 460 }}>
        <div className="modal-head">
          <h2 id="st-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>수강생 개별 등록</h2>
          <button type="button" className="icon-btn" onClick={closeCsModal} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="fld">
            <label htmlFor="st-name" className="field-label">이름</label>
            <input id="st-name" className="field" type="text" autoComplete="off" value={stF.name} onChange={(e) => setForm('stForm', { name: e.target.value })} />
          </div>
          <div className="fld">
            <label htmlFor="st-email" className="field-label">이메일</label>
            <input id="st-email" className="field" type="email" autoComplete="off" placeholder="name@example.com" value={stF.email} onChange={(e) => setForm('stForm', { email: e.target.value })} />
          </div>
          <div className="fld">
            <label htmlFor="st-pwv" className="field-label">초기 비밀번호</label>
            <input id="st-pwv" className="field mono" type="text" autoComplete="off" maxLength={20} placeholder={MIN_PW + '자 이상'} value={stF.pw} onChange={(e) => setForm('stForm', { pw: cleanPw(e.target.value) })} />
          </div>
          {!!stHint && <p role="alert" style={{ margin: 0, fontSize: 13, color: '#A12D17' }}>{stHint}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeCsModal}>취소</button>
          <button type="button" className="btn btn-primary" onClick={addStudent} disabled={!stOk}>등록</button>
        </div>
      </div>
    </div>
  );
}

// 원본에 없는 모달 — 수강생 개별 등록 모달 모양을 따른다
function ResetPwModal() {
  const pwReset = useCourse((s) => s.pwReset);
  const setResetPw = useCourse((s) => s.setResetPw);
  const confirmResetPw = useCourse((s) => s.confirmResetPw);
  const modalKey = useModalKey();
  const closeCsModal = useCloseCsModal();

  const st = pwReset.st;
  const who = st ? st.name || st.email : '';
  const pw = pwReset.pw;
  const hint = pw && pw.length < MIN_PW ? '비밀번호는 ' + MIN_PW + '자 이상으로 정해 주세요.' : '';
  const ok = !!st && pw.length >= MIN_PW;

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="rp-title" aria-describedby="rp-desc" onKeyDown={modalKey} style={{ maxWidth: 460 }}>
        <div className="modal-head">
          <h2 id="rp-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{who} 님의 비밀번호 초기화</h2>
          <button type="button" className="icon-btn" onClick={closeCsModal} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <p id="rp-desc" className="muted" style={{ margin: 0, fontSize: 13 }}>지금 비밀번호로는 더 이상 로그인할 수 없어요. 새 초기 비밀번호를 본인에게 알려 주세요.</p>
          <div className="fld">
            <label htmlFor="rp-pwv" className="field-label">새 초기 비밀번호</label>
            <input id="rp-pwv" className="field mono" type="text" autoComplete="off" maxLength={20} placeholder={MIN_PW + '자 이상'} value={pw} onChange={(e) => setResetPw(cleanPw(e.target.value))} />
          </div>
          {!!hint && <p role="alert" style={{ margin: 0, fontSize: 13, color: '#A12D17' }}>{hint}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeCsModal}>취소</button>
          <button type="button" className="btn btn-primary" onClick={confirmResetPw} disabled={!ok}>초기화</button>
        </div>
      </div>
    </div>
  );
}

export default function SettingsModals() {
  const csModal = useCourse((s) => s.csModal);
  return (
    <>
      {csModal === 'assist' && <AssistModal />}
      {csModal === 'student' && <StudentModal />}
      {csModal === 'excel' && <ExcelModal />}
      {csModal === 'resetPw' && <ResetPwModal />}
    </>
  );
}
