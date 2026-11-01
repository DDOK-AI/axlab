'use client';

// 자료·첨부 미리보기(이미지·텍스트·PDF). PDF 는 교안과 같은 pdf.js(PdfPage)로 모달 안에 그린다.
// 그 밖의 파일은 내려받기 — previewFile(src/lib/course/actions/files.ts)
import { useState, type MouseEvent } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import PdfPage from '../learn/PdfPage';

// 열 때마다 새로 그린다(쪽·오류 상태가 지난번 것으로 남지 않게)
export default function FilePreviewModal() {
  const p = useCourse((s) => s.filePreview);
  return p ? <PreviewDialog key={p.id + p.kind} /> : null;
}

function PreviewDialog() {
  const p = useCourse((s) => s.filePreview)!;
  const patch = useCourse((s) => s.patch);
  const downloadFile = useCourse((s) => s.downloadFile);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const close = () => patch({ filePreview: null });
  const scrim = (e: MouseEvent) => { if (e.target === e.currentTarget) close(); };
  const download = () => downloadFile({ id: p.id, name: p.name });
  return (
    <div className="scrim" onClick={scrim}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="fp-title" style={{ maxWidth: 720 }}>
        <div className="modal-head">
          <h2 id="fp-title" style={{ margin: 0, fontSize: 16, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label="닫기">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </div>
        <div className="modal-body" style={{ maxHeight: '70vh', overflow: 'auto' }}>
          {failed ? (
            <p role="alert" className="muted" style={{ margin: 0, fontSize: 14 }}>미리 볼 수 없는 파일이에요. 내려받아서 열어 주세요.</p>
          ) : p.kind === 'image' ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={p.url} alt={p.name} style={{ maxWidth: '100%', height: 'auto', display: 'block', margin: '0 auto' }} onError={() => setFailed(true)} />
          ) : p.kind === 'pdf' ? (
            <div style={{ containerType: 'size', height: '56vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <PdfPage url={p.url} page={page} zoom={1} fallbackRatio={[4, 3]} label={p.name + ' ' + page + '쪽'} onPages={setPages} onFail={() => setFailed(true)} />
            </div>
          ) : (
            <pre style={{ margin: 0, fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{p.text}</pre>
          )}
        </div>
        <div className="modal-foot">
          {p.kind === 'pdf' && !failed && pages > 1 && (
            <div role="group" aria-label="쪽 이동" style={{ display: 'flex', alignItems: 'center', gap: 8, marginRight: 'auto' }}>
              <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>이전 쪽</button>
              <span className="muted" style={{ fontSize: 13 }}>{page} / {pages}</span>
              <button type="button" className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>다음 쪽</button>
            </div>
          )}
          <button type="button" className="btn" onClick={download}>내려받기</button>
          <button type="button" className="btn btn-primary" onClick={close}>닫기</button>
        </div>
      </div>
    </div>
  );
}
