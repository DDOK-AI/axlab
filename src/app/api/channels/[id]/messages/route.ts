import { history } from '@/server/chat';
import { errorResponse, json } from '@/server/http';
import { getViewerOrNull } from '@/server/viewer';

type Ctx = { params: Promise<{ id: string }> };

// GET: 채널 기록 — 최근 본 메시지 200개와 그 댓글(시간 순). 과정 소속(DM 은 두 참여자)만.
export async function GET(_req: Request, { params }: Ctx) {
  const v = await getViewerOrNull();
  if (!v) return json({ error: 'Unauthorized' }, 401);
  const { id } = await params;
  try {
    return json({ messages: history(id, v.userId) });
  } catch (e) {
    return errorResponse(e);
  }
}
