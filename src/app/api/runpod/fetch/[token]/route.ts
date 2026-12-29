import { openFetch } from '@/server/runpod/delivery';

type Ctx = { params: Promise<{ token: string }> };

// RunPod 파드 전용: 실습 자료(tar.gz)·pyproject.toml·uv.lock 받기. 인증 = 주소의 서명 토큰(과정·교육생·종류·버전·만료 7일에 묶임).
// AXLAB_PUBLIC_URL 이 없거나 토큰·버전이 맞지 않으면 404 — S3 보존이 아닌 과정만 이 주소를 파드에 준다(runpod/delivery.ts).
export async function GET(_req: Request, { params }: Ctx) {
  const { token } = await params;
  return openFetch(token);
}
