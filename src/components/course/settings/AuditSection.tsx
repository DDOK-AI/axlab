'use client';

// 과정 설정 · 감사 기록 (원본에 없음 — docs/design-notes.md "v1 과정 기능"): 이 과정에서 누가·언제·무엇을 했는지. 강사만 볼 수 있다(서버가 403).
import { useEffect } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { COURSE_AUDIT_ACTIONS } from '@/lib/audit';
import AuditPanel from '@/components/audit/AuditPanel';

export default function AuditSection() {
  const audit = useCourse((s) => s.audit);
  const filter = useCourse((s) => s.auditFilter);
  const actors = useCourse((s) => s.auditActors);
  const loadAudit = useCourse((s) => s.loadAudit);
  const setAuditFilter = useCourse((s) => s.setAuditFilter);
  const csvUrl = useCourse((s) => s.auditCsvUrl());

  // 처음 열 때 한 번 읽는다(다시 열면 최신으로)
  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  return (
    <div className="sblk">
      <h3 className="ssec">감사 기록</h3>
      <p className="shint" style={{ margin: '0 0 8px' }}>이 과정에서 누가 언제 무엇을 했는지 남아요. 기록은 고치거나 지울 수 없어요.</p>
      <AuditPanel
        items={audit.items}
        status={audit.status}
        hasMore={!!audit.next}
        filter={filter}
        actions={COURSE_AUDIT_ACTIONS}
        actors={actors}
        csvUrl={csvUrl}
        onFilter={setAuditFilter}
        onMore={() => void loadAudit(true)}
        onRetry={() => void loadAudit()}
      />
    </div>
  );
}
