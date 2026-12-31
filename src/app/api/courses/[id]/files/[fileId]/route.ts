import { auditBy } from '@/server/audit';
import { PREVIEW_CSP } from '@/server/file-preview';
import { attachmentName, deleteFile, inlineName, openFile, openPreview, requireFileManager } from '@/server/files';
import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string; fileId: string }> };

// GET: 내려받기(소속 전원, 수강생은 남의 과제 제출 파일 404).
// ?preview=1: 이미지(png·jpeg·gif·webp)·텍스트(≤1MB)만 inline 으로 보인다(sandbox CSP). 그 밖(PDF·SVG·HTML 포함)은 그대로 내려받기 — PDF 는 화면이 이 응답을 받아 pdf.js 로 그린다.
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, fileId } = await params;
  try {
    if (new URL(req.url).searchParams.get('preview') === '1') {
      const p = openPreview(id, fileId, v.userId);
      if (p) {
        return new Response(p.body as BodyInit, {
          headers: {
            'content-type': p.type === 'text/plain' ? 'text/plain; charset=utf-8' : p.type,
            'content-length': String(p.size),
            'content-disposition': inlineName(p.name),
            'content-security-policy': PREVIEW_CSP,
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, no-store',
          },
        });
      }
    }
    const f = openFile(id, fileId, v.userId);
    return new Response(f.stream, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(f.size),
        'content-disposition': attachmentName(f.name),
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE: 강사·자료 권한 보조강사만. 교안 파일이면 과정 교안도 비고(판서가 있으면 ?confirmInkLoss=true 가 있어야 — 없으면 409), 이 파일을 가리키던 메시지 첨부는 비운다.
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id, fileId } = await params;
  try {
    requireFileManager(id, v.userId);
    deleteFile(id, fileId, auditBy(v, req.headers), { confirmInkLoss: new URL(req.url).searchParams.get('confirmInkLoss') === 'true' });
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
