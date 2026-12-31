'use client';

// 원본: Main.dc.html 2187–2263 (문제 추가 / 수정 모달) + renderVals qe*
import type { ChangeEvent, KeyboardEvent } from 'react';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import { CloseIcon } from './parts';

export default function QuestionModal() {
  const store = useCourseStore();
  const qe = useCourse((s) => s.qe);
  const qeSet = useCourse((s) => s.qeSet);
  const qeValid = useCourse((s) => s.qeValid);
  const saveQ = useCourse((s) => s.saveQ);
  const patch = useCourse((s) => s.patch);
  const modalEscape = useCourse((s) => s.modalEscape);
  if (!qe) return null;

  const qeOk = qeValid(qe);
  const isMc = qe.type === 'mc';
  const isSa = qe.type === 'sa';
  const qeHeading = qe.index >= 0 ? (qe.index + 1) + '번 문제 수정' : '문제 추가';
  const qeIsNew = qe.index < 0;
  const qeHint = qeOk ? '' : (isMc ? '질문과 보기 2개 이상, 정답을 정해 주세요' : '질문과 정답을 입력해 주세요');
  const qeHasImg = !!qe.image;
  const qeImgIsUrl = !!(qe.image && qe.image !== 'placeholder');
  const qeImgName = qe.image ? (qe.imageAlt || '첨부한 이미지') : '';
  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };
  const closeQe = () => patch({ qe: null });
  const qeOnImg = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files && e.target.files[0];
    if (f) qeSet({ image: URL.createObjectURL(f), imageAlt: f.name });
    e.target.value = '';
  };
  const editOpt = (j: number) => (e: ChangeEvent<HTMLInputElement>) => {
    const cur = store.getState().qe;
    if (!cur) return;
    const opts = cur.options.slice();
    opts[j] = e.target.value;
    qeSet({ options: opts });
  };

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="qe-title" onKeyDown={modalKey} style={{ maxWidth: 560 }}>
        <div className="modal-head">
          <h2 id="qe-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{qeHeading}</h2>
          <button type="button" className="icon-btn" onClick={closeQe} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="seg" role="group" aria-label="문제 유형" style={{ alignSelf: 'flex-start' }}>
            <button type="button" className={isMc ? 'seg-btn is-active' : 'seg-btn'} onClick={() => qeSet({ type: 'mc' })} aria-pressed={isMc}>객관식</button>
            <button type="button" className={isSa ? 'seg-btn is-active' : 'seg-btn'} onClick={() => qeSet({ type: 'sa' })} aria-pressed={isSa}>단답형</button>
          </div>
          <div className="fld">
            <label htmlFor="qe-prompt" className="field-label">질문</label>
            <textarea id="qe-prompt" className="field" rows={2} placeholder="질문을 입력하세요" value={qe.prompt} onChange={(e) => qeSet({ prompt: e.target.value })}></textarea>
          </div>
          <div className="fld">
            <span className="field-label">이미지 <span style={{ fontWeight: 400 }}>(선택)</span></span>
            {qeHasImg && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
                {qeImgIsUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="q-img" src={qe.image} alt="첨부한 문제 이미지" style={{ maxHeight: 160 }} />
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="pill">{qeImgName}</span><button type="button" className="link-btn" style={{ fontSize: 13, color: '#A12D17' }} onClick={() => qeSet({ image: '', imageAlt: '' })}>빼기</button></div>
              </div>
            )}
            {!qeHasImg && (
              <>
                <label htmlFor="qe-img" className="btn" style={{ alignSelf: 'flex-start', cursor: 'pointer', minHeight: 36, fontSize: 13 }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><circle cx="9" cy="10" r="2"></circle><path d="m21 16-5-5-9 9"></path></svg>
                  이미지 선택
                </label>
                <input id="qe-img" type="file" accept="image/*" className="sr" onChange={qeOnImg} />
              </>
            )}
          </div>
          <div className="fld">
            <label htmlFor="qe-code" className="field-label">코드 블록 <span style={{ fontWeight: 400 }}>(선택)</span></label>
            <textarea id="qe-code" className="field mono" rows={3} placeholder="문제에 함께 보여 줄 코드를 붙여 넣으세요" value={qe.code} onChange={(e) => qeSet({ code: e.target.value })} style={{ fontSize: 13, whiteSpace: 'pre' }}></textarea>
          </div>
          {isMc && (
            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <legend className="field-label" style={{ padding: 0, marginBottom: 6 }}>보기 · 정답인 보기를 선택하세요 (2개 이상)</legend>
              {qe.options.map((o, j) => {
                const inputId = 'qe-o-' + j;
                const label = '보기 ' + 'ABCD'[j];
                return (
                  <div key={j} className="opt-row">
                    <input type="radio" name="qe-answer" checked={qe.answer === j} onChange={() => qeSet({ answer: j })} aria-label={label + '를 정답으로 지정'} />
                    <label htmlFor={inputId} className="sr">{label}</label>
                    <input id={inputId} className="field mono" type="text" autoComplete="off" placeholder={label} value={o} onChange={editOpt(j)} style={{ minHeight: 40, fontSize: 13 }} />
                  </div>
                );
              })}
            </fieldset>
          )}
          {isSa && (
            <div className="fld">
              <label htmlFor="qe-answer" className="field-label">정답</label>
              <input id="qe-answer" className="field mono" type="text" autoComplete="off" placeholder="정답을 입력하세요" value={qe.text} onChange={(e) => qeSet({ text: e.target.value })} />
              <span className="muted" style={{ fontSize: 12 }}>대소문자와 끝의 괄호()는 구분하지 않고 채점해요.</span>
            </div>
          )}
          <div className="fld">
            <label htmlFor="qe-explain" className="field-label">해설 <span style={{ fontWeight: 400 }}>(선택)</span></label>
            <textarea id="qe-explain" className="field" rows={2} placeholder="결과 화면에서 수강생에게 보여 줄 해설" value={qe.explain} onChange={(e) => qeSet({ explain: e.target.value })}></textarea>
          </div>
        </div>
        <div className="modal-foot" style={{ alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 12, marginRight: 'auto' }}>{qeHint}</span>
          <button type="button" className="btn" onClick={closeQe}>취소</button>
          {qeIsNew && (
            <button type="button" className="btn" onClick={() => saveQ(true)} disabled={!qeOk}>저장 후 계속 추가</button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => saveQ(false)} disabled={!qeOk}>저장</button>
        </div>
      </div>
    </div>
  );
}
