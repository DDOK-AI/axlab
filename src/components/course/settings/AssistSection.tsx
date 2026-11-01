'use client';

// 과정 설정 · 보조강사
import { useCourse } from '@/lib/course/CourseStoreContext';
import { PERM_LABEL } from '@/lib/course/data';
import type { PermKey } from '@/lib/course/types';
import { PlusIcon, TrashIcon } from './icons';

export default function AssistSection() {
  const csAssist = useCourse((s) => s.csAssist);
  const openAssist = useCourse((s) => s.openAssist);
  const removeAssist = useCourse((s) => s.removeAssist);

  const assistCount = csAssist.length + '명';

  return (
    <div className="sblk">
      <h3 className="ssec">보조강사</h3>
      <section className="sc">
        <div className="shead">
          <span className="shint">{assistCount}</span>
          <button type="button" className="btn btn-sm btn-primary" onClick={openAssist}><PlusIcon /> 추가</button>
        </div>
        {csAssist.map((a) => {
          const perms = (Object.keys(PERM_LABEL) as PermKey[]).filter((k) => a.perms.indexOf(k) >= 0).map((k) => PERM_LABEL[k]);
          return (
            <div key={a.id || a.email} className="set-row" style={{ padding: '12px 20px' }}>
              <div className="av av-a" aria-hidden="true">{(a.name || '?').charAt(0)}</div>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 14 }}><strong style={{ fontWeight: 600 }}>{a.name}</strong> <span className="muted" style={{ fontSize: 13 }}>{a.email}</span></span>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {perms.map((p) => <span key={p} className="pill" style={{ height: 20, fontSize: 11 }}>{p}</span>)}
                </div>
              </div>
              <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={() => removeAssist(a)} aria-label={a.name + ' 보조강사에서 내보내기'} title="내보내기"><TrashIcon /></button>
            </div>
          );
        })}
        {csAssist.length === 0 && <p className="shint" style={{ margin: 0, padding: 20, textAlign: 'center' }}>없음</p>}
      </section>
    </div>
  );
}
