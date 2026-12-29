---
type: Reference
title: 보안 통제
description: 접속 IP 결정, 시도 제한, 출처 검사, 파일·소켓·실습 터널·과정 비밀값·로그 가림·감사 기록·판서·RunPod 실습 보호 등 OSS v1 의 보안 장치와 남은 위험
tags: [axlab, security, rate-limit, csrf, websocket]
timestamp: 2026-11-02
---

# 접속 IP 결정 (`src/server/peer.ts`)

| 상황 | IP 출처 |
|---|---|
| `server.ts` 로 실행, 프록시 없음(교육장 LAN) | 소켓 주소 → `x-axlab-peer` (클라이언트가 보낸 값은 지운다; server.ts 가 표식을 남겼을 때만 믿음) |
| `AXLAB_TRUST_PROXY=true` (Cloudflare 뒤) | `cf-connecting-ip`, 없으면 `x-forwarded-for` 맨 오른쪽 |
| 그 외(`next start` 직접 실행 등) | 알 수 없음('local') |

- **설정 코드는 어디서 열든 늘 필요하다**(2026-11-08). 예전의 "서버 PC localhost 면 생략"(`isLoopbackRequest`·`x-axlab-local`)은 Host·Origin 을 비브라우저가 마음대로 쓸 수 있어, `AXLAB_PUBLIC_URL`·`AXLAB_TRUST_PROXY` 없이 같은 PC 의 최소 리버스 프록시(전달 헤더 없음) 뒤에 둔 공개 서버에서 코드 없이 서버 관리자를 만들 수 있었다 — 제거. 시작 배너가 `/setup#code=…` 링크를 알려 주고 설정 화면이 칸을 채운다(`#` 뒤는 서버로 가지 않고, 칸을 채운 뒤 주소에서 지운다). 시험: 위조한 localhost Host·Origin·표시로도 코드 없이는 403(`tests/setup.test.ts`).
- **JSON 본문 상한**: `readJson` 일반 1MB, 로그인 전에 닿는 경로(`/api/setup`·`/api/consent`·`/api/devices/register`)는 16KB, Better Auth 경로는 `capRequestBody`(선언 길이가 숫자가 아니거나 크면 413, 아니어도 읽은 바이트를 세어 16KB 에서 끊음). 파일·자료 업로드는 따로 상한. 프록시를 둘 때는 본문 상한(nginx `client_max_body_size`)도 건다.

# 시도 제한

| 대상 | 한도 |
|---|---|
| PIN 입장 — (PIN, IP) | 10분 10회 실패 (IP 를 알 때만) |
| PIN 입장 — PIN 당 | 10분 50회 실패 → 그 PIN 잠금 10분 → 반복되면 30분 → 2시간(상한), 24시간 조용하면 처음부터 |
| PIN 입장 — 사용자 당(모든 PIN) | 10분 20회 실패 |
| PIN 입장 — IP 당(모든 PIN) | 10분 30회 실패 (IP 를 알 때만) |
| 로그인 `/sign-in/username`·`/sign-in/email` | IP 당 10초 10회 |
| 로그인 — 같은 아이디(계정 단위, `login-throttle.ts`) | 5회 틀리면 1분 · 8회 5분 · 12회 30분 · 20회 이상 1시간, 1시간 조용하면 처음부터. 같은 아이디는 동시에 한 건만 확인(병렬 추측 방지). 잠금 기준은 경로가 쓰는 필드(email 경로=email, username 경로=username). 저장은 비밀 키 HMAC 으로 정하는 고정 크기 해시 칸(13만 칸·약 2.5MB — 아이디마다 항목을 만들지 않아 무작위 아이디로 밀어내거나 전체를 잠글 수 없다. 우연히 칸이 겹치면 두 사람 횟수가 합쳐질 뿐) |
| 익명 로그인 `/sign-in/anonymous` | IP 당 60초 120회 (NAT 교육장 동시 입장) |
| 강사 가입 `/sign-up/email` | IP 당 10초 3회 |
| 채팅 전송 | 사용자 당 10초 10개 |

- 없는 PIN·꺼진 PIN·틀린 입장 비밀번호는 같은 403·같은 메시지이고, 없는 PIN 도 더미 해시 검증(scrypt 한 번)을 치러 **응답 시간으로도** PIN 존재 여부를 알 수 없다(예전엔 없는 PIN 이 즉시 403 — `tests/courses.test.ts`).
- Better Auth 자체 제한도 위 IP 결정 방식을 쓴다. `AXLAB_TRUST_PROXY=true` 일 때 **어느 헤더를 믿을지 `AXLAB_TRUST_PROXY_HEADER`(`cf-connecting-ip` | `x-forwarded-for`)로 하나만 정한다** — 비우면 예전 순서(cf-connecting-ip → x-forwarded-for)라 Cloudflare 가 아닌 프록시 뒤에서는 `cf-connecting-ip` 위조로 IP 별 제한을 피할 수 있다(시작 때 경고). 계정 단위 잠금은 IP 와 무관하게 위 표대로 걸린다.

# 출처(Origin) 검사

- Better Auth: 신뢰 출처 = 요청 자신의 Host + `AXLAB_PUBLIC_URL`.
- socket.io 핸드셰이크: Origin 이 없거나(브라우저 아님) 같은 출처 또는 `AXLAB_PUBLIC_URL` 일 때만 허용 — 같은 IP 다른 포트에서의 연결 가로채기 차단.
- 상태 변경 HTTP 라우트(POST/PUT/PATCH/DELETE, `/api/auth/*` 제외): 핸들러 첫머리에서 `rejectCrossOrigin(req)`(`src/server/origin-guard.ts` `assertSameOrigin`) — 같은 규칙을 소켓과 공유, 다른 출처면 403 `Cross-origin request`. 실습 화면이 LMS 와 다른 출처(같은 사이트의 다른 포트·하위 도메인)에서 서빙되므로 그쪽 스크립트의 CSRF 를 막는다. 새 변경 라우트는 반드시 호출(전수 스캔 테스트 `tests/origin-guard.test.ts`).

# 파일

- 디스크 이름은 서버 UUID, `files/` 밖으로 나가는 경로 거부. 크기 상한 `AXLAB_MAX_UPLOAD_MB`(기본 200), 스트리밍 쓰기·실패 시 부분 파일 삭제. 저장 공간 한도(`files-quota.ts`): 학습자(PIN 익명 포함)는 과정마다 사람당 합계 `AXLAB_UPLOAD_QUOTA_MB`(기본 500), 과정 전체 합계 `AXLAB_COURSE_QUOTA_MB`(기본 5120 — 스태프 업로드·교안은 이것만 셈). 남은 공간에서 흘려 쓰다 끊고, DB 에 넣기 직전 같은 트랜잭션에서 다시 확인(동시 업로드) → 413 `Storage quota exceeded`(화면 '저장 공간 한도를 넘었어요'). 풀어 둔 HTML 교안 폴더는 원본 zip 크기로만 센다. 실습 자료 묶음(`course_materials.size` — tar.gz)도 과정 합계에 센다.
- 내려받기는 항상 `attachment` + `application/octet-stream` + `nosniff`(업로드 HTML 이 앱 출처에서 실행되지 않게). 교안 PDF 만 inline, `%PDF-` 확인.
- 학습자는 다른 학습자의 제출(`submit`) 파일을 볼 수 없다. 채팅 첨부는 보낸 사람이 볼 수 있는 같은 과정 파일만.
- HTML 교안(후속 보강): `CSP: sandbox allow-scripts` + `<iframe sandbox>`(allow-same-origin 없음)로 앱 쿠키·API 접근 차단.

# 퀴즈

정답·해설은 공개 조건(`reveal`) 전 학습자에게 보내지 않는다. 채점·강제 제출은 서버. 퀴즈 관리 권한 없는 보조강사는 학습자와 같은 데이터만 받는다.

