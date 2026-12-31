// 과정 화면 스토어 · 감사 기록.
// - 과정 설정 "감사 기록"(강사): GET /api/courses/<id>/audit — 기간·종류·사람 필터, 50개씩 더 보기, CSV 내보내기(audit.csv 주소).
// - 학습 화면 "내 실습 칸을 연 기록"(수강생): GET /api/me/lab-opens?courseId — 강사·보조강사가 내 자리를 연 일(누가·언제).
import { api } from '@/lib/api';
import { auditQueryString, EMPTY_AUDIT_FILTER, type AuditFilter, type AuditItemDto, type LabOpenDto } from '@/lib/audit';
import type { CourseActions, CourseState } from '../store';
import type { StoreCtx } from './ctx';

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export type AuditActions = Pick<CourseActions, 'loadAudit' | 'setAuditFilter' | 'auditCsvUrl' | 'toggleLabOpens'>;

export function auditState(): Pick<CourseState, 'audit' | 'auditFilter' | 'auditActors' | 'labOpens'> {
  return {
    audit: { items: [], next: null, status: 'idle' },
    auditFilter: { ...EMPTY_AUDIT_FILTER },
    auditActors: {},
    labOpens: { open: false, status: 'idle', items: [] },
  };
}

export function auditActions(ctx: StoreCtx): AuditActions {
  const { set, get, courseUrl, opts } = ctx;
  // 필터를 바꾸는 사이 늦게 온 응답은 버린다
  let req = 0;
  return {
    loadAudit: async (more = false) => {
      const cur = get().audit;
      if (more && (!cur.next || cur.status === 'loading')) return;
      const n = ++req;
      set({ audit: { ...cur, items: more ? cur.items : [], next: more ? cur.next : null, status: 'loading' } });
      const r = await api<{ items: AuditItemDto[]; next: string | null }>('GET', courseUrl + '/audit' + auditQueryString(get().auditFilter, more ? cur.next : null));
      if (n !== req) return;
      if (!r.ok || !r.data) {
        set({ audit: { ...get().audit, status: 'error' } });
        get().showToast(r.status === 403 ? '감사 기록은 과정 강사만 볼 수 있어요' : '감사 기록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요');
        return;
      }
      // 사람 필터 목록: 한 번이라도 본 사람(필터를 바꿔도 줄지 않게)
      const actors = { ...get().auditActors };
      for (const it of r.data.items) if (it.actorUserId && !actors[it.actorUserId]) actors[it.actorUserId] = it.actorLabel;
      set({ audit: { items: (more ? get().audit.items : []).concat(r.data.items), next: r.data.next, status: 'ready' }, auditActors: actors });
    },
    setAuditFilter: (p: Partial<AuditFilter>) => {
      set({ auditFilter: { ...get().auditFilter, ...p } });
      void get().loadAudit();
    },
    auditCsvUrl: () => courseUrl + '/audit.csv' + auditQueryString(get().auditFilter),
    toggleLabOpens: async () => {
      const cur = get().labOpens;
      if (cur.open) {
        set({ labOpens: { ...cur, open: false } });
        return;
      }
      set({ labOpens: { ...cur, open: true, status: 'loading' } });
      const r = await api<{ items: LabOpenDto[] }>('GET', '/api/me/lab-opens?courseId=' + encodeURIComponent(opts.courseId || ''));
      if (!get().labOpens.open) return;
      set({ labOpens: r.ok && r.data ? { open: true, status: 'ready', items: r.data.items } : { open: true, status: 'error', items: [] } });
    },
  };
}
