'use client';

// 원본: design/source/Courses.dc.html — 과정 만들기 모달 (renderVals 의 nc 블록)
import type { MouseEvent } from 'react';
import type { CourseSummary, NewCourseDraft } from '@/lib/courses/data';

interface Props {
  nc: NewCourseDraft;
  courses: readonly CourseSummary[];
  setNc: (patch: Partial<NewCourseDraft>) => void;
  close: () => void;
  submit: () => void;
}

export default function NewCourseModal({ nc, courses, setNc, close, submit }: Props) {
  const norm = (v: string) => String(v).replace(/\s+/g, '');
  const dup = !!nc.title.trim() && courses.some((c) => norm(c.title) === norm(nc.title));
  const badDate = !!nc.start && !!nc.end && nc.end < nc.start;
  const err = dup ? '같은 이름의 과정이 이미 있어요' : (badDate ? '종료일이 시작일보다 빠를 수 없어요' : '');
  const titleCls = 'field' + (dup ? ' is-bad' : '');
  const endCls = 'field' + (badDate ? ' is-bad' : '');
  const hasErr = !!err;
  const invalid = !nc.title.trim() || !nc.start || !nc.end || !!err;
  const scrim = (e: MouseEvent<HTMLDivElement>) => { if (e.target === e.currentTarget) close(); };

  return (
    <div className="scrim" onClick={scrim}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="nc-title">
        <div className="modal-head">
          <h2 id="nc-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>과정 만들기</h2>
          <button type="button" className="icon-x" onClick={close} aria-label="닫기">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </div>
        <div className="modal-body">
          <div className="fld">
            <label htmlFor="nc-name" className="field-label">과정 이름</label>
            <input id="nc-name" className={titleCls} type="text" autoComplete="off" maxLength={40} placeholder="예: 딥러닝 입문" value={nc.title} onChange={(e) => setNc({ title: e.target.value })} />
          </div>
          <div className="grid2">
            <div className="fld">
              <label htmlFor="nc-start" className="field-label">교육 시작일</label>
              <input id="nc-start" className="field" type="date" value={nc.start} onChange={(e) => setNc({ start: e.target.value })} />
            </div>
            <div className="fld">
              <label htmlFor="nc-end" className="field-label">교육 종료일</label>
              <input id="nc-end" className={endCls} type="date" value={nc.end} onChange={(e) => setNc({ end: e.target.value })} />
            </div>
          </div>
          <div className="fld">
            <label htmlFor="nc-ide" className="field-label">실습 환경</label>
            <select id="nc-ide" className="field" value={nc.ide} onChange={(e) => setNc({ ide: e.target.value })}>
              <option value="Jupyter">Jupyter</option>
              <option value="VS Code">VS Code</option>
            </select>
          </div>
          {hasErr && <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>{err}</span>}
          <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.6 }}>만들면 내가 담당 강사가 돼요. 교안·실습 자료·입장 방식·AI 튜터는 과정에 들어가 과정 설정에서 정해요.</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={close}>취소</button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={invalid}>만들기</button>
        </div>
      </div>
    </div>
  );
}