# 소켓

방 입장은 서버가 계산한 목록으로만. 과정에서 내보내면 즉시 방에서 빼고 `course:removed`. 비밀번호 초기화 시 연결 끊기.

# 실습 터널 (`src/server/tunnel/`)

교육생 PC client 가 `/tunnel` 로 연 WebSocket 하나에 실습 화면의 HTTP·WebSocket 을 싣는다(프레임 규약 `protocol.ts`, 골든 픽스처 `tests/fixtures/tunnel-frames.json`).

| 위협 | 대책 |
|---|---|
| 등록 안 된 client·폐기 토큰 | `Authorization: Bearer` 만(URL `?token=` 은 접속 로그에 남아 거부) → 주입된 `authenticate`(자리 등록 전까지 기본 전부 거부) → 401. `Origin` 이 붙은(브라우저) 연결은 403 |
| 다른 자리로 응답 주입 | 스트림 id 는 server 가 연결마다 발급, 스트림 표는 연결별. 모르는·닫힌 id 프레임은 무시하고 센다(`hub.counters.ignoredFrames`) |
| 형식 위반·방향 위반(client 가 `req`·`seat` 등) | 연결을 1002 로 닫음(`counters.protocolErrors`). 프레임 상한 1MB(넘으면 1009). 1MB 를 넘는 WebSocket 메시지는 256KB 조각으로(규약 3), 메시지 전체 32MB 까지 |
| 큰·잦은 제어 프레임으로 강사 PC 의 Node 이벤트 루프 붙잡기(1MB JSON 해석 ≈ 40ms — 등록은 인증 없이 열려 있고 미페어 자리도 터널을 연다) | 텍스트 프레임은 **해석 전에** 크기 검사: 128KB(`MAX_CONTROL_BYTES`), 앉지 않았고 열린 스트림 없는 자리는 8KB — 넘으면 1009. `stats` 는 8KB(`MAX_STATS_BYTES`, 넘으면 1009)·앉은 자리만·자리마다 5초(`STATS_MIN_INTERVAL_MS`)에 하나(다시 붙어도 이어 셈) — 사이에 온 것은 마지막 하나만 들고 있다가 간격이 차면 반영, 나머지는 버림(`counters.ignoredFrames`). 측정(M 시리즈 맥, Node 22): 프레임 하나 최악 4.3ms(128KB·키가 빽빽한 JSON, 이전 1MB 40ms), 8KB stats 0.34ms, 128KB 머리글 res 0.55ms. **남은 것**: 앉은 자리(로그인한 교육생)가 128KB 프레임을 쉬지 않고 보내면 키가 빽빽한 JSON 기준 MB 당 ~35ms 는 그대로 — 자리 이름이 대시보드에 보이고 과정에서 빼면 끊긴다. client 는 같은 상수(골든 픽스처)로 보내기 전에 막는다(넘는 res 는 브라우저에 502, 넘는 stats 는 안 보냄, GPU 8개까지) |
| LMS 세션이 교육생 PC 로 새기(쿠키는 포트를 안 가림 — LAN 모드) | `tunnel/headers.ts` 가 유일한 관문: 요청에서 `authorization`·`proxy-*`·`x-axlab-*`·`forwarded`·`x-forwarded-*`·`x-real-ip`·`x-client-ip`·`x-cluster-client-ip`·`true-client-ip`·`x-original-forwarded-for`·`cf-*` 제거, `Cookie` 에서 서버 소유 이름(`better-auth.*`·`__Secure-better-auth.*`·`__Host-*`·`__Secure-*`·`axlab_lab*`) 제거 — IDE 쿠키(`_xsrf`·`username-*`)만 넘김 |
| 교육생 IDE 가 LMS 세션·실습 쿠키를 심기·덮어쓰기 | 응답 `Set-Cookie` 중 서버 소유 이름과 **이름 없는 쿠키**(`=better-auth.session_token=X` — 브라우저가 값을 `이름=값` 으로 보냄)는 버리고, 나머지는 `Domain` 을 지워 host-only |
| IDE 쿠키가 LMS·다른 자리로 번지기(쿠키 폭탄 → LMS 431 잠김) | 남은 `Set-Cookie` 의 `Path` 를 그 실습 기준 경로(`/lab/<labId>/`) 아래로 다시 씀(이미 그 아래면 유지). 응답당 20줄, 줄당 4096 바이트까지(넘는 것은 버림) |
| 교육생 IDE 응답이 사이트·출처 전체 상태를 건드림(`Clear-Site-Data: "cookies"` 는 등록 도메인 — LAN 은 IP — 전체 쿠키를 지워 강사가 보기만 해도 LMS 로그아웃, `__Host-` 포함) | client 응답에서 `Clear-Site-Data`·`Service-Worker-Allowed`(서비스 워커 범위를 실습 경로 밖으로)·`NEL`·`Report-To`·`Reporting-Endpoints`·`Alt-Svc` 를 버림(`RESPONSE_DROP`, `tunnel/headers.ts`). 서버가 만드는 실습 출처 화면(403·404·503·입장 302)은 이 머리글을 내지 않음 |
| 응답 분할·헤더 주입 | 헤더 이름은 토큰, 값에 CR/LF/NUL 금지. 홉 단위 헤더(+`Connection` 에 적힌 이름)는 양방향 제거, WS 핸드셰이크 헤더는 구간마다 새로. 보낼 경로가 형식 밖(절대 형식 등)이면 400, 8192 초과 414 — 프레임 없이 |
| client 가 창을 무시하고 쏟아붓기(메모리) | HTTP 바디 프레임 ≤ 64KB, 스트림당 credit 안 한 양 ≤ 창(256KB)+64KB(HTTP)/+1MB(WS), 연결당 합계 ≤ 16MB — 넘으면 1002. 동시 스트림 256, 그중 WS 64(넘으면 503) |
| 같은 자리 중복 연결 | 새 연결이 이전 연결을 4000 닫힘 프레임 후 즉시 소켓 종료(진행 중 502·1011), 늦은 close 가 새 등록을 지우지 않음 |

진행 중 요청은 client 가 끊기면 502(머리를 이미 보냈으면 연결 끊기), WS 는 1011. 유휴 60초도 502(화면이 재시도). client 의 1xx 응답은 그 스트림만 502. 서버가 보내는 쪽도 창을 지킨다(브라우저 WS 메시지는 창이 없으면 대기열).

# 실습 출처 (`src/server/lab-proxy.ts`, `lab-ticket.ts`)

실습 화면(교육생 IDE = 노트북 출력, 곧 임의 스크립트)은 LMS 와 다른 출처, 그것도 **자리마다 다른 출처**에서만 서빙한다(같은 사이트는 유지 — SameSite=Lax). 공개: `https://<labId>.<AXLAB_LAB_DOMAIN>`(예 `<labId>.lab.<LMS 도메인>`, 와일드카드 DNS·인증서), LAN: 자리마다 포트(`AXLAB_LAB_PORT_RANGE`, 기본 PORT+100~PORT+999, 붙어 있고 앉아 있는 동안만). 경로는 어디서나 `/lab/<labId>/`.

