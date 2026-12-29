'use client';

// 교육생 엑셀 등록 모달 — 초기 비밀번호는 모두 같은 값(강사 입력)만
// 이번 단계는 CSV(UTF-8, 헤더 `이름,이메일`)만. 행 확인은 서버가 한다(POST …/members/import dryRun).
import { useCourse } from '@/lib/course/CourseStoreContext';
import { MIN_PW } from '@/lib/course/data';
import type { XlRow } from '@/lib/course/types';
import { CloseIcon } from './icons';
import { cleanPw, useCloseCsModal, useModalKey } from './modalUtils';

// 서버 거부 사유 → 원본 문구 (원본에 없던 사유는 docs/design-notes.md)
const REASON_NOTE: Record<NonNullable<XlRow['reason']>, string> = {
  empty: '이름·이메일 모두 비어 있음',
  email: '이메일 형식 오류',
  member: '이미 등록됨',
  taken: '이미 다른 과정에서 쓰는 아이디예요',
  name: '아이디로 쓸 수 없는 이름',
  dup: '파일 안에서 중복',
  error: '등록하지 못함',
};

// 양식: UTF-8 BOM(엑셀이 한글을 깨뜨리지 않게) + 헤더 한 줄
function downloadTemplate() {
  const url = URL.createObjectURL(new Blob(['\uFEFF이름,이메일\r\n'], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = '교육생_등록_양식.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function ExcelModal() {
  const xl = useCourse((s) => s.xl);
  const setForm = useCourse((s) => s.setForm);
  const pickXlFile = useCourse((s) => s.pickXlFile);
  const registerExcel = useCourse((s) => s.registerExcel);
  const showToast = useCourse((s) => s.showToast);
  const modalKey = useModalKey();
  const closeCsModal = useCloseCsModal();

  // renderVals xlRows — 등록 가능 여부·사유는 서버 응답
  const xlRows = xl.rows.map((r, i) => {
    const ok = !!r.ok;
    return {
      row: r.row ?? i + 2, name: r.name || '—', email: r.email || '—', ok: ok,
      note: ok ? '등록 가능' : REASON_NOTE[r.reason ?? 'error'],
      cls: ok ? 'pill pill-ok' : 'pill pill-no'
    };
  });
  const xlValid = xlRows.filter((r) => r.ok).length;
  const xlOk = !!xl.file && !!xl.csv && !xl.busy && xlValid > 0 && xl.pw.length >= MIN_PW;
  const xlLabel = xl.file ? xl.file + ' · 다른 파일 선택' : 'CSV 파일을 끌어다 놓거나 선택하세요';
  const xlSummary = xl.rows.length ? '전체 ' + xl.rows.length + '행 중 ' + xlValid + '명 등록 가능' : '';
  const xlBtn = xlValid ? xlValid + '명 등록' : '등록';

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="xl-title" onKeyDown={modalKey} style={{ maxWidth: 600 }}>
        <div className="modal-head">
          <h2 id="xl-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>CSV로 교육생 등록</h2>
          <button type="button" className="icon-btn" onClick={closeCsModal} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
            <span className="muted">이름 또는 이메일 필수</span>
            <button type="button" className="btn" style={{ minHeight: 34, fontSize: 13 }} onClick={() => { downloadTemplate(); showToast('교육생_등록_양식.csv 내려받기를 시작했어요'); }}>양식 내려받기</button>
          </div>
          <label htmlFor="xl-file" className="drop" style={{ cursor: 'pointer', padding: '20px 16px' }}>
            <span style={{ fontSize: 14, fontWeight: 500 }}>{xlLabel}</span>
            <span className="muted" style={{ fontSize: 12 }}>.csv (UTF-8)</span>
          </label>
          <input id="xl-file" type="file" accept=".csv,text/csv" className="sr" onChange={(e) => { pickXlFile(e.target.files && e.target.files[0]); e.target.value = ''; }} />
          {xl.rows.length > 0 && (
            <>
              <div className="card" style={{ overflowX: 'auto' }}>
                <table className="ftable" style={{ minWidth: 480 }}>
                  <thead><tr><th scope="col">행</th><th scope="col">이름</th><th scope="col">이메일</th><th scope="col">확인</th></tr></thead>
                  <tbody>
                    {xlRows.map((r) => (
                      <tr key={r.row}><td className="mono muted">{r.row}</td><td>{r.name}</td><td className="muted">{r.email}</td><td><span className={r.cls}>{r.note}</span></td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="fld">
                <label htmlFor="xl-pwv" className="field-label">초기 비밀번호 (모두 같은 값)</label>
                <input id="xl-pwv" className="field mono" type="text" autoComplete="off" maxLength={20} placeholder={MIN_PW + '자 이상'} value={xl.pw} onChange={(e) => setForm('xl', { pw: cleanPw(e.target.value) })} />
              </div>
            </>
          )}
        </div>
        <div className="modal-foot" style={{ alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 12, marginRight: 'auto' }}>{xlSummary}</span>
          <button type="button" className="btn" onClick={closeCsModal}>취소</button>
          <button type="button" className="btn btn-primary" onClick={registerExcel} disabled={!xlOk}>{xlBtn}</button>
        </div>
      </div>
    </div>
  );
}
