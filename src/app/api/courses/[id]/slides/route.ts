import { auditBy } from '@/server/audit';
import { deleteSlideDeck, openSlideDeck, receiveFile, requireFileManager, saveSlideDeck } from '@/server/files';
import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

// ?confirmInkLoss=true: 지금 교안에 판서가 있어도 지우는 데 동의(없으면 409 + 개수 — 응답 { error, inkLoss })
const confirmed = (req: Request) => new URL(req.url).searchParams.get('confirmInkLoss') === 'true';

type Ctx = { params: Promise<{ id: string }> };

// GET: 과정 교안 PDF(소속 전원) — 학습 화면이 pdf.js 로 읽는다. PDF 로만 보낸다(inline).
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const f = openSlideDeck(id, v.userId);
    return new Response(f.stream, {
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(f.size),
        'content-disposition': 'inline',
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

// POST: 교안 PDF 올리기/바꾸기(multipart 파일 하나). 강사·자료 권한 보조강사만. PDF(%PDF-)가 아니면 400, 크면 413.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireFileManager(id, v.userId);
    const file = await receiveFile(req);
    return json(await saveSlideDeck(id, v.userId, file, auditBy(v, req.headers), { confirmInkLoss: confirmed(req) }), 201);
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 교안 지우기(파일도).
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    requireFileManager(id, v.userId);
    deleteSlideDeck(id, auditBy(v, req.headers), { confirmInkLoss: confirmed(req) });
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