| 위협 | 대책 |
|---|---|
| 실습 스크립트가 강사 쿠키로 LMS API 호출·응답 읽기 | 다른 출처라 응답을 못 읽음. 상태 변경은 Origin 검사(`rejectCrossOrigin`)로 403 — 티켓 라우트 포함. 실습 Host(공개)는 Next·socket.io·/tunnel 에 닿기 전에 실습 프록시가 가름 |
| A 자리 스크립트가 강사의 B 실습 쿠키로 B 읽기·쓰기 | 자리마다 출처가 달라 읽기 불가. 쓰기·fetch 는 실습 출처가 `Origin` ≠ 자기 출처면 403, `Sec-Fetch-Site: same-site/cross-site` 이면서 화면 이동(navigate)이 아니면 403. B 출처는 `/lab/B/` 경로만(다른 자리 경로·`..` 우회 404), 쿠키는 서명에 labId 가 묶여 다른 자리 이름으로 바꿔도 거부 |
| 남의 자리 열기·착석이 바뀐 뒤 계속 보기 | 입장 티켓은 LMS 출처 `POST /api/labs/<labId>/ticket`(세션·Origin·`canOpenLab`, 사람마다 1분 30회 — 넘으면 429)에서만. 실습 출처는 HTTP·WS 요청마다 쿠키 검증 + `canOpenLab` 을 다시 부름(캐시 없음 — 측정 owner 약 30µs, staff 약 80µs/요청) → 로그아웃·자리 이동·과정 제외 즉시 403 |
| 티켓 유출·재사용 | HMAC(서버 비밀에서 뽑은 키, 목적 `ticket` 분리)·60초·한 번(쓴 nonce 를 만료까지 메모리 — 기록 순 대기열 앞에서 만료분만 정리, 사람마다 200개까지(넘치면 그 사람의 오래된 것부터 지움 — 남을 막지 못함), 전체 5만 개 넘치면 거부). 입장 응답은 t 를 뺀 경로로 302 + `Referrer-Policy: no-referrer` — 주소창·Referer 에 남지 않음 |
| 실습 쿠키 탈취·고정 | `axlab_lab_<labId>`: HttpOnly·SameSite=Lax·Path=/lab/<labId>/·host-only·12시간·https 면 Secure, 서명(목적 `session`)에 labId·userId. 같은 이름이 여럿이면(다른 출처 스크립트가 심은 가짜) 맞는 것 하나라도 있으면 그것 — 가짜로 강사를 밀어내지 못함. 터널은 이 이름을 client 로 넘기지도, client 가 심지도 못하게 거름(`tunnel/headers.ts`) |
| 실습 화면을 남이 틀에 넣기(클릭재킹)·IDE 머리글 우회 | 실습 응답마다 `X-Frame-Options` 제거, IDE CSP 에서 `frame-ancestors` 만 빼고 우리 것(LMS 출처: `AXLAB_PUBLIC_URL`, LAN 은 `http://<연 호스트>:<PORT>`)과 `'self'`(VS Code 웹뷰가 자기 출처의 틀을 쓴다 — 실습 출처는 자리마다 달라 다른 자리는 해당 없음, 조상을 모두 검사하므로 남의 화면 안에서는 여전히 막힘)을 붙임, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`(오류 화면·리다이렉트 포함) |
| Host 위조(공개) | `<유효 labId>.<도메인>[:포트]` 가 아니면 404, 실습 도메인 밖 Host 는 본 서버. LMS 주소가 실습 도메인 아래면 시작 오류 |
| 열린 WS 가 권한 변화 뒤에도 남음 | 착석이 끝나거나 바뀌면(로그아웃·자리 이동·폐기·정리) `devices` 가 허브 `closeBrowserStreams(labId)` 로 그 자리 브라우저 WS 를 모두 1008 로 닫고 client 에 `ws-close 1008`. 과정에서 빠진 사람(보조강사 등)은 `closeLabStreamsForMember` 로 그 과정 자리들에서 그 사람 WS 만. 훅을 거치지 않는 변화는 실습 프록시가 20초마다 열린 WS 의 (자리, 사람)마다 `canOpenLab` 을 다시 봐서 닫음 |
| 페어링 안 된 익명 자리가 LAN 포트를 차지 | 포트는 붙어 있고 **앉아 있는** 자리만(허브 `onSeat`·`onPresence`). 앉으면 열고 cfg 로 알림, 착석이 끝나면 바로 닫고 cfg(labOrigin 없음). 앉은 채 연결만 떨어지면 60초 유지 |
| 입장 리다이렉트로 다른 곳 보내기 | `Location` 은 정규화한 경로, `/lab/<labId>/` 밖이면(점 세그먼트 `..//evil`) 티켓을 쓰기 전에 404 |
| LAN 포트(= 출처)가 다른 자리로 넘어감: 강사 브라우저에 남은 이전 자리의 탭·서비스 워커가 새 자리와 같은 출처가 되어 강사 실습 쿠키로 새 자리 IDE(터미널 포함)를 부름 | 포트 장부(DB `lab_ports`, `lan-ports.ts`): 포트마다 마지막 자리를 적고, 놓은 뒤 12시간(`LAN_PORT_HOLD_MS` = 실습 쿠키 수명) 동안 다른 자리에 주지 않는다. 같은 자리는 예전 포트를 먼저. 서버를 다시 켜면 쓰던 포트는 켤 때 놓은 것으로(쿠키 서명 비밀이 남으므로 장부도 남김). 범위가 다 붙잡혀 있으면 그 자리는 포트를 받지 못하고 오류 로그(범위를 넓히라는 안내) — 다른 자리 포트를 빼앗지 않음. 공개 모드는 하위 도메인이 labId 라 해당 없음 |
| 자리가 꺼짐 | 503 화면(`Retry-After: 5`, 5초마다 다시 열기). LAN 포트는 앉은 채 떨어진 뒤 60초 유지(잠깐 끊김이면 같은 화면이 이어짐) 후 닫음 |

감사 기록 `lab.staff_open`(교육생 학습 화면 "내 실습 칸을 연 기록"): 강사·보조강사가 LMS 출처에서 그 자리 **티켓을 받을 때** 남긴다(같은 사람·자리·앉은 사람 10분에 한 번). 이미 받은 실습 쿠키(12시간)가 살아 있는 동안 같은 탭을 새로 고치거나 다시 열면 새 티켓이 없으므로 **다시 기록되지 않는다** — 학습 화면·보기 모달은 열 때마다 새 티켓을 받으므로 보통의 열기는 모두 남고, 지금 보고 있는지는 아래 `lab:observed` 띠가 알린다. 기록 실패(DB 오류)는 로그만 남기고 티켓은 그대로 준다.

강사·보조강사가 보면 교육생에게 `lab:observed {labId, by}`(LMS 소켓 `user:<id>` 방) — 보는 사람마다 30초에 한 번, 다 보면(그 자리 브라우저 WS 없음 + 마지막 요청 30초 넘음, 또는 착석 바뀜) `lab:observed-end {labId, by}` 로 띠를 거둔다(20초마다 확인).

실습 iframe(학습 화면 실습 칸·자리 '보기')은 티켓으로 받은 **실습 출처** 주소만 띄우고(LMS 출처 아님) `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals"` — `allow-top-navigation` 없음(실습 스크립트가 LMS 창을 옮기지 못함). '열기'(새 탭)는 빈 탭을 먼저 열고 `opener` 를 끊은 뒤 티켓 주소로 옮긴다.
실습 출처의 403 화면은 `parent.postMessage({type:'axlab:lab-denied'}, <LMS 출처>)` 만 보낸다(대상은 frame-ancestors 의 LMS 출처, 내용은 종류뿐). 학습 화면 실습 칸은 지금 띄운 iframe 창·출처에서 온 것만 받아 새 티켓을 한 번(5분에 한 번까지) 받는다 — 교육생 노트북도 같은 알림을 보낼 수 있지만 자기 실습 칸에만 닿는다: 5분 안에 두 번 보내면 자기 실습 칸이 '다시 열기' 화면으로 내려간다(자기 화면을 스스로 닫는 것뿐 — 다른 자리·강사 화면에는 영향 없음, 강사 보기 모달은 이 알림을 듣지 않음).

