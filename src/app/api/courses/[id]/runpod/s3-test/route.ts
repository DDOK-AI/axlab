import { errorResponse, json, readJson, rejectCrossOrigin } from '@/server/http';
import { testCourseS3 } from '@/server/runpod/delivery';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// POST { s3?: { endpoint, bucket, region, accessKeyId, secretAccessKey?, prefix } }: S3 연결 시험(작은 객체 PUT → GET → DELETE) — 강사만.
// s3 를 주면 화면의 저장하지 않은 값으로(빠진 칸·빈 비밀 키는 저장된 값, 형식·공개 주소 검사는 저장과 같다), 없으면 저장된 설정. 응답 result =
//   { ok: true } · { ok: false, step, code }(저장소가 S3 오류로 답함 — 코드만) · { ok: false, code: 'unreachable', message }(그 밖 모두 한 문구).
export async function POST(req: Request, { params }: Ctx) {
  const xo = rejectCrossOrigin(req);
  if (xo) return xo;
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    const body = await readJson(req);
    return Response.json({ result: await testCourseS3(v, id, body?.s3) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
