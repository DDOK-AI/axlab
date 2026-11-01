import { joinScriptResponse } from '@/server/join-script';

// 교육생 한 줄 설치(Windows PowerShell): irm http://<서버>/join.ps1 | iex — 서버 주소·버전을 박은 스크립트(src/server/join-script.ts)
export const dynamic = 'force-dynamic';
export function GET(req: Request) {
  return joinScriptResponse(req, 'ps1');
}