자리 대시보드: `GET /api/courses/<id>/seats` 와 소켓 `seats:watch`(→ `seats:<courseId>` 방)·SSR 이 같은 함수(`seats.canViewSeats` — 과정 instructor·assistant)로 정한다. 학습자·다른 과정 강사 403, `seats:update` 는 그 방으로만(학습자도 들어 있는 `course:` 방이 아님), 과정에서 빠지면 `evictFromCourse` 가 방에서 뺀다. client 자원 보고는 알려진 숫자 필드만 범위 검사해 내보낸다(그 밖 필드·문자열 버림). client 로 넘기는 `Origin` 은 검사를 통과한 뒤 cfg 의 표준 실습 출처로 바꿔 넘긴다(IDE `allow_origin` 과 맞게).

# 쿠키 던지기 방어 (`src/server/cookie-guard.ts`)

| 위협 | 대책 |
|---|---|
| 실습 스크립트가 다른 Path·Domain 으로 LMS 인증 쿠키 이름을 심어 강사 요청에 다른 세션을 끼움(로그인 CSRF) | `server.ts` 가 Next 앞에서, `socket.ts` 가 핸드셰이크에서: `better-auth.*`·`__Secure-better-auth.*`·`__Host-better-auth.*` 이름이 두 번 이상이면 응답에 그 이름을 요청 경로의 모든 상위 경로(깊이 제한 없음 — 쿠키 Path 가 될 수 있는 1024 바이트까지, 모든 이름의 Path=/ 먼저 그다음 깊은 것부터, 끝 `/` 있고 없고) × 도메인 변형(host-only + LMS 호스트·상위 도메인, IP 는 host-only)으로 지우는 `Set-Cookie: …; Max-Age=0`. 겹친 이름이 **이 서버가 세션으로 읽는 이름**(정확한 대소문자 — `__HOST-better-auth.*`·`BETTER-AUTH.*` 같은 변형은 Better Auth 가 읽지 않으니 남이 심은 것으로 보고 모든 자리에서 지움)일 때만 이 요청은 로그아웃 상태(인증 쿠키를 Cookie 에서 지워 넘김, 소켓은 거부): http 는 `better-auth.*` 전부(진짜 자리 host-only·Path=/ 는 지우지 않음), https 는 `__Host-better-auth.*` 만 — 하위 도메인이 던질 수 있는 다른 이름이 겹쳐도 `__Host-` 세션은 그대로이고 그 이름만 모든 자리(Path=/ 포함, Secure)에서 지운다. 지우는 줄은 머리글 12KB 예산 안(`SET_COOKIE_BUDGET`). Next 가 자기 Set-Cookie 를 setHeader 로 덮어도 writeHead 때 덧붙임(writeHead 배열 꼴: 배열에 Set-Cookie 가 없으면 앱이 setHeader 로 심은 쪽에 덧붙여 앱 쿠키를 지우지 않음) |
| 쿠키 폭탄(LMS 431 잠김) | LMS·LAN 실습 서버 `maxHeaderSize` 64KB. Cookie 가 16KB 를 넘으면 Next 로 넘기지 않고 431 "쿠키 정리" 화면: LMS 소유(인증·`axlab_lab*`)가 아닌 이름을 큰 것부터 같은 경로 × 도메인 변형으로 지우고(Set-Cookie 머리글 12KB 예산 — 앞단 프록시 응답 머리글 한도 아래로), GET 이면 1초 뒤 `?axlab_cookie_reset=1` 로 한 번만 다시 열기(또 넘치면 브라우저에서 지우라는 안내) |

# 자리 등록·페어링 (`src/server/devices.ts`)

교육생 PC client 는 익명 "자리"로 등록하고(로그인 없음), 사람은 `/pair?code=` 에서 로그인해 버튼을 눌러야 그 자리에 앉는다(착석). labId = deviceId(`[a-z0-9]{20}`, 공개 식별자).

