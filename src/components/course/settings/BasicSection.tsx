'use client';

// 과정 설정 · 기본 정보
import { useCourse } from '@/lib/course/CourseStoreContext';

export default function BasicSection() {
  const csB = useCourse((s) => s.csBasic);
  const setForm = useCourse((s) => s.setForm);
  const saveBasic = useCourse((s) => s.saveBasic);

  const noName = !csB.name.trim();
  const badRange = !!csB.end && !!csB.start && csB.end < csB.start;
  const basicErr = noName ? '과정 이름을 입력해 주세요' : (badRange ? '종료일이 시작일보다 빠를 수 없어요' : '');
  const basicHasErr = noName || badRange;
  const basicErrOrSame = noName || badRange;

  return (
    <div className="sblk">
      <h3 className="ssec">기본 정보</h3>
      <section className="sc">
        <div className="srow">
          <label htmlFor="cs-name" className="k">과정 이름</label>
          <div className="v"><input id="cs-name" className="field" type="text" autoComplete="off" value={csB.name} onChange={(e) => setForm('csBasic', { name: e.target.value })} /></div>
        </div>
        <div className="srow">
          <span className="k">교육 기간</span>
          <div className="v">
            <input className="field" type="date" aria-label="교육 시작일" value={csB.start} onChange={(e) => setForm('csBasic', { start: e.target.value })} style={{ width: 'auto', flex: 1, minWidth: 150 }} />
            <span className="muted">–</span>
            <input className="field" type="date" aria-label="교육 종료일" value={csB.end} onChange={(e) => setForm('csBasic', { end: e.target.value })} style={{ width: 'auto', flex: 1, minWidth: 150 }} />
          </div>
        </div>
        <div className="sfoot">
          {basicHasErr && <span role="alert" className="serr" style={{ marginRight: 'auto' }}>{basicErr}</span>}
          <button type="button" className="btn btn-primary" onClick={saveBasic} disabled={basicErrOrSame}>저장</button>
        </div>
      </section>
    </div>
  );
}
