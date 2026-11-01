import { auditBy } from '@/server/audit';
import { log } from '@/server/log';
import { canOpenLab, isValidLabId, recordStaffLabOpen } from '@/server/seat-access';
import { json, rejectCrossOrigin } from '@/server/http';
import { getLabProxy } from '@/server/lab-proxy';
import { issueLabTicket, takeTicketQuota } from '@/server/lab-ticket';
import { labBasePath } from '@/server/tunnel/headers';
import { getViewerOrNull } from '@/server/viewer';

// 실습 열기(LMS 출처): 권한(canOpenLab)을 확인하고 그 자리 실습 출처의 입장 주소를 준다 — `<실습 출처>/lab/<labId>/?t=<티켓>`.
// 티켓은 60초·한 번(src/server/lab-ticket.ts). 실습 출처가 쿠키로 바꾸고 이후 요청마다 권한을 다시 본다(src/server/lab-proxy.ts).
// 401 로그인 없음 · 404 형식 · 403 열 권한 없음 · 429 사람마다 1분 30회 초과 · 503 실습 프록시 없음 또는 (LAN) 자리가 연결 안 됨
export async function POST(req: Request, ctx: { params: Promise<{ labId: string }> }) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { labId } = await ctx.params;
  if (!isValidLabId(labId)) return json({ error: 'Not found' }, 404);
  const role = canOpenLab(v.userId, labId);
  if (!role) return json({ error: 'Forbidden' }, 403);
  if (!takeTicketQuota(v.userId)) return json({ error: 'Too many requests' }, 429);
  const labs = getLabProxy();
  if (!labs) return json({ error: 'Lab proxy is not running' }, 503);
  const origin = labs.labOrigin(labId, req.headers.get('host'));
  if (!origin) return json({ error: 'Lab is offline' }, 503);
  const t = issueLabTicket({ labId, userId: v.userId, role });
  // 강사·보조강사가 교육생 실습 칸을 연 일 — 감사 기록(교육생도 학습 화면에서 본다). 같은 사람·자리 10분에 한 번
  // 기록이 실패해도(DB 오류 등) 실습 열기는 막지 않는다 — 티켓은 이미 나갔다
  if (role === 'staff') {
    try {
      recordStaffLabOpen(auditBy(v, req.headers), labId);
    } catch (err) {
      log.error('lab staff-open audit failed', { labId, err });
    }
  }
  return Response.json({ url: `${origin}${labBasePath(labId)}?t=${t}` }, { headers: { 'cache-control': 'no-store' } });
}
