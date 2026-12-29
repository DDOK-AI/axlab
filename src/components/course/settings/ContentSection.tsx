'use client';

// 과정 설정 · 교안·실습 (PDF·HTML 교안, 실습 IDE·패키지 묶음·직접 추가, 실습 자료 → tar.gz)
import { useCourse } from '@/lib/course/CourseStoreContext';
import { extraLines, requirementMessage } from '@/lib/course/actions/settings';
import { IMAGE_OPTIONS } from '@/lib/course/data';
import { PRACTICE_EXTRA_MAX, isPracticePreset, validateRequirement } from '@/lib/course/practice';
import type { Ide } from '@/lib/course/types';
import { PlusIcon } from './icons';

export default function ContentSection() {
  const slidesOn = useCourse((s) => !!s.features.slides);
  const practiceOn = useCourse((s) => !!s.features.practice);
  const sl = useCourse((s) => s.csSlide);
  const pk = useCourse((s) => s.csPkg);
  const job = useCourse((s) => s.envJob);
  const rtDraft = useCourse((s) => s.rtDraft);
  const practice = useCourse((s) => s.practice);
  const ide = useCourse((s) => s.ide());
  const canEdit = useCourse((s) => s.canEditCourse);
  // RunPod 과정은 실습 이미지가 IDE 를 정한다(실습 환경 절)
  const runpod = useCourse((s) => s.labBackend === 'runpod');
  const addPdf = useCourse((s) => s.addPdf);
  const uploadMaterials = useCourse((s) => s.uploadMaterials);
  const courseId = useCourse((s) => s.courseId);
  const removeSlide = useCourse((s) => s.removeSlide);
  const removePkg = useCourse((s) => s.removePkg);
  const setRuntimeIde = useCourse((s) => s.setRuntimeIde);
  const setRuntimeDraft = useCourse((s) => s.setRuntimeDraft);
  const saveRuntime = useCourse((s) => s.saveRuntime);

  const contentOff = !slidesOn && !practiceOn;
  const preset = rtDraft.preset ?? practice.preset;
  const presetOpt = IMAGE_OPTIONS.find((o) => o.v === preset) || IMAGE_OPTIONS[0];
  const savedExtra = practice.extra.join('\n');
  const extraText = rtDraft.extra ?? savedExtra;
  const lines = extraLines(extraText);
  const badLine = lines.find((l) => !validateRequirement(l));
  const extraErr = badLine ? requirementMessage(badLine)
    : lines.length > PRACTICE_EXTRA_MAX ? '직접 추가는 ' + PRACTICE_EXTRA_MAX + '줄까지 적을 수 있어요' : '';
  const rtDirty = preset !== practice.preset || lines.join('\n') !== savedExtra;
  const noInstall = preset === 'none';
  const hasSlide = !!sl;
  const slideHtml = !!sl && sl.kind === 'html';
  const hasJob = !!job;
  const jobName = job ? job.name : '';
  // 업로드는 실제 진행률(XHR), 묶기는 서버가 끝낼 때까지(진행률 없음)
  const converting = !!job && job.stage === 'convert';
  const jobStage = job ? (converting ? 'tar.gz로 묶는 중' : '업로드 중 ' + job.progress + '%') : '';
  const hasPkg = !!pk && !job;
  const noPkgIdle = !pk && !job;
  const downloadUrl = '/api/courses/' + encodeURIComponent(courseId) + '/materials?download=1';

  return (
    <div className="sblk">
      <h3 className="ssec">교안·실습</h3>
      {contentOff && <p className="shint" style={{ margin: 0 }}>교안과 실습이 꺼져 있어요.</p>}
      <input id="cs-pdf" type="file" accept=".pdf,.html,.htm,.zip,application/pdf,text/html,application/zip" className="sr" onChange={(e) => { addPdf(e.target.files); e.target.value = ''; }} />
      <input id="cs-env" type="file" multiple className="sr" onChange={(e) => { void uploadMaterials(e.target.files); e.target.value = ''; }} />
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
            {!runpod && <div className="srow">
              <label htmlFor="cs-ide" className="k">실습 IDE</label>
              <div className="v">
                <select id="cs-ide" className="field" value={ide} disabled={!canEdit} onChange={(e) => setRuntimeIde(e.target.value as Ide)}>
                  <option value="jupyter">Jupyter</option>
                  <option value="vscode">VS Code</option>
                </select>
              </div>
            </div>}
            <div className="srow">
              <label htmlFor="cs-runtime" className="k">패키지 묶음</label>
              <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                <select id="cs-runtime" className="field" value={preset} disabled={!canEdit} onChange={(e) => { if (isPracticePreset(e.target.value)) setRuntimeDraft({ preset: e.target.value }); }}>
                  {IMAGE_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
                </select>
                <span className="shint mono" style={{ margin: 0 }}>{presetOpt.pkgs}</span>
              </div>
            </div>
            <div className="srow">
              <label htmlFor="cs-extra" className="k">직접 추가</label>
              <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                <textarea id="cs-extra" className={'field mono' + (extraErr ? ' is-bad' : '')} rows={3} spellCheck={false} disabled={noInstall} readOnly={!canEdit} placeholder={'httpx==0.28.1\nopenai>=1.50'} value={extraText} onChange={(e) => setRuntimeDraft({ extra: e.target.value })} style={{ fontSize: 13, whiteSpace: 'pre' }}></textarea>
                {extraErr
                  ? <span className="serr">{extraErr}</span>
                  : <span className="shint" style={{ margin: 0 }}>{noInstall ? '설치 안 함을 고르면 패키지를 설치하지 않아요' : runpod ? '한 줄에 하나 · 패키지 이름과 버전 지정자만 적어요 · RunPod 실습 환경은 이 묶음으로 만든 pyproject 를 설치해요(pyproject.toml 을 올리면 그것을)' : '한 줄에 하나 · 패키지 이름과 버전 지정자만 적어요 · 교육생 PC가 과정 가상 환경에 설치해요'}</span>}
                {canEdit
                  ? (
                    <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="button" className="btn btn-sm btn-primary" onClick={saveRuntime} disabled={!rtDirty || !!extraErr}>저장</button>
                    </span>
                  )
                  : <span className="shint" style={{ margin: 0 }}>실습 환경은 과정 강사가 바꿀 수 있어요</span>}
              </div>
            </div>
            <div className="srow">
              <span className="k">실습 자료</span>
              <div className="v">
                {hasJob && (
                  <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }} role="status">
                    <span style={{ fontSize: 13 }}><span className="mono">{jobName}</span> <span className="muted">· {jobStage}</span></span>
                    <span className="bar" aria-hidden="true"><span style={{ height: '100%', width: (converting ? 100 : job ? job.progress : 0) + '%', background: '#16181D', opacity: converting ? 0.45 : 1, transition: 'width .2s' }}></span></span>
                  </span>
                )}
                {hasPkg && (
                  <>
                    <span className="ficon sm" aria-hidden="true" style={{ background: '#454B57' }}>TGZ</span>
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                      <span className="mono" style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pk.file}</span>
                      <span className="shint" style={{ margin: 0 }}>파일 {pk.files}개 · {pk.size} · {pk.date} · {pk.by}</span>
                    </span>
                    <a className="icon-btn" style={{ width: 32, height: 32 }} href={downloadUrl} download={pk.file} aria-label="실습 자료 내려받기" title="내려받기"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M4 20h16"></path></svg></a>
                    {canEdit && <label htmlFor="cs-env" className="btn btn-sm" style={{ cursor: 'pointer' }}>교체</label>}
                    {canEdit && <button type="button" className="btn btn-sm" onClick={removePkg}>삭제</button>}
                  </>
                )}
                {noPkgIdle && (canEdit
                  ? <label htmlFor="cs-env" className="btn btn-sm" style={{ cursor: 'pointer' }}><PlusIcon /> 파일 올리기</label>
                  : <span className="shint" style={{ margin: 0 }}>아직 실습 자료가 없어요</span>)}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