| 위협 | 대책 |
|---|---|
| 등록 남용(인증 없는 `POST /api/devices/register`) | IP 당 등록 10분 60회·페어링 안 된 자리 60개(교육장 NAT 감안). IP 를 모르면(`local`) 전체 등록 10분 300회. 한 번도 페어링 안 한 자리는 1시간 뒤 토큰 무효·정리(등록 때 기회적 정리, 열린 터널도 끊음). 페어링 안 된 자리 총 500개 — 넘치면 거부하지 않고 **가장 오래된 것을 지움**(쏟아붓기로 교육장 등록을 막지 못하게) |
| 토큰·코드 유출(DB) | device 토큰 32B 랜덤·페어 코드 모두 SHA-256 해시만 저장, 해시로 찾은 뒤 상수 시간 비교. 토큰은 등록 응답에서만(`no-store`) |
| 페어 코드 추측 | 헷갈리는 글자 없는 31자 알파벳 8자, 10분, 한 번 쓰면 끝(조건부 갱신 — 동시 사용 불가), 새 코드 발급 시 이전 코드 무효. 틀린 코드는 사용자 당 10회(10분)면 그 사용자만 429, IP 당은 200회(NAT 교육장에서 한 사람 실수로 반 전체가 막히지 않게). `/pair` 화면 미리보기 실패는 사용자 칸만 센다 |
| 남이 보낸 링크로 남의 PC 에 앉기 | `/pair` 는 보여 주기만 하고, 페어링은 버튼(`POST /api/devices/pair`, Origin 검사·로그인·과정 소속 확인)으로만. 다른 자리 정보는 보여 주지 않음 |
| 로그인 뒤 열린 리다이렉트 | `?next=` 는 `safeNextPath`(같은 출처 상대 경로, `//`·`/\`·역슬래시·제어문자·`%2f`/`%5c` 거부)만. 점 세그먼트(`/.//x`, `/%2e//x`)가 정규화로 `//x` 가 되므로 **정규화한 결과도 다시 검사** |
| 클릭재킹(같은 사이트 실습 화면이 LMS 를 틀에 넣고 클릭 유도) | 모든 LMS 응답 `Content-Security-Policy: frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN`, `/pair`·`/login` 은 `'none'` + `DENY`(`src/lib/frame-headers.ts` → `next.config.ts` headers). 교안 파일(`/api/courses/<id>/deck/…`)은 제외 — 자기 샌드박스 CSP |
| 이전 사람이 계속 열기 | 착석은 자리·사람마다 열린 것 하나(부분 유니크 인덱스). 새 페어링·로그아웃(Better Auth `/sign-out` before 훅)·과정 제외(`removeMember`)·비밀번호 초기화(`resetLearnerPassword`, admin `/admin/set-user-password` 성공 시 after 훅)·자리 폐기(client `leave` 또는 과정 강사·보조강사의 대시보드 '자리 폐기' — 그 과정에 앉은 자리만, 토큰 무효 → 터널 4001, 교육생은 다시 join·페어링)가 착석을 끝내고 허브로 `seat:null` 통지. `canOpenLab` 은 열린 착석만 본다(owner = 앉은 사람, staff = 그 착석 과정의 instructor·assistant) |
| 폐기된 자리 | `revokeDevice`: 토큰·코드 무효, 착석 종료, 열린 터널을 4001(revoked)로 끊음 |

# 교육생 PC client (`cli/python/src/axlab/client/`)

| 위협 | 대책 |
|---|---|
| device 토큰 유출 | 토큰은 `~/.axlab/client.json`(0600, 폴더 0700, 원자적 쓰기)과 터널 업그레이드·client API 의 `Authorization: Bearer` 에만. URL·화면·로그에 없음(`ClientConfig` repr 에서도 가림, websockets·aiohttp 로거는 늘 WARNING — DEBUG 에 머리글이 찍히므로). 업그레이드·API 모두 **리다이렉트를 따라가지 않고 프록시도 쓰지 않음**(다른 호스트로 토큰이 가지 않게 — 직접 연결) |
| 교육생 PC 에 들어오는 포트 | client 는 아무 포트도 열지 않는다 — server 로 나가는 WebSocket 하나 + 127.0.0.1 IDE 로 가는 연결만(테스트가 LISTEN 소켓 없음을 확인) |
| 악성·고장 server 프레임 | 골든 픽스처와 같은 검증(정규식은 전체 일치 — 끝 줄바꿈 거부) + 중복 키·NaN·Infinity·bool 정수 거부. 창을 넘겨 보내면 1002. 모르는 스트림 id 는 무시, 동시 스트림 상한(256·WS 64)을 넘으면 503 |
| 같은 토큰을 두 PC 가 씀 | 4000(교체)이 사이에 다른 닫힘 없이 5번 이어지면 멈추고 "다른 PC 가 이 자리의 토큰으로 연결" 안내 |
| 로컬 IDE 응답 한 줄이 터널을 죽임 | server 검증을 못 넘는 응답 머리글(제어 문자 등)은 보내기 전에 버림 |
| 공용 PC 의 IDE 쿠키 | 로컬 프록시는 쿠키를 저장하지 않음(DummyCookieJar) — IDE 쿠키는 브라우저만 갖는다 |
| 폐기 후 계속 붙기 | 4001·업그레이드 401 이면 멈추고 `client.json` 을 지움. 한 번도 앉지 않은 자리의 1시간 만료(401 또는 4001 `expired`)만 **한 번** 다시 등록 |
| 이 PC 의 다른 웹 페이지(DNS 리바인딩 포함)가 IDE 사용 | POSIX 에서는 세 IDE 모두 **IDE 의 HTTP 서버가 TCP 포트를 열지 않는다** — 0700 비밀 폴더 안 Unix 소켓(Jupyter `ServerApp.sock`·serve-web `--socket-path`·code-server `--socket`), 브라우저는 Unix 소켓에 못 닿는다(소켓 경로가 sun_path 한도를 넘을 만큼 TMPDIR 이 길면 비밀 폴더를 `/tmp` 아래 짧은 0700 폴더로). Jupyter 커널은 여전히 127.0.0.1 의 ZMQ 포트를 쓴다 — 연결 파일의 HMAC 키로 서명된 메시지만 받는다(브라우저는 ZMQ 를 못 말한다). 그 위에 Jupyter 토큰 필수(0600 설정 파일), serve-web `--connection-token-file`(0600 — 명령줄에 없음), code-server 는 `--auth none` + `--config <비밀 폴더>/config.yaml`(사용자 설정이 bind-addr·auth 를 못 더함). 뜬 뒤 IDE 트리에 TCP 수신 소켓이 하나라도 있으면 끄고 멈춤(실패 시 닫힘). Windows 는 127.0.0.1 TCP + 토큰, 그 포트를 듣는 프로세스가 IDE 트리인지 확인(빈 포트 경합 거부)하고 127.0.0.1 밖 수신이면 멈춤. `allow_remote_access` 는 토큰 필수와 함께만(Host 가 실습 출처라서) |
| IDE 토큰이 브라우저로(실습 화면 스크립트가 읽기) | 토큰은 로컬 프록시가 요청마다 붙인다(Jupyter `Authorization`, VS Code 쿠키 `vscode-tkn` — 브라우저가 보낸 같은 이름은 버림). JupyterLab 이 HTML 에 넣는 토큰은 `page_config_hook` 으로 비움. 응답 머리글에 토큰이 있으면 그 줄, 주입한 쿠키 이름의 Set-Cookie 는 버림. 압축 안 된 바디에 토큰이 나오면 그 응답을 끊음(토큰 길이-1 만큼 늦게 보내 조각도 안 나감). 압축 바디는 보지 못함 — 1차 방어는 IDE 가 넣지 않게 하는 것 |
| Jupyter 의 Origin·XSRF 검사가 꺼짐 | 머리글 토큰 인증이면 Jupyter 는 Origin·XSRF 검사를 건너뛴다(비브라우저로 봄). 그래서 CSRF 경계는 실습 프록시(server, Origin·Sec-Fetch 검사)이고, client 도 Origin 이 cfg 의 실습 출처와 다르면 IDE 로 넘기지 않고 403(HTTP·WS) |
| 공용 PC 교대: 앞사람 파일이 다음 사람 IDE 에 | 사람마다 폴더(`~/axlab/<courseSlug>/<userSlug>/`, server slug 형식만 받음 — 경로 넘어가기 불가, 0700, 과정·사람 단계 링크 거부). 착석이 바뀌면 앞 IDE 트리를 다 끈 뒤 새 사람 폴더를 루트로 다시 띄움(둘이 함께 뜨지 않음 — 직렬 전환), 바뀐 순간부터 앞 IDE 로는 요청을 보내지 않음(503). Jupyter 설정·열린 탭 목록, code-server 설정은 사람 폴더 안 |
| IDE 가 고아로 남음 | 경비(`ide_guard`)가 IDE 를 자식으로 둠: client 가 끝나면(Ctrl+C·TERM·HUP·leave·폐기·SIGKILL 까지) stdin 파이프가 닫혀 경비가 IDE 트리(커널 포함)를 끈다. IDE 가 갑자기 죽어 커널이 고아가 돼도 경비가 1초마다 적어 둔 자손을 끈다(Linux 는 PR_SET_CHILD_SUBREAPER 도 — 경비 밑으로 온 고아가 끝나면 좀비를 거둔다). 정상 종료는 client 가 직접 트리 끄기. client 가 SIGKILL 로 죽어도 경비가 IDE 트리를 끈 뒤 **비밀 폴더(토큰·설정)를 지운다**(`--cleanup`, 이름이 `axlab-` 인 폴더만) |
| 자식 프로세스로 비밀 상속 | 자식 환경 변수는 허용 목록만: `PATH`·`HOME`·`USER`·`LOGNAME`·`SHELL`·`LANG`·`LC_*`·`TERM`·`TMPDIR`·`TEMP`·`TMP`·`TZ`(Windows 는 `SystemRoot`·`ComSpec`·`PATHEXT`·`USERPROFILE`·`APPDATA`·`LOCALAPPDATA` 등 시스템 변수) + 어댑터가 정한 것(Windows 는 `PROCESSOR_ARCHITECTURE`·`PROCESSOR_ARCHITEW6432`·`NUMBER_OF_PROCESSORS`·`ProgramW6432`·`CommonProgramFiles*`·`ALLUSERSPROFILE`·`PUBLIC`·`COMPUTERNAME`·`OS` 도). 그래서 `HTTP(S)_PROXY`·CA 번들·`SSH_AUTH_SOCK`·conda 변수도 기본으로는 IDE 로 가지 않는다 — 사내 인증서·프록시가 필요하면 교육생이 `--pass-env NAME`(여러 번, 이름만 — 값은 그 PC 환경에서)으로 직접 고른다. 넘긴 값은 커널·터미널(그 사람의 코드)이 읽으므로 비밀은 넘기지 않는다. 어댑터가 정한 변수는 덮지 못한다. 시작 실패 시 보여 주는 IDE 로그에서 `token=`·`tkn=` 값 가림 |
| 사람별 IDE 상태 | `IPYTHONDIR`(커널 기록·시작 스크립트)·`HISTFILE`(터미널)·JupyterLab 설정/작업 공간·`JUPYTER_DATA_DIR`(커널 목록은 이 폴더의 `kernels` 하나 + 함께 설치된 python3 — PC 주인의 전역 커널은 안 보임)·VS Code `--server-data-dir`(확장·설정)·code-server `--user-data-dir`/`--extensions-dir` 를 사람 폴더 `.axlab/` 안에. VS Code 서버 바이너리(`~/.vscode/cli`)만 공유 |

# 한 줄 설치·공급망 (`src/server/join-script.ts`, `cli/python/src/axlab/server/`)

- 수강생 스크립트(`/join` sh·`/join.ps1` PowerShell)는 인증 없이 내려준다 — 비밀이 없다(서버 주소·버전·고정 목록뿐). 서버 주소는 `AXLAB_PUBLIC_URL`(올바를 때) 아니면 요청 Host. **Host 는 공격자가 고를 수 있으므로** 호스트 이름·IPv4 + 포트(1~65535, 앞자리 0 없음) 모양만 받고 그 밖(따옴표·`$`·백틱·공백·줄바꿈·`;`·`|`·`@`·`/`·IPv6 괄호 등)은 400 — 응답에 그 값을 되돌리지 않는다. 박을 때도 작은따옴표 문자열(sh·PowerShell 모두 안에서 해석 없음)에만, 박기 직전 `^https?://[a-z0-9.-]+(:포트)?$` 재확인. 고정 목록 줄은 `이름==버전[ ; 환경 표시]` 허용 문자만(heredoc·here-string 끝 표시가 끼지 않게). `text/plain; charset=utf-8`·`no-store`·`nosniff`. 시험: 적대적 Host 25종 → 400, 생성 스크립트를 실제 sh 로 돌려 가짜 uvx 가 받은 인자 확인.
- 스크립트를 내려받는 길(LAN http)은 평문이라 같은 망의 공격자가 바꿔치기할 수 있다 — 강사 PC 에서 http 로 서빙하는 한 남는 위험(수용, 공개 운영은 https `AXLAB_PUBLIC_URL`). 평문 LAN 의 나머지 위험은 아래 "남은 위험".
- `AXLAB_IDE`(교육생 PC 환경 변수, `jupyter`·`vscode`·`code-server` 만 — 그 밖은 멈춤)로 IDE 를 고른다: 같은 고정 설치에 `--ide` 만 더한다(문서의 VS Code·code-server 명령이 고정 설치를 건너뛰지 않게).
- 버전 고정: 수강생은 `axlab[client]==<서버 버전>` + `--constraints`(uv.lock 의 client extra 전체 — uvx 는 uv.lock 을 읽지 않는다), uv 는 공식 설치 프로그램의 고정 버전 URL(`astral.sh/uv/<버전>/install.*`) — PATH 의 uv 가 하한(`UV_MIN_VERSION`)보다 오래되면 쓰지 않고 고정 버전을 설치. Python 은 `>=3.11,<3.15`(고정 목록의 휠이 있는 범위 — 새 Python 의 소스 빌드로 빠지지 않게). 강사 `axlab[server]` 는 전이 의존성이 없는 두 패키지(`axlab-server`·`nodejs-wheel-binaries`)를 정확한 버전으로. 강사 한 줄의 uv 설치 프로그램은 버전 없는 공식 URL(사용자 지정 문구).
- `AXLAB_CLIENT_SPEC` 은 교육생 PC 의 자기 환경 변수일 때만 효과가 있다(개발 전용 — 서버가 바꿀 수 없음).
- 번들에 빌드 PC 경로(사용자 이름)를 남기지 않는다(`required-server-files.json` 상대 경로, 남으면 빌드 실패).
- 데이터 폴더(`AXLAB_DATA_DIR`): 새로 만들면 0700. 시작할 때마다(서버 `startup-checks.ts secureDataDir`·실행기 `prepare_data_dir`) POSIX 에서 그룹·다른 사용자 권한이 있으면 본인 폴더는 0700 으로 고치고, 남의 폴더면 시작 경고(Windows 는 건너뜀).
- `AXLAB_SECRET` 을 두었는데 32자보다 짧으면 시작 경고(값은 출력하지 않음). 비우면 데이터 폴더 `secret`(0600, 무작위 32바이트).
- 서버 실행기: Node 런타임이 없으면 안내 후 종료. Node 는 고정 버전 wheel(시스템 Node·PATH 무관), POSIX 는 exec 로 Node 가 프로세스를 이어받는다(신호가 서버에 바로).

# 가입 동의·운영 설정 (`src/server/consent.ts`, `src/server/config.ts`)

- 동의는 화면이 아니라 서버가 강제한다(첫 설정·이메일 가입 본문, 외부 로그인 새 계정은 서명 쿠키). 동의 기록 칸은 요청으로 쓸 수 없다.
- 동의 쿠키: `base64url(JSON{at,약관,처리방침,나이,판}).HMAC-SHA256`(서버 비밀 → `axlab-consent-v1` 로 뽑은 키), 상수 시간 비교, 10분·미래 1분 넘게 앞선 시각 거부, 지금 설정과 문서가 다르면 거부. 비밀은 담지 않는다. `/api/consent` 는 상태 변경 라우트 Origin 검사(`rejectCrossOrigin`).
- `axlab.yaml`: 모르는 항목·형식 오류는 시작 거부(설정이 조용히 빠지지 않게), CORE 스키마만(임의 타입 태그 없음), 처음 만드는 예시는 0600·`wx`(있으면 덮지 않음), 비밀이 든 파일을 남이 읽을 수 있으면 경고. 운영자 정보는 공개 표시용 — 로그인 화면에 그대로 나온다.

# 과정 비밀값 (`src/server/secrets.ts`, `course-env.ts`)

- 환경 변수 값·OpenRouter 관리 키·학습자 키는 디스크에 암호문만: 서버 비밀(`AXLAB_SECRET` 또는 데이터 폴더 `secret` — 세션과 같은 출처)에서 HKDF-SHA256(info `axlab:course-secrets:v1`) 32바이트, AES-256-GCM, 값마다 무작위 12바이트 nonce, AAD `<courseId>:<kind>:<name>`(다른 과정·칸으로 옮겨 붙이면 안 풀림). 형식 `v1:<b64 nonce>:<b64 암호문+태그>`(정확히 세 조각).
- 풀기 실패(서버 비밀 교체·변조·형식 틀림)는 null — 서버는 죽지 않고, 목록에 `hasValue: false`(화면 '값을 다시 입력해 주세요'), 그 이름의 keep 저장은 400.
- 환경 변수: 목록(이름·값 있음)은 강사·보조강사(화면은 강사에게만 — 보조강사에게는 탭을 숨김), 값 보기(`GET …/env?reveal=1`, `no-store`)와 저장은 강사만. 저장 응답에도 값 없음. 감사 `course.env_saved`·`course.env_revealed`(값 보기) 의 meta 는 이름 목록만. 이름 `^[A-Z_][A-Z0-9_]{0,63}$`·예약 이름(`PATH`·`HOME`·`TERM`·`TZ`·`VIRTUAL_ENV`·`NODE_OPTIONS`·`IPYTHONDIR`·Windows 시스템 이름… ·`OPENROUTER_API_KEY` — client 차단 목록과 같음, `tests/fixtures/reserved-env.json`, 접두사 `AXLAB_`·`UV_`·`PIP_`·`PYTHON`·`LD_`·`DYLD_`·`JUPYTER_`·`CONDA_`·`LC_` — 패키지 주소 바꾸기·인터프리터 시작 코드·라이브러리 주입 막기, OpenAI 호환 옵션이 켜져 있으면 `OPENAI_*`)·50개·값 4KB·합계 64KB(course 프레임 상한 안).
- 실습 패키지 직접 추가: PEP 508 이름·extras·버전 지정자만(URL·`git+`·로컬 경로·압축/휠 파일 이름(`.whl`·`.zip`·`.tar.*`·`.tgz` — uv 가 로컬 파일로 읽음)·`-e`·`--index-url` 같은 옵션 줄·환경 표식 거부, 200자·50줄), `ipykernel` 은 직접 추가 불가(늘 7.4.0) — client 의 `uv pip install` 인자로 옵션·주소가 끼지 않게. **client 도 같은 문법을 한 번 더 건다**(`practice_env.py _bad_requirement` — 서버를 믿지 않는다: 평문 LAN 에서 터널 프레임을 바꿔치기해도 주소·경로·표식·압축 이름 사양은 설치하지 않고 그 줄을 밝히며 실패, 묶음의 `ipykernel==…` 고정 줄은 허용).

# 로그 가림 (`src/server/log.ts`, client `log.py`)

- 서버 운영 로그의 출구는 `log.ts` 하나(JSON 한 줄, `logs/axlab.log` 회전). 필드는 **키 이름**을 낱말로 쪼개 본다 — `password`·`secret`·`authorization`·`cookie`·`credential(s)`·`bearer`·`jwt`·`otp`·`pin`, `token`(단 `tokenCount`·`tokenLimit` 등은 남김), `sessionToken`·`sessionId`, `apiKey`·`privateKey`, 끝 낱말이 `key`·`code`(허용 목록 `statusCode`·`exitCode`·`sortKey` 등 제외)면 값 전체를 `[가림]`.
- 키 이름이 평범해도 **값 모양**을 가린다: `password=…`·`token=…` 조각(이름은 남김), `sk-…`(OpenAI·OpenRouter·Anthropic), `glpat-…`, `Bearer …`, 설정 코드 `XXXX-XXXX`(앞뒤가 하이픈·영숫자에 붙지 않을 때만 — UUID 조각 보호), 64자 hex. 감사 기록 식별자 칸은 `redactId`(설정 코드 규칙 제외).
- 접근 로그는 경로만(쿼리 — `?code=`·티켓 — 를 남기지 않음), 요청 id 는 서버가 만든다(클라이언트 값 무시). OpenRouter 호출의 키는 머리글·본문에만 있고 오류 문구·로그에 넣지 않는다. 과정 env 를 담는 course 프레임은 로그에 크기만.
- client 로그(`~/axlab/.logs/client.log`, 0600)는 값 모양 + `register_secret` 으로 등록한 값(device 토큰·course env 값)을 가린다.

# 감사 기록 (`src/server/audit.ts`)

- 쓰기 전용 — 고치기·지우기 API 가 없고 보관 기간(`audit.retention_days`, 기본 365일)이 지난 것만 서버가 지운다. 설정 변경은 바뀐 칸 이름만(값 없음), 환경 변수는 이름 목록만, meta 4KB 상한·비밀값 가림. 로그인 실패는 입력한 아이디를 남기지 않는다(있는 계정이면 그 계정, 아니면 '알 수 없는 사용자'). 열람 범위·기록하는 일은 `auth-and-access.md` "감사 기록".

# 판서 (`src/server/ink.ts`, 소켓 `ink:*`)

- 쓰기는 소켓으로만(HTTP 는 읽기). 공유 판서 쓰기는 `canWriteSharedInk`(강사·`files`/`notice` 보조강사), 개인 필기는 본인 행만 조회·수정(SQL 에 소유자 조건). 학습자는 교안 기능이 꺼지면 403·방에서 빠짐.
- 서버가 획 스키마를 검증한 새 객체만 저장(모르는 키 버림, 좌표 0..1 + 허용 오차, 텍스트 500자, 쪽 0..9999, aspect 0.2..5), 획 직렬화 64KB(소켓 버퍼 80KB — 넘는 획은 연결을 끊지 않고 400), 쪽·층마다 2,000획, 과정 안 개인 필기 사람마다 20MB·공유 판서 50MB(넘으면 413).
- 사람마다 1초 창: 응답 있는 판서 이벤트 40개, 진행 중 획 `ink:live` 30개(따로 셈 — 넘치면 버리거나 429). 진행 중 획은 공유 판서 작성자만 보내고 서버가 지금 교안 id 를 붙여 방송한다.
- 교안을 바꾸거나 지우면 그 교안의 판서(공유·개인)를 함께 지우고, 과정에서 빠진 사람의 개인 필기를 지운다.

# RunPod 실습 (`src/server/runpod/`)

- **RunPod 키**: 과정 관리 키(`course_keys` provider `runpod`)로 `GET /v2/account` 확인 뒤에만 저장, AES-256-GCM 암호문(AAD `<courseId>:runpod:management`), 화면엔 끝 4자리. 저장·삭제는 강사만, 상태 보기는 보조강사도. 모든 RunPod 호출은 `Authorization: Bearer` 머리글 — URL(`?api_key=`)에 넣지 않는다(참고본 방식을 옮기지 않음). 오류 문구·로그·감사 meta 에 키가 없다(가림 시험).
- **S3 자격증명**: 비밀 키는 같은 방식으로 암호화(끝 4자리만 보임), 파드에는 **presigned URL 만**(SigV4 쿼리 서명, 7일, 교육생 스냅샷 키 하나의 GET·PUT, 공유 자료는 내용 주소 키 GET). 서버가 직접 S3 에 보내는 요청(연결 시험·자료 올리기)은 SSRF 검사 — https 만, 이름을 풀어 내부·사설·메타데이터 주소면 거부, 검사한 주소로 연결 고정, 리다이렉트 안 따라감(`AXLAB_S3_ALLOW_PRIVATE=true` 는 시험 전용).
- **공개 주소 전달**(`GET /api/runpod/fetch/<token>`): HMAC 토큰(서버 비밀에서 뽑은 키) — 과정·교육생·종류·자료 버전·만료 7일을 묶고 상수 시간 비교, 변조·만료·다른 버전은 거부. `AXLAB_PUBLIC_URL` 이 공개 https(사설 IP·localhost·`.local`/`.lan`/`.internal` 아님)일 때만.
- **파드 주소 접근**(사용자 결정 2026-11-02 — 파드에 토큰·비밀번호 없음): 주소는 `GET …/runpod/me`(본인)와 `GET …/runpod/seat/<userId>`(강사·보조강사 — 보조강사는 교육생 것만, 감사 `lab.staff_open` 같은 사람·파드 10분에 한 번)로만 내준다. staff 목록(`…/pods`)에는 주소가 없고, 학습자 응답에는 비용·비밀이 없다. 주소가 새면 막을 장치가 없다 — 아래 "남은 위험".
- **파드 env**: 과정 환경 변수(이미지 예약 이름 `WS_*`·`JUPYTER_*`·`LMS_*`·`PASSWORD`·`HASHED_PASSWORD`·`CS_TRUSTED_ORIGINS`·`RUNPOD_*` 는 과정 env 로 저장 거부 — 서버·화면 공유 목록) → 학습자 키 → `WS_*` → `LMS_ORIGIN`·`CS_TRUSTED_ORIGINS`(시스템 값이 늘 이김). 출처는 `AXLAB_PUBLIC_URL` 또는 같은 출처 검사를 통과한 요청 Origin 을 `^https?://host(:port)$` 형식으로 다시 검사(경로·와일드카드 거부) — 이미지 CSP `frame-ancestors` 가 이 출처 하나만 허용.
- **실습 칸 iframe**: 파드 주소 그대로, sandbox `allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals`(다른 사이트 `*.proxy.runpod.net` 이라 AXLAB 출처에 닿지 않는다).
- **pyproject 올리기**: 256KB·UTF-8·`[project]` 필수, uv 소스의 path·git·직접 참조(`file:`·`git+`)·`constraint-dependencies`·`override-dependencies` 거부(파드에 임의 저장소를 끌어오거나 이미지 torch 고정을 깨지 않게).
- **비용**: 유휴·최대 수명·예산·동시 수 정리기는 서버와 함께 돌고, RunPod 호출이 실패하면 행을 지우지 않고 다시 시도(파드를 잃지 않음). 시작 때·10분마다 이름 접두사 `axlab-<서버 id>-` 로 고아를 찾아 지운다.
- **로그**: 파드 주소·쿼리·서명 URL 은 로그에 넣지 않는다(활동 폴링 실패는 행 id·종류만). 볼륨·키 이름은 id 해시(`axlab-<서버 id>-vol-<해시 12>`, OpenRouter `axlab-<과정 해시 8>-<사람 해시 8>`) — 사람 이름을 외부 서비스로 보내지 않는다.

# 남은 위험 (수용)

- **RunPod 파드에는 인증이 없다(사용자 수락 2026-11-02).** 파드 주소(`https://<podId>-<포트>.proxy.runpod.net`)를 아는 사람은 누구나 그 Jupyter·VS Code·터미널을 쓰고 파드 env 를 읽는다 — 과정 환경 변수 전부, 그 교육생의 OpenRouter 학습자 키, S3 보존이면 그 교육생 스냅샷 PUT 주소(7일 — 스냅샷을 덮어쓸 수 있음). 주소는 화면 공유·스크린샷·브라우저 기록으로 샐 수 있다. 완화: 과정 env 에 운영 비밀을 넣지 말라는 설정 화면 안내, 학습자 키 한도·회수(과정에서 빼면 자동 회수), 파드는 정지·유휴·최대 수명·명단 빼기 때 삭제(주소도 사라짐), presigned 주소는 그 교육생 키 하나만. 파드 id 는 RunPod 이 정하는 14자 무작위라 추측은 어렵다(**추정** — RunPod 문서로 확인하지 않음).

- **평문 LAN(http — 기본 LAN 모드)은 같은 망의 모두를 믿는다.** 교실 Wi-Fi(WPA2-PSK 는 비밀번호를 아는 사람이 핸드셰이크를 잡으면 풀 수 있고, 열린 Wi-Fi 는 더 나쁨)에서 같은 반 누구나 수동으로 엿볼 수 있는 것: 강사의 `better-auth.session_token`(강사 계정 전체), 실습 쿠키(12시간 — 강사는 본 자리마다 IDE·터미널), device 토큰(`/tunnel` 의 `Authorization: Bearer` — 자리를 사칭해 옆 사람 IDE 를 가로챔), 그리고 `/join` 스크립트 바꿔치기. 코드 결함이 아니라 LAN 에서 http 를 쓰기로 한 설계의 결과다. 완화: 믿을 수 있는(격리된) 망에서 쓰고, 민감한 수업은 리버스 프록시 뒤 https(`AXLAB_PUBLIC_URL` + `AXLAB_LAB_DOMAIN`). 서버 배너가 https 공개 주소가 없으면 이 사실을 한 줄로 알린다(`startup-checks.ts plaintextNotice`), README·운영 문서에도.
- `AXLAB_TRUST_PROXY=true` 인데 프록시를 거치지 않고(또는 들어온 헤더를 지우지 않는 프록시를 거쳐) 서버에 닿을 수 있으면, 그 망의 사용자는 `cf-connecting-ip`·`x-forwarded-for` 위조로 IP 시도 제한을 피할 수 있다. 서버 포트는 프록시에서만 닿게 하고, 프록시는 바깥에서 들어온 해당 헤더를 지운다.
- 가입 나이 확인은 자기 신고다. 강사가 만든 명단 계정·PIN 익명은 동의 칸이 없다(강사 책임 — `auth-and-access.md` "가입 동의").
- 익명 재로그인으로 사용자 당 PIN 한도를 일부 피할 수 있다(PIN 당·IP 당 한도로 묶임).
- PIN 당 한도로 특정 PIN 을 일부러 잠글 수 있다 — PIN 재발급으로 해소.
- 같은 사이트 쿠키 던지기(남은 부분): 실습 화면은 LMS 와 같은 사이트로 둔다(실습 쿠키 SameSite=Lax 가 LMS iframe 안에서 실리게 — 다른 등록 도메인은 SameSite=None; Partitioned 가 필요해 지원하지 않음). 실습 화면 스크립트는 `document.cookie` 로 LMS 에 가는 쿠키를 심을 수 있다(LAN: 같은 IP 다른 포트 — 쿠키는 포트를 안 가림, 공개: 하위 도메인이 `Domain=<상위>`).
  - 공개 https: LMS 인증 쿠키가 `__Host-better-auth.*`(Domain·Path≠/ 금지, Secure) — 하위 도메인이 같은 이름을 심을 수 없다.
  - 모든 모드: 세션 쿠키 이름이 Cookie 에 두 번 이상 오면 그 요청은 로그아웃 상태로 처리하고 끼워 넣은 자리를 지운다(https 는 `__Host-` 이름만 세션 — 다른 이름의 겹침은 지우기만, 아래 "쿠키 던지기 방어").
  - **LAN(http)에서 남는 것**: `__Host-` 를 쓸 수 없다. 같은 이름·host-only·Path=/ 로 **덮어쓰기**(세션 바꿔치기 — 학생 세션으로 강사 화면이 바뀜)는 겹침이 아니라 구분할 수 없고, 쿠키 통 넘침(도메인당 약 180개)으로 진짜 쿠키가 밀려나 로그아웃될 수 있다. 완화: 사이드바에 지금 로그인한 이름이 늘 보인다(메뉴를 접어도 아바타 툴팁).
- 실습 출처로의 다른 출처 GET 화면 이동(새 창·링크)은 받는다(쿠키 SameSite=Lax) — 결과는 읽을 수 없고, IDE 의 GET 은 상태를 바꾸지 않는다고 본다.
- **공용 PC(같은 OS 계정)에는 사람 사이 보안 경계가 없다 — 진짜 경계는 OS 계정을 나누는 것뿐이다.** client 의 사람별 폴더·IDE 재시작·사람별 IDE 상태는 "다음 사람 화면에 앞사람 것이 보이지 않게"까지만 한다. 같은 계정이므로 한 사람이:
  - 앞사람 폴더를 읽는다(커널·터미널·VS Code "폴더 열기").
  - **다음 사람 세션에서 돌 코드를 심는다**: 공유 도구 환경(uvx 캐시)에 `%pip install`, 셸 시작 파일(`~/.zshrc` 등), 이미 있는 다른 사람 폴더의 IPython 시작 스크립트(`.axlab/ipython/profile_default/startup/`)·VS Code 확장, 공유 VS Code 서버(`~/.vscode/cli`).
  - `~/.axlab/client.json` 의 **device 토큰을 훔쳐 다른 PC 에서 이 자리를 사칭**한다(다음 사람이 앉으면 그 사람의 실습 화면이 공격자 PC 의 IDE 로 간다).
  공용 PC 에서는 교육생마다 OS 계정을 나누고(또는 키오스크·초기화 이미지) 그 계정에서 client 를 돌린다.
- VS Code 웹은 최근 폴더·설정 일부를 브라우저 저장소(실습 출처 = 자리마다)에 둬서 같은 브라우저 프로필이면 앞사람 기록이 보일 수 있다.
- macOS 의 `/etc/zshrc` 는 `HISTFILE` 을 `${ZDOTDIR:-$HOME}/.zsh_history` 로 다시 정한다 — 터미널 명령 기록은 사람 폴더가 아니라 공유 `~/.zsh_history` 로 갈 수 있다.
- 로그아웃은 그 사람의 **모든** 착석을 끝낸다(다른 기기에서 로그아웃해도) — 다시 페어링하면 된다. 세션 만료는 착석을 끝내지 않는다(다음 사람 페어링·로그아웃 때 끝남). 페어링 전 1시간이 지나면 client 는 다시 등록해야 한다.

# Citations

1. `src/server/log.ts`, `audit.ts`, `ink.ts`, `secrets.ts`, `src/server/join-script.ts`, `src/server/peer.ts`, `courses.ts`, `auth.ts`, `socket.ts`, `files.ts`, `quizzes.ts`, `tunnel/hub.ts`, `tunnel/protocol.ts`
