'use client';

// 원본: Main.dc.html 강의교안(PDF 영역) (612–643행) + renderVals slide/page*/follow*/share*
import { useState, type CSSProperties } from 'react';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';
import PdfPage from './PdfPage';
import HtmlDeck from './HtmlDeck';

export default function SlidesPane({ style }: { style: CSSProperties }) {
  const store = useCourseStore();
  const courseId = useCourse((s) => s.courseId);
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  const pdfRatio = useCourse((s) => s.props.pdfRatio);
  const page = useCourse((s) => s.page);
  const instructorPage = useCourse((s) => s.instructorPage);
  const zoom = useCourse((s) => s.zoom);
  const sharing = useCourse((s) => s.sharing);
  const docName = useCourse((s) => (s.csSlide ? s.csSlide.name : ''));
  // 서버에 저장된 교안 id (올리는 중이면 없다) · 쪽 수는 PDF 를 읽은 뒤 정해진다
  const docId = useCourse((s) => (s.csSlide && !s.csSlide.processing ? s.csSlide.id || '' : ''));
  const pages = useCourse((s) => (s.csSlide ? s.csSlide.pages : 0));
  // HTML 교안(샌드박스 iframe — 보는 사람 열쇠가 든 주소는 서버가 준다)
  const htmlUrl = useCourse((s) => (s.csSlide && s.csSlide.kind === 'html' && !s.csSlide.processing ? s.csSlide.url || '' : ''));
  const [failedId, setFailedId] = useState('');
  const hasDoc = !!docName;
  const prev = useCourse((s) => s.prevPage);
  const next = useCourse((s) => s.nextPage);
  const goInstructor = useCourse((s) => s.goInstructor);
  const toggleShare = useCourse((s) => s.toggleShare);
  const patch = useCourse((s) => s.patch);

  const isStudent = !isStaff;
  const noDoc = !hasDoc;
  const noDocText = isStaff ? '과정 설정 > 교안·실습에서 PDF·HTML 교안을 올리면 여기에 보여요.' : '강사가 교안을 올리면 여기에 보여요.';
  // 스토어로 올릴 후보: goSlidesSetting, goFirst
  const goSlidesSetting = () => patch({ tab: 'settings', csTab: 'content' });
  const goFirst = () => patch({ page: 1 });

  // 교안 파일은 있지만 PDF 를 읽지 못했으면(올리는 중·읽기 실패) 쪽 화면·쪽 이동 막대 대신 안내만 보인다
  const canShow = !!docId && failedId !== docId;
  const hasPages = pages > 0;
  const pdfUrl = '/api/courses/' + encodeURIComponent(courseId) + '/slides?v=' + encodeURIComponent(docId);
  const fallbackRatio: [number, number] = pdfRatio === '4:3' ? [4, 3] : (pdfRatio === 'A4 세로' ? [210, 297] : [16, 9]);
  const onPages = (n: number) => {
    const st = store.getState();
    if (!st.csSlide || st.csSlide.id !== docId) return;
    st.patch({ csSlide: Object.assign({}, st.csSlide, { pages: n }), page: Math.min(Math.max(st.page, 1), n) });
  };
  const onFail = () => setFailedId(docId);
  // HTML 교안이 알려 온 쪽·쪽 수(src/components/course/learn/HtmlDeck.tsx)
  const onDeckState = (p: number, n: number) => {
    const st = store.getState();
    if (!st.csSlide || st.csSlide.id !== docId) return;
    st.patch({ csSlide: Object.assign({}, st.csSlide, { pages: n }), page: p });
  };
  const pageLabel = page + ' / ' + pages;
  const pageAria = '교안 ' + page + '쪽';
  const isFirst = page <= 1;
  const isLast = page >= pages;
  const followCls = page === instructorPage ? 'icon-btn tip is-synced' : 'icon-btn tip';
  const followLabel = page === instructorPage ? '강사와 같은 쪽을 보고 있어요 (' + instructorPage + '쪽)' : '강사가 보는 쪽으로 이동 (' + instructorPage + '쪽)';
  const shareCls = sharing ? 'icon-btn tip is-synced' : 'icon-btn tip';
  const shareLabel = sharing ? '공유 중 · 학습자가 ' + page + '쪽을 따라와요 (누르면 중지)' : '학습자에게 지금 보는 쪽 공유하기';

  return (
    <section className="pane" aria-label="강의교안" style={style}>
      {noDoc && (
        <div className="empty" style={{ margin: 'auto', maxWidth: 360 }}>
          <strong style={{ fontSize: 15, fontWeight: 600 }}>아직 올라온 교안이 없어요</strong>
          <span className="muted" style={{ fontSize: 13 }}>{noDocText}</span>
          {isStaff && <button type="button" className="btn btn-primary" style={{ marginTop: 6 }} onClick={goSlidesSetting}>교안 올리기</button>}
        </div>
      )}
      {hasDoc && !canShow && (
        <div className="empty" style={{ margin: 'auto', maxWidth: 360 }}>
          <strong style={{ fontSize: 15, fontWeight: 600 }}>교안 쪽을 아직 불러오지 못했어요</strong>
          <span className="muted" style={{ fontSize: 13 }}>{docName} · 서버에 연결되면 여기에 보여요.</span>
        </div>
      )}
      {hasDoc && canShow && (
        <>
          <div className="doc">
            {htmlUrl
              ? <HtmlDeck url={htmlUrl} page={page} synced={hasPages} zoom={zoom} ratio={fallbackRatio} label={docName} onState={onDeckState} onPrev={prev} onNext={next} />
              : <PdfPage url={pdfUrl} page={page} zoom={zoom} fallbackRatio={fallbackRatio} label={pageAria} onPages={onPages} onFail={onFail} />}
          </div>
          {hasPages && <div className="pager" role="group" aria-label="교안 쪽 이동">
            <button type="button" className="icon-btn tip" data-tip="첫 쪽으로" aria-label="첫 쪽으로" disabled={isFirst} onClick={goFirst}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 6v12"></path><path d="m17 18-6-6 6-6"></path></svg>
            </button>
            <button type="button" className="icon-btn tip" data-tip="이전 쪽" aria-label="이전 쪽" disabled={isFirst} onClick={prev}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>
            </button>
            <span className="mono" aria-live="polite" style={{ fontSize: 12, minWidth: 48, textAlign: 'center' }}>{pageLabel}</span>
            <button type="button" className="icon-btn tip" data-tip="다음 쪽" aria-label="다음 쪽" disabled={isLast} onClick={next}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg>
            </button>
            <span className="pager-sep" aria-hidden="true"></span>
            {isStudent && (
              <button type="button" className={followCls} data-tip={followLabel} aria-label={followLabel} onClick={goInstructor}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20a7 7 0 0 1 14 0"></path></svg>
                <span className="live-dot" aria-hidden="true"></span>
              </button>
            )}
            {isStaff && (
              <button type="button" className={shareCls} data-tip={shareLabel} aria-label={shareLabel} aria-pressed={sharing} onClick={toggleShare}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4"></path><circle cx="12" cy="12" r="2"></circle></svg>
                {sharing && <span className="live-dot" aria-hidden="true"></span>}
              </button>
            )}
          </div>}
        </>
      )}
    </section>
  );
}
