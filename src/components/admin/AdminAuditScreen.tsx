'use client';

// 서버 감사 기록(/admin/audit — 원본에 없음, docs/design-notes.md "v1 과정 기능"): 과정에 속하지 않는 일(로그인·첫 설정·강사 가입 등).
// 서버 관리자만 이 화면이 열린다(페이지가 그 밖에는 404). 목록은 GET /api/admin/audit. 기록에 없는 RunPod 볼륨이 있으면 위에(AdminRunpodVolumes).
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { auditQueryString, EMPTY_AUDIT_FILTER, SERVER_AUDIT_ACTIONS, type AuditFilter, type AuditItemDto } from '@/lib/audit';
import AuditPanel from '@/components/audit/AuditPanel';
import AdminRunpodVolumes from './AdminRunpodVolumes';

type Status = 'idle' | 'loading' | 'ready' | 'error';

export default function AdminAuditScreen() {
  const [filter, setFilter] = useState<AuditFilter>(EMPTY_AUDIT_FILTER);
  const [items, setItems] = useState<AuditItemDto[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [actors, setActors] = useState<Record<string, string>>({});
  const req = useRef(0);

  type Page = { items: AuditItemDto[]; next: string | null };
  // 요청 하나(늦게 온 응답은 null — 버린다)
  const fetchPage = useCallback(async (f: AuditFilter, cursor: string | null): Promise<Page | 'error' | null> => {
    const n = ++req.current;
    const r = await api<Page>('GET', '/api/admin/audit' + auditQueryString(f, cursor));
    if (n !== req.current) return null;
    return r.ok && r.data ? r.data : 'error';
  }, []);

  const apply = useCallback((got: Page | 'error' | null, append: boolean) => {
    if (got === null) return;
    if (got === 'error') {
      setStatus('error');
      return;
    }
    setItems((prev) => (append ? prev.concat(got.items) : got.items));
    setNext(got.next);
    setActors((prev) => {
      const out = { ...prev };
      for (const it of got.items) if (it.actorUserId && !out[it.actorUserId]) out[it.actorUserId] = it.actorLabel;
      return out;
    });
    setStatus('ready');
  }, []);

  const load = (f: AuditFilter, cursor: string | null) => {
    setStatus('loading');
    if (!cursor) setItems([]);
    void fetchPage(f, cursor).then((got) => apply(got, !!cursor));
  };

  useEffect(() => {
    void fetchPage(EMPTY_AUDIT_FILTER, null).then((got) => apply(got, false));
  }, [fetchPage, apply]);

  const onFilter = (p: Partial<AuditFilter>) => {
    const f = { ...filter, ...p };
    setFilter(f);
    load(f, null);
  };

  return (
    <div className="s-main" style={{ minHeight: '100vh' }}>
      <div className="set-wrap" style={{ flexDirection: 'column', flexWrap: 'nowrap' }}>
        <div className="sblk">
          <Link href="/courses" className="shint">← 과정 목록</Link>
          <AdminRunpodVolumes />
          <h3 className="ssec">서버 감사 기록</h3>
          <p className="shint" style={{ margin: '0 0 8px' }}>로그인·첫 설정·강사 가입처럼 과정에 속하지 않는 일이 남아요. 서버 관리자만 볼 수 있어요.</p>
          <AuditPanel
            items={items}
            status={status}
            hasMore={!!next}
            filter={filter}
            actions={SERVER_AUDIT_ACTIONS}
            actors={actors}
            onFilter={onFilter}
            onMore={() => load(filter, next)}
            onRetry={() => load(filter, null)}
          />
        </div>
      </div>
    </div>
  );
}
