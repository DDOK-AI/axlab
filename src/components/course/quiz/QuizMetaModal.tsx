'use client';

// 원본: Main.dc.html 2099–2185 (퀴즈 설정 모달: 만들기 / 수정) + renderVals qm*
import type { ChangeEvent, KeyboardEvent } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import type { QuizMetaForm } from '@/lib/course/types';
import { CloseIcon } from './parts';

const limitOptions = [{ v: '5', t: '5분' }, { v: '10', t: '10분' }, { v: '15', t: '15분' }, { v: '20', t: '20분' }, { v: '30', t: '30분' }, { v: '60', t: '60분' }, { v: '0', t: '제한 없음' }];
const attemptOptions = [{ v: '1', t: '1회' }, { v: '2', t: '2회' }, { v: '3', t: '3회' }, { v: '0', t: '제한 없음' }];
const revealOptions = [{ v: 'instant', t: '제출 즉시' }, { v: 'after', t: '응시 기간 종료 후' }, { v: 'never', t: '공개하지 않음' }];
const passOptions = [{ v: '0', t: '없음' }, { v: '60', t: '60% 이상' }, { v: '70', t: '70% 이상' }, { v: '80', t: '80% 이상' }];

type TextKey = 'title' | 'desc' | 'start' | 'end' | 'limit' | 'attempts' | 'reveal' | 'pass';
type CheckKey = 'shuffleQ' | 'shuffleO' | 'showAnswers' | 'visible';

export default function QuizMetaModal() {
  const qm = useCourse((s) => s.qm);
  // 원본 qmCanPublish: 수정 모드이고 지금 퀴즈에 문제가 있을 때만 공개 스위치
  const curHasQ = useCourse((s) => !!(s.quizzes.find((z) => z.id === s.quizId) || { questions: [] }).questions.length);
  const qmSet = useCourse((s) => s.qmSet);
  const qmError = useCourse((s) => s.qmError);
  const qmValid = useCourse((s) => s.qmValid);
  const saveQuizMeta = useCourse((s) => s.saveQuizMeta);
  const patch = useCourse((s) => s.patch);
  const modalEscape = useCourse((s) => s.modalEscape);
  if (!qm) return null;

  const onText = (key: TextKey) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    qmSet({ [key]: e.target.value } as Partial<QuizMetaForm>);
  const onCheck = (key: CheckKey) => (e: ChangeEvent<HTMLInputElement>) =>
    qmSet({ [key]: e.target.checked } as Partial<QuizMetaForm>);
  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };
  const closeQm = () => patch({ qm: null });

  const isEdit = qm.mode === 'edit';
  const qmHeading = isEdit ? '퀴즈 설정 수정' : '퀴즈 만들기';
  const qmSaveLabel = isEdit ? '저장' : '만들고 문제 추가하기';
  const qmCanPublish = isEdit && curHasQ;
  const qmErr = qmError(qm);

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="qm-title" onKeyDown={modalKey} style={{ maxWidth: 560 }}>
        <div className="modal-head">
          <h2 id="qm-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{qmHeading}</h2>
          <button type="button" className="icon-btn" onClick={closeQm} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-sec">
            <div className="fld">
              <label htmlFor="qm-name" className="field-label">퀴즈 제목</label>
              <input id="qm-name" className="field" type="text" autoComplete="off" maxLength={40} placeholder="예: 그룹별 집계" value={qm.title} onChange={onText('title')} />
            </div>
            <div className="fld">
              <label htmlFor="qm-desc" className="field-label">안내 문구 <span style={{ fontWeight: 400 }}>(선택)</span></label>
              <textarea id="qm-desc" className="field" rows={2} maxLength={200} placeholder="응시 전에 학습자에게 보여 줄 안내를 적어 주세요" value={qm.desc} onChange={onText('desc')}></textarea>
            </div>
          </div>

          <div className="form-sec">
            <p className="sec-title">응시 설정</p>
            <div className="grid2">
              <div className="fld">
                <label htmlFor="qm-start" className="field-label">응시 시작</label>
                <input id="qm-start" className="field" type="datetime-local" value={qm.start} onChange={onText('start')} />
              </div>
              <div className="fld">
                <label htmlFor="qm-end" className="field-label">응시 종료</label>
                <input id="qm-end" className="field" type="datetime-local" value={qm.end} onChange={onText('end')} />
              </div>
              <div className="fld">
                <label htmlFor="qm-limit" className="field-label">퀴즈 시간</label>
                <select id="qm-limit" className="field" value={qm.limit} onChange={onText('limit')}>
                  {limitOptions.map((l) => <option key={l.v} value={l.v}>{l.t}</option>)}
                </select>
              </div>
              <div className="fld">
                <label htmlFor="qm-attempts" className="field-label">응시 횟수</label>
                <select id="qm-attempts" className="field" value={qm.attempts} onChange={onText('attempts')}>
                  {attemptOptions.map((l) => <option key={l.v} value={l.v}>{l.t}</option>)}
                </select>
              </div>
            </div>
            {!!qmErr && (
              <p role="alert" style={{ margin: 0, fontSize: 13, color: '#A12D17' }}>{qmErr}</p>
            )}
            <label className="check"><input type="checkbox" checked={!!qm.shuffleQ} onChange={onCheck('shuffleQ')} /><span>문제 순서 섞기<small>학습자마다 문제가 다른 순서로 나와요</small></span></label>
            <label className="check"><input type="checkbox" checked={!!qm.shuffleO} onChange={onCheck('shuffleO')} /><span>보기 순서 섞기<small>객관식 보기의 순서를 섞어요</small></span></label>
          </div>

          <div className="form-sec">
            <p className="sec-title">결과</p>
            <div className="grid2">
              <div className="fld">
                <label htmlFor="qm-reveal" className="field-label">결과 공개</label>
                <select id="qm-reveal" className="field" value={qm.reveal} onChange={onText('reveal')}>
                  {revealOptions.map((l) => <option key={l.v} value={l.v}>{l.t}</option>)}
                </select>
              </div>
              <div className="fld">
                <label htmlFor="qm-pass" className="field-label">통과 기준</label>
                <select id="qm-pass" className="field" value={qm.pass} onChange={onText('pass')}>
                  {passOptions.map((l) => <option key={l.v} value={l.v}>{l.t}</option>)}
                </select>
              </div>
            </div>
            <label className="check"><input type="checkbox" checked={!!qm.showAnswers} onChange={onCheck('showAnswers')} /><span>정답과 해설 함께 보여 주기<small>끄면 학습자는 정답 여부와 점수만 볼 수 있어요</small></span></label>
          </div>

          {qmCanPublish && (
            <div className="form-sec">
              <label className="switch-row">
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong style={{ fontSize: 14, fontWeight: 600 }}>학습자에게 공개</strong>
                  <span className="muted" style={{ fontSize: 12 }}>끄면 학습자 목록에 보이지 않아요. 문제를 다 만든 뒤 켜 주세요.</span>
                </span>
                <input type="checkbox" role="switch" className="switch" checked={!!qm.visible} onChange={onCheck('visible')} />
              </label>
            </div>
          )}
          {!qmCanPublish && (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>퀴즈는 비공개로 만들어져요. 문제를 추가한 뒤 관리 화면에서 학습자에게 공개하세요.</p>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeQm}>취소</button>
          <button type="button" className="btn btn-primary" onClick={saveQuizMeta} disabled={!qmValid(qm)}>{qmSaveLabel}</button>
        </div>
      </div>
    </div>
  );
}
