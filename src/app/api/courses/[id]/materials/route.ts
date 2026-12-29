import { errorResponse, json, rejectCrossOrigin } from '@/server/http';
import { getMaterialsFor, materialsResponse, openMaterialsFor, receiveMaterials, removeMaterials, uploadMaterials } from '@/server/materials';
import { requireCourseRole } from '@/server/courses';
import { clientIp } from '@/server/peer';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 지금 실습 자료 정보 { materials: {version, sha256, size, fileCount, createdAt, by} | null } — 강사·보조강사.
// GET ?download=1 : materials.tar.gz 내려받기(강사·보조강사 확인용, 없으면 404).
export async function GET(req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    if (new URL(req.url).searchParams.get('download')) return materialsResponse(openMaterialsFor(v, id));
    return json({ materials: getMaterialsFor(v, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// POST: multipart/form-data 의 파일들(여러 개, 또는 .zip 하나 — 풀어서 다시 묶는다) → materials.tar.gz 로 바꾼다. 강사만.
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    // 본문을 받기 전에 권한부터(도메인 함수가 다시 본다)
    requireCourseRole(id, v.userId, ['instructor']);
    const got = await receiveMaterials(req);
    try {
      await uploadMaterials(v, id, got.sources, { ip: clientIp(req.headers) });
    } finally {
      got.cleanup();
    }
    return json({ materials: getMaterialsFor(v, id) }, 201);
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE ?version=N : 지금 실습 자료를 지운다(강사만, 없으면 404). version 을 주면 그 사이 새 버전이 올라왔을 때 409.
export async function DELETE(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const raw = new URL(req.url).searchParams.get('version');
    const version = raw === null ? undefined : Number(raw);
    if (version !== undefined && !Number.isInteger(version)) return json({ error: 'Invalid version' }, 400);
    removeMaterials(v, id, { ip: clientIp(req.headers), version });
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
