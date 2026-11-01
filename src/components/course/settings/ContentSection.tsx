'use client';

// 과정 설정 · 교안·실습 (PDF·HTML 교안, 실습 환경 이미지, 실습 자료 → tar.gz)
import { useCourse } from '@/lib/course/CourseStoreContext';
import { IMAGE_OPTIONS } from '@/lib/course/data';
import { PlusIcon } from './icons';

export default function ContentSection() {
  const slidesOn = useCourse((s) => !!s.features.slides);
  const practiceOn = useCourse((s) => !!s.features.practice);
  const sl = useCourse((s) => s.csSlide);
  const pk = useCourse((s) => s.csPkg);
  const job = useCourse((s) => s.envJob);
  const rtDraftEnv = useCourse((s) => s.rtDraft.env);
  const csImage = useCourse((s) => s.csImage);
  const ide = useCourse((s) => s.ide());
  const addPdf = useCourse((s) => s.addPdf);
  const startEnvJob = useCourse((s) => s.startEnvJob);
  const removeSlide = useCourse((s) => s.removeSlide);
  const removePkg = useCourse((s) => s.removePkg);
  const setRuntimeEnv = useCourse((s) => s.setRuntimeEnv);
  const showToast = useCourse((s) => s.showToast);

  const contentOff = !slidesOn && !practiceOn;
  const rtEnv = rtDraftEnv || csImage || (ide === 'vscode' ? 'vscode-base' : 'jupyter-data');
  const hasSlide = !!sl;
  const slideHtml = !!sl && sl.kind === 'html';
  const hasJob = !!job;
  const jobName = job ? job.name : '';
  const jobStage = job ? (job.stage === 'upload' ? '업로드 중' : 'tar.gz로 변환 중') : '';
  const jobPct = job ? job.progress + '%' : '';
  const hasPkg = !!pk && !job;
  const noPkgIdle = !pk && !job;
  const downloadPkg = () => { if (pk) showToast(pk.file + ' 내려받기를 시작했어요'); };

  return (
    <div className="sblk">
      <h3 className="ssec">교안·실습</h3>
      {contentOff && <p className="shint" style={{ margin: 0 }}>교안과 실습이 꺼져 있어요.</p>}
      <input id="cs-pdf" type="file" accept=".pdf,.html,.htm,.zip,application/pdf,text/html,application/zip" className="sr" onChange={(e) => { addPdf(e.target.files); e.target.value = ''; }} />
      <input id="cs-env" type="file" multiple className="sr" onChange={(e) => { startEnvJob(e.target.files); e.target.value = ''; }} />
      <section className="sc">
        {slidesOn && (
          <div className="srow">
            <span className="k">교안</span>
            <div className="v">
              {hasSlide && (
                <>
                  {slideHtml
                    ? <span className="ficon sm" aria-hidden="true" style={{ background: '#454B57' }}>HTML</span>
                    : <span className="ficon sm ficon-PDF" aria-hidden="true">PDF</span>}
                  <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sl.name}</span>
                  </span>
                  <label htmlFor="cs-pdf" className="btn btn-sm" style={{ cursor: 'pointer' }}>교체</label>
                  <button type="button" className="btn btn-sm" onClick={removeSlide}>삭제</button>
                </>
              )}
              {!hasSlide && (
                <label htmlFor="cs-pdf" className="btn btn-sm" style={{ cursor: 'pointer' }}><PlusIcon /> 교안 올리기</label>
              )}
            </div>
          </div>
        )}
        {practiceOn && (
          <>
            <div className="srow">
              <label htmlFor="cs-runtime" className="k">실습 환경</label>
              <div className="v">
                <select id="cs-runtime" className="field" value={rtEnv} onChange={(e) => setRuntimeEnv(e.target.value)}>
                  {IMAGE_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
                </select>
              </div>
            </div>
            <div className="srow">
              <span className="k">실습 자료</span>
              <div className="v">
                {hasJob && (
                  <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }} role="status">
                    <span style={{ fontSize: 13 }}><span className="mono">{jobName}</span> <span className="muted">· {jobStage} {jobPct}</span></span>
                    <span className="bar" aria-hidden="true"><span style={{ height: '100%', width: (job ? job.progress : 0) + '%', background: '#16181D', transition: 'width .2s' }}></span></span>
                  </span>
                )}
                {hasPkg && (
                  <>
                    <span className="ficon sm" aria-hidden="true" style={{ background: '#454B57' }}>TGZ</span>
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                      <span className="mono" style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pk.file}</span>
                    </span>
                    <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={downloadPkg} aria-label="실습 자료 내려받기" title="내려받기"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M4 20h16"></path></svg></button>
                    <label htmlFor="cs-env" className="btn btn-sm" style={{ cursor: 'pointer' }}>교체</label>
                    <button type="button" className="btn btn-sm" onClick={removePkg}>삭제</button>
                  </>
                )}
                {noPkgIdle && (
                  <label htmlFor="cs-env" className="btn btn-sm" style={{ cursor: 'pointer' }}><PlusIcon /> 파일 올리기</label>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
