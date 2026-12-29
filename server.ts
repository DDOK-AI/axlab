// AXLAB 서버: Next + 실시간 소통(socket.io) + 실습 터널(/tunnel, WebSocket)을 같은 포트에서.
// 개발 `pnpm dev`(tsx watch), 운영 `pnpm build && pnpm start`(NODE_ENV=production).
// 바인드 HOST(기본 0.0.0.0) · PORT(기본 3000). 시작하면 교육장에서 접속할 주소(IPv4)를 출력한다.
// 실습 화면(교육생 IDE)은 자리마다 다른 출처로 서빙한다(src/server/lab-proxy.ts): 공개는 Host `<labId>.<AXLAB_LAB_DOMAIN>` 를 이 포트에서
// 가르고, LAN 은 자리가 붙어 있는 동안 AXLAB_LAB_PORT_RANGE(기본 PORT+100~PORT+999)에서 포트 하나를 같은 HOST 에 연다.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import next from 'next';
import { guardLmsCookies, MAX_HEADER_SIZE } from './src/server/cookie-guard';
import { markPeerHeaderSet, setPeerHeader } from './src/server/peer';
import { attachSocket } from './src/server/socket';
import { currentSeat, verifyToken } from './src/server/devices';
import { buildCourseFrame } from './src/server/course-frame';
import { ensureSetupCode } from './src/server/setup';
import { startSeatFeed } from './src/server/seats';
import { startAuditPruning } from './src/server/audit';
import { startRunpodActivityPoll } from './src/server/runpod/activity';
import { startRunpodReaper } from './src/server/runpod/reaper';
import { sweepMaterials } from './src/server/materials';
import { deployErrors, deployWarnings, listenErrorMessage, plaintextNotice, secureDataDir } from './src/server/startup-checks';
import { LabProxy, labModeFromEnv, routeLabHostsFirst, setLabProxy } from './src/server/lab-proxy';
import { TUNNEL_PATH } from './src/server/tunnel/protocol';
import { TunnelHub, setTunnelHub } from './src/server/tunnel/hub';
import { APP_TZ } from './src/lib/time';
import { joinCommand } from './src/lib/seats';
import { joinServerAddress } from './src/server/join-script';
import { currentLanCandidates, type LanCandidate } from './src/server/lan-address';
import { accessLogPath, flushLog, log, withRequest } from './src/server/log';
import { bootConfig, ConfigError, type BootResult } from './src/server/config';

// 앱 위치(이 파일이 있는 폴더) — 마이그레이션(drizzle/)·Next 빌드(.next)를 cwd 가 아니라 여기서 찾는다(src/server/db/index.ts).
// Next 번들 안의 코드는 자기 파일 위치를 모르므로 환경 변수로 넘긴다. 이미 정해져 있으면 그 값을 쓴다.
const appRoot = (process.env.AXLAB_APP_ROOT ||= dirname(fileURLToPath(import.meta.url)));

const dev = process.env.NODE_ENV !== 'production';
const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT) || 3000;

// LAN: client 에 알려 줄 실습 출처 호스트 — 공개 주소(http)의 호스트, 아니면 바인드 주소, 아니면 고른 LAN 주소(src/server/lan-address.ts)
function advertiseHost(lan: LanCandidate[]): string {
  try {
    const pub = process.env.AXLAB_PUBLIC_URL?.trim();
    if (pub) return new URL(pub).hostname;
  } catch {
    // 잘못된 공개 주소는 무시(시작 경고가 따로 나온다)
  }
  if (host !== '0.0.0.0' && host !== '::') return host;
  return lan[0]?.address ?? '127.0.0.1';
}

