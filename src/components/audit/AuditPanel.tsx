'use client';

// 감사 기록 목록 + 필터(기간·종류·사람) — 과정 설정 "감사 기록"과 /admin/audit 이 같이 쓴다(상태는 부르는 쪽).
import { AUDIT_KIND_LABEL, auditActionLabel, auditStamp, type AuditFilter, type AuditItemDto } from '@/lib/audit';

export interface AuditPanelProps {
  items: AuditItemDto[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  hasMore: boolean;
  filter: AuditFilter;
  /** 종류 select 의 동작 이름들 */
  actions: string[];
  /** 사람 select(사용자 id → 이름). 없으면 사람 필터를 숨긴다 */
  actors?: Record<string, string>;
  /** CSV 내려받기 주소(없으면 버튼 없음) */
  csvUrl?: string;
  onFilter(p: Partial<AuditFilter>): void;
  onMore(): void;
  onRetry(): void;
}

const fieldStyle = { width: 'auto', minHeight: 36, fontSize: 13 } as const;

export default function AuditPanel(p: AuditPanelProps) {
  const { items, status, filter } = p;
  const actorList = p.actors ? Object.entries(p.actors).sort((a, b) => a[1].localeCompare(b[1], 'ko')) : null;
  const empty = status === 'ready' && items.length === 0;
  return (
    <section className="sc">
      <div className="shead" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="field" type="date" aria-label="시작 날짜" value={filter.from} max={filter.to || undefined} onChange={(e) => p.onFilter({ from: e.target.value })} style={fieldStyle} />
          <span className="muted" aria-hidden="true">~</span>
          <input className="field" type="date" aria-label="끝 날짜" value={filter.to} min={filter.from || undefined} onChange={(e) => p.onFilter({ to: e.target.value })} style={fieldStyle} />
          <select className="field" aria-label="종류" value={filter.action} onChange={(e) => p.onFilter({ action: e.target.value })} style={{ ...fieldStyle, minWidth: 140 }}>
            <option value="">모든 종류</option>
            {p.actions.map((a) => <option key={a} value={a}>{auditActionLabel(a)}</option>)}
          </select>
          {actorList && (
            <select className="field" aria-label="사람" value={filter.actor} onChange={(e) => p.onFilter({ actor: e.target.value })} style={{ ...fieldStyle, minWidth: 120 }}>
              <option value="">모든 사람</option>
              {actorList.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
        </span>
        {p.csvUrl && <a className="btn btn-sm" href={p.csvUrl} download>CSV 내보내기</a>}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="ftable">
          <thead><tr><th scope="col">시각</th><th scope="col">사람</th><th scope="col">종류</th><th scope="col">내용</th><th scope="col">IP</th></tr></thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td className="mono muted" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{auditStamp(it.at)}</td>
                <td style={{ whiteSpace: 'nowrap' }}><span style={{ fontWeight: 500 }}>{it.actorLabel || '—'}</span> <span className="muted" style={{ fontSize: 12 }}>{AUDIT_KIND_LABEL[it.actorKind] ?? ''}</span></td>
                <td style={{ whiteSpace: 'nowrap' }}><span className={it.action === 'auth.login_failed' ? 'pill pill-warn' : 'pill'}>{auditActionLabel(it.action)}</span></td>
                <td>{it.summary}</td>
                <td className="mono muted" style={{ fontSize: 12 }}>{it.ip || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {empty && <p className="shint" style={{ margin: 0, padding: 20, textAlign: 'center' }}>조건에 맞는 기록이 없어요.</p>}
      {status === 'loading' && <p className="shint" role="status" style={{ margin: 0, padding: 20, textAlign: 'center' }}>불러오는 중이에요…</p>}
      {status === 'error' && (
        <p className="shint" style={{ margin: 0, padding: 20, textAlign: 'center' }}>
          기록을 불러오지 못했어요. <button type="button" className="btn btn-sm" onClick={p.onRetry}>다시 시도</button>
        </p>
      )}
      {p.hasMore && status === 'ready' && (
        <div style={{ padding: 12, textAlign: 'center' }}>
          <button type="button" className="btn btn-sm" onClick={p.onMore}>더 보기</button>
        </div>
      )}
    </section>
  );
}
