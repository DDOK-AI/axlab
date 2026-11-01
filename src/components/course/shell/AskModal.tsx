'use client';

// 원본: Main.dc.html 공용 확인 모달 (2430–2445행) + renderVals ask
import type { MouseEvent } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';

export default function AskModal() {
  const ask = useCourse((s) => s.ask);
  const askOk = useCourse((s) => s.askOk);
  const askCancel = useCourse((s) => s.askCancel);

  if (!ask) return null;

  const okCls = ask.danger ? 'btn btn-danger' : 'btn btn-primary';
  const scrim = (e: MouseEvent) => { if (e.target === e.currentTarget) askCancel(); };

  return (
    <div className="scrim" onClick={scrim}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-desc" style={{ maxWidth: 400 }}>
        <div className="modal-body" style={{ paddingTop: 22 }}>
          <h2 id="ask-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{ask.title}</h2>
          <p id="ask-desc" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }} className="muted">{ask.text}</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={askCancel}>{ask.cancelLabel}</button>
          <button type="button" className={okCls} onClick={askOk} id="ask-ok">{ask.okLabel}</button>
        </div>
      </div>
    </div>
  );
}
