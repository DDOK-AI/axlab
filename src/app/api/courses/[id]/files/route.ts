import { auditBy } from '@/server/audit';
import { listFiles, receiveFile, saveUpload, uploadFolderFor } from '@/server/files';
import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 과정 자료 목록(소속 전원 — 수강생은 남의 과제 제출 파일을 보지 않는다).
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json(listFiles(id, v.userId));
  } catch (e) {
    return errorResponse(e);
  }
}

// POST ?folder=data|submit|ref : multipart/form-data 의 파일 하나를 올린다(디스크로 바로 흘려 쓴다).
// 강사·자료 권한 보조강사는 아무 폴더(기본 data), 그 외 소속은 submit 만(기본 submit). 크기 상한 넘으면 413.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const folder = uploadFolderFor(id, v.userId, new URL(req.url).searchParams.get('folder'));
    const file = await receiveFile(req);
    return json({ file: await saveUpload(id, v.userId, folder, file, auditBy(v, req.headers)) }, 201);
  } catch (e) {
    return errorResponse(e);
  }
}
