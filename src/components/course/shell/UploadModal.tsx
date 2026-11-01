'use client';

// 원본: Main.dc.html 업로드 모달 (1976–2016행) + renderVals uploadOpen/pending/drop*
import type { ChangeEvent, DragEvent, KeyboardEvent } from 'react';
import { fmtSize, kindOf } from '@/lib/course/data';
import { useCourse, useCourseStore } from '@/lib/course/CourseStoreContext';

export default function UploadModal() {
  const store = useCourseStore();
  const uploadOpen = useCourse((s) => s.uploadOpen);
  const pendingRaw = useCourse((s) => s.pending);
  const dragOver = useCourse((s) => s.dragOver);
  const addPending = useCourse((s) => s.addPending);
  const doUpload = useCourse((s) => s.doUpload);
  const modalEscape = useCourse((s) => s.modalEscape);
  const patch = useCourse((s) => s.patch);
  const maxMb = useCourse((s) => s.maxUploadMb);

  if (!uploadOpen) return null;

  // 스토어로 올릴 후보: closeUpload, removePending
  const closeUpload = () => patch({ uploadOpen: false, pending: [], dragOver: false });
  const pending = pendingRaw.map((p, i) => ({
    name: p.name, size: fmtSize(p.size), kind: kindOf(p.name),
    removeLabel: p.name + ' 빼기',
    remove: () => patch({ pending: store.getState().pending.filter((_, j) => j !== i) })
  }));
  const hasPending = pending.length > 0;
  const cannotUpload = pending.length === 0;
  const uploadLabel = pending.length ? pending.length + '개 업로드' : '업로드';
  const dropCls = dragOver ? 'drop is-over' : 'drop';

  const modalKey = (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };
  const onPick = (e: ChangeEvent<HTMLInputElement>) => { addPending(e.target.files); e.target.value = ''; };
  const onDragOver = (e: DragEvent) => { e.preventDefault(); if (!store.getState().dragOver) patch({ dragOver: true }); };
  const onDragLeave = () => patch({ dragOver: false });
  const onDrop = (e: DragEvent) => { e.preventDefault(); addPending(e.dataTransfer && e.dataTransfer.files); };

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="up-title" onKeyDown={modalKey}>
        <div className="modal-head">
          <h2 id="up-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>파일 업로드</h2>
          <button type="button" className="icon-btn" onClick={closeUpload} aria-label="닫기">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </div>
        <div className="modal-body">
          <label htmlFor="file-pick" className={dropCls} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#5A606C" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"></path></svg>
            <span style={{ fontSize: 14, fontWeight: 500 }}>파일을 끌어다 놓거나 <span style={{ color: '#2F5BEA', textDecoration: 'underline' }}>찾아보기</span></span>
            <span style={{ fontSize: 12 }} className="muted">파일당 최대 {maxMb} MB</span>
          </label>
          <input id="file-pick" type="file" multiple onChange={onPick} className="sr" />

          {hasPending && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {pending.map((p, i) => (
                <div className="pend" key={i}>
                  <span className="kind">{p.kind}</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                  <span className="mono muted" style={{ fontSize: 12 }}>{p.size}</span>
                  <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={p.remove} aria-label={p.removeLabel}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeUpload}>취소</button>
          <button type="button" className="btn btn-primary" onClick={doUpload} disabled={cannotUpload}>{uploadLabel}</button>
        </div>
      </div>
    </div>
  );
}
