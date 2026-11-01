import { auditCsv, auditQueryFrom, collectAudit } from '@/server/audit';
import { errorResponse, json } from '@/server/http';
import { kstYmd } from '@/lib/time';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET ?from&to&action&actorId : 과정 감사 기록 CSV(UTF-8 BOM·한국어 머리글·수식 주입 방지 — src/server/audit.ts auditCsv). 그 과정 강사만.
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const q = auditQueryFrom(new URL(req.url).searchParams);
    const got = collectAudit(v, { scope: 'course', courseId: id, from: q.from, to: q.to, action: q.action, actorId: q.actorId });
    const csv = auditCsv(got.items, { truncated: got.truncated });
    const name = `audit-${kstYmd(Date.now())}.csv`;
    return new Response(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${name}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
        // 상한(20,000줄)에서 잘렸으면 1 — 파일 마지막 줄에도 안내
        ...(got.truncated ? { 'x-axlab-truncated': '1' } : {}),
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