// 운영 설정 파일(axlab.yaml — src/server/config.ts): 다른 설정을 읽기 전에. 비어 있는 환경 변수만 채운다(환경 변수가 이긴다).
// 형식이 틀리면 어느 항목이 왜 틀렸는지 출력하고 시작하지 않는다.
function loadConfigOrExit(): BootResult {
  try {
    return bootConfig(process.env);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`[오류] ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

async function main() {
  const config = loadConfigOrExit();
  // 설정 오류(실습 포트 범위·실습 도메인)는 시작하지 않는다
  const labMode = labModeFromEnv(process.env, port);
  const errors = deployErrors(labMode);
  if (errors.length || 'error' in labMode) {
    for (const e of errors) console.error(`[오류] ${e}`);
    process.exit(1);
  }
  // 데이터 폴더(DB·업로드·서명 키)는 본인만 — 넓게 열려 있으면 고치거나(본인 폴더) 경고(POSIX, Windows 는 건너뜀)
  const perm = secureDataDir();
  if (perm.fixed) console.log(`[알림] ${perm.fixed}`);
  if (perm.warning) console.warn(`[경고] ${perm.warning}`);
  // 이 프로세스의 모든 요청에 x-axlab-peer 를 서버가 정한다 — clientIp 가 그 헤더를 믿어도 된다
  markPeerHeaderSet();
  // 요청 머리글 64KB 까지(쿠키 폭탄이 와도 정리 화면 — src/server/cookie-guard.ts)
  const server = createServer({ maxHeaderSize: MAX_HEADER_SIZE });
  // 교육장 주소: 기본 경로 주소 먼저, VM 브리지·VPN 은 뒤로(배너·설정 주소·수강생 한 줄·실습 출처가 같은 주소)
  const lan = host === '0.0.0.0' ? await currentLanCandidates() : [];
  const app = next({ dev, dir: appRoot, hostname: host === '0.0.0.0' ? 'localhost' : host, port, httpServer: server });
  const handle = app.getRequestHandler();
  await app.prepare();

  // 요청마다 실제 접속 주소를 x-axlab-peer 로(클라이언트가 보낸 값은 지운다) — PIN 입장 IP 한도(src/server/courses.ts clientIp)
  server.on('request', (req, res) => {
    setPeerHeader(req);
    // 요청 id(클라이언트가 보낸 값은 믿지 않는다)·접근 로그: 경로만(쿼리에 토큰이 있을 수 있다 — 경로 속 토큰도 가린다, log.ts accessLogPath), 정적 파일은 debug
    const reqId = randomUUID().slice(0, 8);
    const started = Date.now();
    res.setHeader('x-request-id', reqId);
    // 'close' 는 끝까지 보냈든 중간에 끊겼든 요청마다 한 번 — 끊긴 건 aborted 로 표시
    res.once('close', () => {
      const path = accessLogPath(req.url ?? '');
      const l = withRequest(reqId);
      (path.startsWith('/_next/') ? l.debug : l.info)('접근', { method: req.method, path, status: res.statusCode, ms: Date.now() - started, ip: req.headers['x-axlab-peer'], ...(res.writableFinished ? {} : { aborted: true }) });
    });
    // 같은 사이트 실습 화면이 심은 쿠키: 인증 쿠키 이름이 겹치면 로그아웃 상태로·지우기, 16KB 넘으면 정리 화면
    if (guardLmsCookies(req, res)) return;
    void handle(req, res);
  });
  // socket.io 는 붙을 때 기존 request 리스너를 감싼다 — 위 리스너 다음에 붙인다
  const io = attachSocket(server);
  // 실습 터널: 교육생 PC client 의 WebSocket(/tunnel). 경로로 나눈다 — socket.io(/socket.io)·Next HMR 은 각자 자기 경로만 받는다.
  // device 토큰(Authorization: Bearer)은 자리 등록(src/server/devices.ts)이 발급·검증한다. 연결 직후 지금 착석을 보낸다.
  // cfg 의 labOrigin 은 자리마다(공개: 하위 도메인, LAN: 그 자리 포트) — client 가 IDE 의 allow_origin 으로 쓴다.
  const tunnel: TunnelHub = new TunnelHub({
    authenticate: verifyToken,
    seat: (d) => currentSeat(d.deviceId),
    // 앉은 자리에 그 사람의 과정 설정(.env·실습 자료·패키지) — 착석 직후와 notifyCourseChanged 때(src/server/course-frame.ts)
    course: (s) => buildCourseFrame(s.courseId, s.userId),
    config: (d) => ({ labOrigin: labs.labOrigin(d.deviceId), ide: null }),
  });
  setTunnelHub(tunnel);
  const labs: LabProxy = new LabProxy({ hub: tunnel, mode: labMode.mode, mainPort: port, bindHost: host, advertiseHost: advertiseHost(lan) });
  setLabProxy(labs);
  // 자리 변화(착석·연결·자원 보고) → 강사 자리 대시보드 seats:update · 앉은 사람 lab:mine (src/server/seats.ts)
  const seatFeed = startSeatFeed({ hub: tunnel, labs });
  const stopAuditPruning = startAuditPruning();
  // RunPod 정리기(유휴·최대 수명·예산·예약·고아 — src/server/runpod/reaper.ts): 시작할 때 RunPod 와 DB 를 맞추고 주기로 돈다
  const stopRunpodReaper = startRunpodReaper();
  // RunPod 파드 활동 폴링(1분 — Jupyter /api/status · code-server /healthz → 유휴 정지 근거, src/server/runpod/activity.ts)
  const stopRunpodActivity = startRunpodActivityPoll();
  // 비정상 종료로 남은 실습 자료 임시 폴더·DB 가 가리키지 않는 tar.gz 정리(src/server/materials.ts)
  sweepMaterials();
  server.on('upgrade', (req, socket, head) => {
    if ((req.url ?? '').split('?')[0] === TUNNEL_PATH) void tunnel.handleUpgrade(req, socket, head);
  });
  // 공개 모드: 실습 Host 요청은 socket.io·Next·/tunnel 보다 먼저 실습 프록시로(LMS 화면·API 가 실습 출처에서 열리지 않게)
  routeLabHostsFirst(server, labs);

  // 포트를 열지 못하면 한 줄 안내 + 종료 코드 1(스택 두 번·종료 코드 0 대신)
  server.once('error', (e) => {
    const msg = listenErrorMessage(e, port);
    if (!msg) throw e;
    console.error(`\n[오류] ${msg}\n`);
    log.error('server listen failed', { code: (e as NodeJS.ErrnoException).code, port });
    void flushLog().finally(() => process.exit(1));
  });
  server.listen(port, host, () => {
    const urls = host === '0.0.0.0' ? lan.map((c) => `http://${c.address}:${port}`) : [`http://${host}:${port}`];
    console.log(`\nAXLAB ${dev ? '개발' : '운영'} 서버가 시작됐어요 — 접속 주소:`);
    if (host === '0.0.0.0') {
      // 첫째가 고른 주소(아래 설정 주소·수강생 한 줄). 교육생이 다른 망에 있으면 그 망의 주소로 바꿔 알려 주세요
      lan.forEach((c, i) => console.log(`  ${urls[i]}  (${c.iface}${c.virtual ? ' · 가상/터널' : ''}${i === 0 ? ' · 선택' : ''})`));
    } else for (const u of urls) console.log(`  ${u}`);
    console.log(`  http://localhost:${port}\n`);
    // 강사 계정이 없으면 첫 설정 코드(src/server/setup.ts) — /setup 에서 첫 강사를 만들 때 넣는다
    const code = ensureSetupCode({ quiet: true });
    // 설정 코드는 어디서 열든 필요하다. 이 PC 에서는 아래 링크가 코드 칸을 채워 준다(# 뒤는 서버로 가지 않는다).
    if (code) {
      console.log(`  ★ 첫 설정: 이 PC 브라우저에서 http://localhost:${port}/setup#code=${code}`);
      console.log(`    다른 PC·공개 주소에서 열 때는 ${urls[0] ?? `http://localhost:${port}`}/setup 에서 설정 코드 ${code} 를 넣어 주세요\n`);
    }
    // 교육생 PC 한 줄 설치(/join — src/server/join-script.ts): 공개 주소가 있으면 그것, 아니면 첫 LAN 주소
    const joinBase = joinServerAddress({ host: new URL(urls[0] ?? `http://localhost:${port}`).host });
    if (joinBase) {
      console.log('  ★ 수강생 PC 에서 한 줄 실행(관리자 권한 필요 없음):');
      console.log(`      macOS·Linux  ${joinCommand(joinBase)}`);
      console.log(`      Windows      ${joinCommand(joinBase, true)}   (PowerShell)\n`);
    }
    // 앱 시각은 늘 KST(src/lib/time.ts) — 프로세스 TZ 는 로그 시각에만 영향
    console.log(`  시각 기준: ${APP_TZ} (프로세스 TZ=${Intl.DateTimeFormat().resolvedOptions().timeZone})\n`);
    const m = labMode.mode;
    console.log(m.kind === 'public' ? `  실습 화면 출처: ${m.scheme}//<자리>.${m.domain}${m.portSuffix}\n` : `  실습 화면 포트: ${m.from}-${m.to} (자리마다 하나, 방화벽은 이 프로그램을 허용)\n`);
    // 평문 LAN: 같은 망의 누구나 엿볼 수 있다는 한 줄(https 공개 주소면 없음)
    const plain = plaintextNotice();
    if (plain) console.log(`  ! 보안: ${plain}\n`);
    // 운영 설정 파일: 위치·처음 만듦·환경 변수에 밀린 항목
    console.log(`  설정 파일: ${config.path}${config.created ? ' (방금 예시로 만들었어요 — 모든 항목이 주석 처리돼 있어요)' : ''}\n`);
    for (const k of config.overridden) console.log(`  · axlab.yaml 의 ${k.replace(' (', ' 은 환경 변수 ').replace(/\)$/, ' 가 있어 쓰지 않아요')}`);
    for (const w of [...config.warnings, ...deployWarnings()]) console.warn(`[경고] ${w}`);
  });

  const stop = () => {
    // 터널·소켓·실습 포트를 끊고 HTTP 서버도 닫는다
    seatFeed.close();
    stopAuditPruning();
    stopRunpodReaper();
    stopRunpodActivity();
    tunnel.close();
    labs.close();
    // 로그 스트림에 남은 줄을 다 쓴 뒤 끝낸다(비동기 이어 쓰기 — src/server/log.ts)
    io.close(() => void flushLog().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch((e) => {
  log.error('서버가 시작하지 못했어요', { err: e });
  void flushLog().finally(() => process.exit(1));
});
