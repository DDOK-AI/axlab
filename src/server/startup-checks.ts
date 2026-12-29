import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { dataDir } from './db';
import { labModeFromEnv } from './lab-mode';
import { setupCodeEnvUnusable } from './setup';
import { TRUST_PROXY_HEADERS } from './peer';
import { isAllowedOrigin } from './socket';

// 시작할 때 배포 설정이 서로 맞는지 본다(프록시 뒤 운영에서 흔한 빠뜨림). 경고 문장 목록 — server.ts 가 출력한다.
export function deployWarnings(): string[] {
  const env = process.env;
  const out: string[] = [];
  const raw = env.AXLAB_PUBLIC_URL?.trim();
  const trustProxy = env.AXLAB_TRUST_PROXY?.trim().toLowerCase() === 'true';
  let pub: URL | null = null;
  if (raw) {
    try {
      pub = new URL(raw);
    } catch {
      out.push(`AXLAB_PUBLIC_URL(${raw}) 이 올바른 주소가 아니에요 — 무시하고 요청 주소(http)를 씁니다`);
    }
  }
  if (pub?.protocol === 'https:' && !trustProxy) {
    out.push('AXLAB_PUBLIC_URL 이 https 인데 AXLAB_TRUST_PROXY 가 비어 있어요 — 프록시(Cloudflare·Traefik) 뒤라면 모든 접속이 프록시 IP 하나로 보여 입장·로그인 시도 제한이 반 전체를 막습니다. AXLAB_TRUST_PROXY=true 로 두세요');
  }
  if (pub?.protocol === 'https:') {
    // 실시간 소통 핸드셰이크가 공개 주소(https) 출처를 받는지 — 아니면 채팅이 연결되지 않는다
    const ok = isAllowedOrigin({ headers: { origin: pub.origin, host: pub.host } });
    if (!ok) out.push(`실시간 소통이 공개 주소 출처(${pub.origin})를 받지 않아요(http 만 허용) — 채팅이 연결되지 않습니다`);
  }
  // 신뢰할 프록시 헤더 — 정하지 않으면 cf-connecting-ip 를 먼저 믿어, Cloudflare 가 아닌 프록시 뒤에서는 위조로 IP 별 제한을 피할 수 있다
  const trustHeader = env.AXLAB_TRUST_PROXY_HEADER?.trim().toLowerCase();
  if (trustProxy && !trustHeader) {
    out.push('AXLAB_TRUST_PROXY=true 인데 AXLAB_TRUST_PROXY_HEADER 가 비어 있어요 — 어느 헤더의 IP 를 믿을지 정해 주세요(Cloudflare 가 맨 앞이면 cf-connecting-ip, 그 밖의 프록시면 x-forwarded-for). 정하지 않으면 클라이언트가 cf-connecting-ip 를 위조해 로그인·입장 시도 제한을 피할 수 있어요');
  } else if (trustHeader && !(TRUST_PROXY_HEADERS as readonly string[]).includes(trustHeader)) {
    out.push(`AXLAB_TRUST_PROXY_HEADER(${trustHeader}) 는 cf-connecting-ip 또는 x-forwarded-for 만 쓸 수 있어요 — 무시하고 예전 순서(cf-connecting-ip → x-forwarded-for)를 씁니다`);
  }
  if (trustProxy && !pub) {
    out.push('AXLAB_TRUST_PROXY=true 인데 AXLAB_PUBLIC_URL 이 비어 있어요 — 프록시 뒤 https 접속이면 AXLAB_PUBLIC_URL=https://<도메인> 을 두세요(Secure 쿠키·실시간 소통 출처)');
  }
  const labDomain = env.AXLAB_LAB_DOMAIN?.trim();
  if (pub?.protocol === 'https:' && !labDomain) {
    out.push('AXLAB_PUBLIC_URL 이 https 인데 AXLAB_LAB_DOMAIN 이 비어 있어요 — 실습 화면이 LAN 포트(AXLAB_LAB_PORT_RANGE)로 열려 프록시 뒤에서는 닿지 않습니다. 실습 전용 와일드카드 도메인(예: AXLAB_LAB_DOMAIN=lab.example.com, DNS·인증서 *.lab.example.com)을 두세요');
  }
  if (labDomain && !pub) {
    out.push('AXLAB_LAB_DOMAIN 을 두었는데 AXLAB_PUBLIC_URL 이 비어 있어요 — 실습 화면을 LMS 안에 넣을 수 없습니다(frame-ancestors 에 넣을 LMS 출처가 없음)');
  }
  // 서명 키(세션·실습 티켓·device 토큰 서명). 짧으면 추측·무차별 대입에 약하다 — 값은 출력하지 않는다
  const secret = env.AXLAB_SECRET?.trim();
  if (secret && secret.length < SECRET_MIN_LENGTH) {
    out.push(`AXLAB_SECRET 이 ${secret.length}자예요 — ${SECRET_MIN_LENGTH}자 이상의 무작위 값을 두세요(예: openssl rand -hex 32). 비워 두면 데이터 폴더에 자동으로 만들어요`);
  }
  if (setupCodeEnvUnusable()) {
    out.push('AXLAB_SETUP_CODE 에 영문·숫자가 없어 첫 설정 코드로 쓸 수 없어요 — 무시하고 시작 안내의 코드를 씁니다');
  }
  return out;
}

