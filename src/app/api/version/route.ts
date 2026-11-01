import { versionInfo } from '@/server/version';

// 서버 버전·터널 규약·client 최저 버전(인증 없음) — 설치 스크립트·client 가 버전을 맞출 때 쓴다.
export function GET() {
  return Response.json(versionInfo(), { headers: { 'cache-control': 'public, max-age=60' } });
}