export const SECRET_MIN_LENGTH = 32;

// 데이터 폴더(DB·업로드·서명 키·설정 코드) 권한: POSIX 에서 그룹·다른 사용자가 접근할 수 있으면 본인 폴더는 0700 으로 고치고(fixed),
// 남의 폴더라 고칠 수 없으면 경고(warning). 없으면 0700 으로 만든다. Windows 는 POSIX 권한이 없어 건너뛴다. 시작할 때마다 server.ts 가 부른다.
export function secureDataDir(
  dir: string = dataDir(),
  opts: { platform?: NodeJS.Platform; uid?: number } = {},
): { fixed?: string; warning?: string } {
  if ((opts.platform ?? process.platform) === 'win32') return {};
  let st;
  try {
    st = statSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return {};
  }
  const loose = st.mode & 0o077;
  if (!loose) return {};
  const uid = opts.uid ?? process.getuid?.();
  const octal = (st.mode & 0o777).toString(8);
  if (uid !== undefined && st.uid === uid) {
    try {
      chmodSync(dir, 0o700);
      return { fixed: `데이터 폴더 권한을 본인만(0700)으로 고쳤어요(전에는 ${octal}): ${dir}` };
    } catch {
      // 고치지 못하면 아래 경고
    }
  }
  return { warning: `데이터 폴더(${dir})를 그룹·다른 사용자가 읽을 수 있어요(권한 ${octal}) — DB·업로드·서명 키가 들어 있어요. 폴더 주인이 chmod 700 '${dir}' 로 고치세요` };
}

// 시작하면 안 되는 설정 오류(실습 포트 범위·실습 도메인). server.ts 가 출력하고 끝낸다.
// lab: server.ts 가 한 번 계산한 결과를 넘긴다(없으면 여기서 계산)
export function deployErrors(lab: ReturnType<typeof labModeFromEnv> = labModeFromEnv(process.env)): string[] {
  return 'error' in lab ? [lab.error] : [];
}

// 평문(http) LAN 운영 안내 한 줄 — 시작 배너에. https 공개 주소(AXLAB_PUBLIC_URL)면 null.
// http 는 같은 망의 누구나 엿보고 바꿔칠 수 있다(WPA2-PSK 도 비밀번호를 아는 사람은 풀 수 있다) — 강사 세션·실습 쿠키·device 토큰·/join 스크립트.
export function plaintextNotice(env: NodeJS.ProcessEnv = process.env): string | null {
  let https = false;
  try {
    https = new URL(env.AXLAB_PUBLIC_URL?.trim() ?? '').protocol === 'https:';
  } catch {
    https = false;
  }
  if (https) return null;
  return '평문 http 예요 — 같은 Wi-Fi 의 누구나 강사 세션·실습 쿠키·자리 토큰을 엿보고 /join 스크립트를 바꿔칠 수 있어요. 믿을 수 있는(격리된) 망에서 쓰고, 가능하면 리버스 프록시 뒤 https(AXLAB_PUBLIC_URL)로 운영하세요';
}

/**
 * 서버 포트를 열지 못했을 때 사람이 읽을 한 줄(그 밖의 오류는 null — 그대로 던진다).
 * 이게 없으면 Node 스택이 두 번 찍히고 종료 코드가 0 이라 스크립트·설치 시험이 실패를 성공으로 봤다(2026-11-02 QA).
 */
export function listenErrorMessage(e: unknown, port: number): string | null {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'EADDRINUSE') return `포트 ${port} 를 다른 프로그램이 쓰고 있어요 — 그 프로그램을 끄거나 server --port 4000 처럼 다른 포트로 실행하세요`;
  if (code === 'EACCES') return `포트 ${port} 를 열 권한이 없어요 — 1024 이상의 포트(예: server --port 3000)로 실행하세요`;
  if (code === 'EADDRNOTAVAIL') return `이 PC 에 없는 주소예요(HOST) — HOST 를 비우거나 0.0.0.0 으로 실행하세요`;
  return null;
}
