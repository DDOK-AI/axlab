---
type: Reference
title: AXLAB OSS 아키텍처
description: 프로세스 구조(server.ts + Next + socket.io), RunPod 실습 백엔드, 데이터 위치, 모듈 배치, 프로세스 간 공유 상태
tags: [axlab, architecture, nextjs, socketio, sqlite]
timestamp: 2026-11-02
---

# 스택

Next.js 16.4 (App Router, Turbopack) · React 19.3 · TypeScript 6.0 · ESLint 10(flat config, eslint-config-next 16) · pnpm 10 · Node 22(설치 패키지는 24 — engines `22.x || 24.x`) · Drizzle ORM + better-sqlite3 · Better Auth 1.7.14 · socket.io 4.8 · pdfjs-dist 6 · zustand 5 · Vitest 5 · Playwright 1.64(E2E 스모크). 의존성은 정확한 버전으로 고정하고, 올라온 지 14일 안 된 버전은 고르지 않는다(pnpm `minimumReleaseAge` · uv `exclude-newer` — `docs/supply-chain-security.md`).

# 프로세스 구조

```
server.ts (tsx)
 ├─ http.createServer (maxHeaderSize 64KB)
 │   ├─ 요청마다: 클라이언트가 보낸 x-axlab-peer 제거 → 소켓 주소로 다시 설정
 │   ├─ 쿠키 던지기 방어(cookie-guard): 세션 쿠키 이름 겹침 → 로그아웃 상태+지우기(https 는 __Host- 만 세션), Cookie 16KB 초과 → 정리 화면
 │   └─ Next 요청 처리기 (페이지·API 라우트)
 ├─ socket.io (/socket.io, 같은 포트) — Origin 검사 → 쿠키 세션 인증 → 방(course:/ch:/user:/seats:/slides:) — 판서는 아래 "판서 실시간"
 ├─ 실습 터널 (/tunnel, 같은 포트, ws·permessage-deflate 끔 — 아래 "압축") — device 토큰 인증(devices.verifyToken) → TunnelHub(자리별 연결 1개, 연결 직후 cfg{labOrigin=그 자리 출처}·지금 착석 seat·앉았으면 course{env·materials·practice} — 규약 2, src/server/course-frame.ts 조립)
 ├─ 실습 출처 프록시 (lab-proxy.ts) — 자리마다 다른 출처에서 /lab/<labId>/ 를 허브로
 │   ├─ 공개(AXLAB_LAB_DOMAIN): Host `<labId>.<도메인>` 요청을 socket.io·Next·/tunnel 보다 먼저 가름(routeLabHostsFirst)
 │   ├─ LAN: 자리가 붙어 있고 앉아 있으면(허브 onPresence·onSeat) AXLAB_LAB_PORT_RANGE 에서 포트 하나를 같은 HOST 에 열고,
│   │        착석이 끝나면 바로, 앉은 채 떨어지면 60초 뒤 닫음(그때마다 cfg 다시)
│   └─ 열린 브라우저 WS: 착석 변화는 devices 가 closeBrowserStreams, 그 밖은 20초마다 canOpenLab 재확인
 ├─ 시작 순서: axlab.yaml(bootConfig — 형식 오류면 [오류] 후 종료, 비어 있는 환경 변수만 채움) → 실습 모드·설정 검사 → Next
 └─ 시작 배너: LAN IPv4 접속 주소(lan-address.ts — 기본 경로 주소 먼저, 후보 전부·인터페이스 이름), 첫 설정 코드, 수강생 한 줄 명령(/join), 실습 출처(도메인/포트 범위), [경고](설정 누락). 설정 오류(포트 범위·실습 도메인)는 [오류] 후 종료
src/instrumentation.ts → 퀴즈 강제 제출 sweep (30초, 프로세스당 1회)
```

- Next 번들 쪽 모듈과 `server.ts` 쪽 모듈은 **별도 사본**으로 로드된다. 그래서 DB 핸들·인증 인스턴스·소켓 서버(io)·PIN 제한기·sweep·peer 표식은 모두 `globalThis` 에 둔 싱글턴이다. 새 공유 상태도 같은 방식으로 둔다.
- 실행 형태 둘: 소스(`tsx server.ts` — 개발·Docker), 설치 패키지(`uvx --python ">=3.11,<3.15" "axlab[server]"` → `axlab server` 가 고정 Node 로 번들 `server.mjs` 실행 — `server.ts` 를 esbuild 로 묶은 것 + Next standalone, `scripts/build-server-bundle.mjs`). 번들에서는 `scripts/server-bundle-env.ts` 가 server.ts 보다 먼저 NODE_ENV·standalone 설정을 정한다.
- 화면 상태는 원본 디자인처럼 단일 zustand 스토어(`src/lib/course/store.ts`)이고, 저장이 필요한 액션만 서버 API·소켓을 부른 뒤 응답으로 상태를 갱신한다.

## 판서 실시간

- 방 `slides:<courseId>` 는 `ink:join` 으로 들어간다 — 소통 방(`course:`)과 달리 **교안 기능**으로 정한다(소통을 꺼도 판서는 보인다). 교안 기능을 끄면 학습자 연결을 이 방에서 뺀다(`realtime.leaveSlidesRoomForLearners`), 과정에서 내보내면 함께 뺀다. 다시 켜면(꺼짐→켜짐일 때만) 소속 전원의 `user:` 방에 `ink:rejoin {courseId}` 를 보내고 화면이 `ink:join` 을 다시 부른다(`realtime.promptInkRejoin`).
- 확정 획 `ink:stroke`·`ink:erase`(지우개 문지르기는 화면이 60ms 모아 `strokeIds` 최대 200개를 한 번에)·`ink:clear` 는 저장(`src/server/ink.ts`) 뒤 방송: 공유 판서는 `slides:`, 개인 필기는 본인 `user:` 방에만(보낸 연결 제외). 사건마다 `deckFileId` 를 붙여 받는 쪽이 다른 교안 사건을 버린다.
- 진행 중 획 `ink:live`: 공유 판서 작성자만, 서버가 지금 `deckFileId` 를 붙여 방송(받는 쪽은 교안·쪽이 다르면 버리고, "강사 판서 보기"를 껐으면 그리지 않는다), 응답 없음·휘발성(클라이언트 `volatile.emit` → 서버 `socket.to(room).volatile.emit` — 받는 쪽 전송로가 바쁘면 버린다). 묶음 `{page, sid, seq, start, tool, color, size, d}` — 40ms, `d` 는 양자화(1/4096) 델타이고 **묶음마다 첫 점은 절대 좌표**라 빠진 묶음이 있어도 다음 묶음이 제자리에 그려진다. 받는 쪽(`src/lib/ink/live.ts`)은 seq 가 뒤인 묶음만 잇고, 1초 끊기면 숨기고, 10초 끊기면 버리고(화면이 2초마다 쓸어 낸다), 같은 sid 확정 획·`cancel` 이 오면 지운다. 측정(2초 펜 획, 120Hz 포인터): 초당 24묶음·한 프레임 약 190B(받는 사람당 약 4.5KB/s), 확정 획 약 640B(단순화 240→28점).
- 한도: 사람마다(모든 탭 합쳐) 1초 창 — 응답 있는 판서 이벤트(`ink:join/stroke/erase/clear`·`slide:page`) 40개, `ink:live` 30개를 **따로** 센다(넘치면 버림, 응답 있는 이벤트는 429 — 연결 유지·`chat:error` 없음), 획·묶음 직렬화 64KB(소켓 `maxHttpBufferSize` 는 봉투 몫을 더해 80KB — 64KB 를 넘는 획을 연결을 끊지 않고 400 으로 거절).
- 강사 쪽 `slide:page {page, sharing}`: 공유 판서 작성자가 쪽·공유를 바꿀 때 보내고, 서버가 과정마다 기억(교안이 바뀌면 무시)해 늦게 온 사람의 `ink:join` 응답에 준다. **기억은 프로세스 메모리**(`globalThis`)라 서버를 다시 켜면 비고, 작성자는 들어올 때 알리지 않으므로(다른 작성자의 쪽을 덮지 않게) 그동안 늦게 온 사람은 강사가 다음에 쪽·공유를 바꿀 때 받는다 — DB 에 남기지 않은 것은 판단(쪽 넘김마다 쓰기가 생기고, 강의 중 재시작은 드물다). 학습자 화면은 `instructorPage`(강사가 보는 쪽으로 이동)를 바꾸고, 학습자의 `sharing` 은 **학습자 자신의 "강사 따라가기"**(처음 켬 — 강사 값으로 덮지 않는다)라, 강사가 공유 중이고 따라가기가 켜져 있을 때만 그 쪽으로 옮긴다.
- 화면: `InkLayer` 가 공유·진행 중·개인 층을 합성 — 보기 전용 캔버스 하나가 rAF 한 번에 그리고(진행 중 획은 스토어 상태가 아닌 `liveInk()` 구독), 도구를 고르면 편집하는 층만 위 `InkCanvas` 가 받는다.
- 학습 화면 통합: `SlidesPane` 이 쪽 틀(PDF `PdfPage`·HTML `HtmlDeck` 의 `.page`) 안에 `InkLayer` 를 겹치고, 칸 위에 떠 있는 `InkToolbar`(손잡이로 옮김·가장자리 붙기·접기, 자리는 `localStorage axlab.inkbar.writer|note`)를 둔다. 공유 판서 작성자는 공유 층, 학습자는 개인 필기 층. 도구가 없으면 판서 층이 `pointer-events:none` 이라 HTML 교안(샌드박스 iframe) 클릭·스크롤이 그대로 된다. 판서 쪽은 앱 쪽(HTML 교안은 `axlab:state` 의 page, 규약 없는 교안은 늘 1쪽 = 0).
- 좌표: x = 쪽 폭, y = 쪽 높이로 나눈 0..1 — 서버 `validateStroke` 도 y ≤ 1(aspect 는 범위만 검증).
- 실행 취소/다시(`inkUndo/inkRedo`, 상태 `inkHistory` — 열쇠 교안|쪽|층, 층마다 최대 100단계): 내가 한 일 add·erase·replace(텍스트 고치기·옮기기)·clear 를 기록하고 **같은 소켓 동작**으로 되돌린다 — add 취소 = `ink:erase`, erase·clear 취소 = 같은 strokeId 로 `ink:stroke`(서버가 같은 id 를 덮어쓰기로 받는다), 되살릴 획이 8개를 넘으면 50ms 간격(응답 이벤트 초당 40개 한도 안 — 기다리는 사이 다시 지운 획은 보내지 않는다). 같은 id 를 다시 저장하기 전에 아직 보내지 않은(모아 둔) 그 id 의 지우기를 빼서, 빠른 취소·다시에서 지우기가 저장 뒤에 서버에 닿지 않게 한다. 다른 사람이 그 사이 지운 획을 되돌리면 아무 일도 없다. 교안이 바뀌면 기록을 비운다.
- 학습자 "강사 따라가기" 켜기(`toggleShare`)는 이 교안에서 받은 마지막 강사 쪽(`slide:page`)이 공유 중일 때만 그 쪽으로 바로 간다.

## RunPod 실습 (과정 실습 방식 `courses.labBackend = 'runpod'`)

```
교육생 브라우저 ── 실습 칸 iframe ──────────────▶ https://<podId>-<8888|8080>.proxy.runpod.net (토큰·비밀번호 없음 — 사용자 결정)
      │ POST …/runpod/open · GET …/runpod/me
      ▼
server.ts ─ src/server/runpod/pods.ts ── REST v2 POST /v2/pods(GPU: gpu.minCudaVersion 12.8 · CPU: cpu3c→cpu5c→cpu3g→cpu5g 재고 순회, SECURE)
          ├ reaper.ts (30초: 유휴·최대 수명·삭제 재시도·준비 감시·예약·정지 실패 알림 / 시작+10분: reconcile — axlab-<서버 id>- 목록 ↔ DB(없으면 파드별 조회로 확인), 고아 삭제, 키 문제 경고)
          ├ volumes.ts (reconcile 이 부름: axlab-<서버 id>-vol- 볼륨 ↔ DB — 기록 없는 볼륨 붙이기·적기(지우지 않음), 남은 볼륨 알림, 실습 볼륨 목록)
          ├ activity.ts (1분: Jupyter /api/status · code-server /healthz → touchActivity · 준비 판정)
          ├ delivery.ts·s3.ts (파드 env WS_* — S3 presigned / AXLAB_PUBLIC_URL 서명 주소 / 없음)
          └ bulk.ts·schedule.ts (실습 시작·모두 시작(4개씩)·모두 정지·볼륨 지우기·KST 예약)
```

- 실습 트래픽은 AXLAB 서버를 지나지 않는다(초기 설계의 프록시 경유는 2026-11-02 사용자 결정으로 대체). 서버는 파드 생성·삭제·상태 폴링만. 파드 env 에 `LMS_ORIGIN`·`CS_TRUSTED_ORIGINS` = 교육생이 연 AXLAB 출처(`AXLAB_PUBLIC_URL` 이 있으면 그것) — 이미지 CSP `frame-ancestors` 가 이 출처만 허용.
- 정지 = 파드 삭제. 상태는 DB(`runpod_pods` — status·podId·costPerHr·startedAt·lastActivityAt·ready_at·stop_reason·attempt·lab_origin, `runpod_volumes`, `course_runpod`, `runpod_pyproject`)가 정본이고 메모리 상태(열기 중·배포 중·끄는 중 집합)는 `globalThis`. 화면 갱신은 소켓 `runpod:update|start_all|alert|mine|started`, `course:lab_backend`.
- RunPod 호출은 `api.ts` 한 곳(Bearer 머리글만, 20초, 오류 분류 auth/no_stock/quota/transient). GPU 목록은 NVIDIA 만, 볼륨 데이터센터는 `storageSupport` 만.

# 데이터

`AXLAB_DATA_DIR`(기본 `./data`) 하나에 모두 있다 — 이 폴더만 백업하면 복구된다.

| 경로 | 내용 |
|---|---|
| `axlab.db` | SQLite (WAL, foreign_keys ON) |
| `files/<courseId>/<fileId>` | 업로드 파일. 디스크 이름은 id, 원래 이름은 DB 에만 |
| `files/<courseId>/materials-<id>.tar.gz` | 실습 자료 묶음(과정마다 최신 하나 — `course_materials`) |
| `logs/axlab.log`(+ `.1`…) | 구조화 서버 로그(JSON 한 줄, 10MB × 5 회전 — `src/server/log.ts`) |
| `secret` | 세션 서명 키이자 과정 비밀값 암호화 키의 출처(환경변수 `AXLAB_SECRET` 없을 때 생성, 0600) |
| `runpod-server-id` | RunPod 파드·볼륨 이름 접두사 `axlab-<id>-` 의 서버 id(8자, 처음 필요할 때 생성, 0600) — 고아 파드 찾기 |
| `axlab.yaml` | 운영 설정 파일(운영자·약관·나이·공지 + 서버 설정 일부, 처음 실행 때 주석 처리된 예시 0600 — `AXLAB_CONFIG` 로 다른 경로) |

마이그레이션은 `drizzle/` (drizzle-kit 생성). 서버 시작 시 첫 `getDb()` 가 적용한다.

# 모듈 배치

| 경로 | 책임 |
|---|---|
| `src/server/db/` | 스키마·연결·마이그레이션 |
| `src/server/auth.ts` | Better Auth 설정·훅·가입 제한·가입 동의 기록·로그인 시도 제한 |
| `src/server/config.ts` | `axlab.yaml` 읽기·검증(한국어 오류)·환경 변수 채우기(환경 변수 우선)·처음 실행 예시, `getSiteConfig`(globalThis — server.ts 가 시작할 때 `bootConfig`)·`publicLegal`(화면용) |
| `src/server/consent.ts` | 가입 동의 확인·기록 모양, 외부 로그인용 서명 동의 쿠키 |
| `src/app/licenses/page.tsx`·`src/lib/notices-md.ts` | 오픈소스 라이선스 화면 — 앱 위치(`AXLAB_APP_ROOT`)의 LICENSE·NOTICE·THIRD_PARTY_NOTICES.md |
| `src/server/viewer.ts` | 세션 → 사용자 |
| `src/server/log.ts` | 구조화 로그(JSON 한 줄·파일 회전·`withRequest` 요청 id)·비밀값 가림(`redact`·`redactId`) — 서버 운영 로그의 유일한 출구 |
| `src/server/audit.ts`·`auth-audit.ts` | 감사 기록 저장(쓰기 전용)·조회·CSV·보관 기간 정리(`startAuditPruning`), 로그인 감사 |
| `src/server/secrets.ts` | 과정 비밀값 암호화(HKDF → AES-256-GCM, AAD) |
| `src/server/course-env.ts`·`practice.ts` | 과정 환경 변수(이름 검사·keep·reveal)·실습 패키지(묶음·직접 추가 검사·`resolvePackages`) |
| `src/server/materials.ts`·`tar.ts`·`safe-zip.ts` | 실습 자료 묶기(ustar+PAX 작성기)·zip 안전 풀기(교안·자료 공용)·자리 내려받기 |
| `src/server/learner-keys.ts`·`openrouter.ts` | OpenRouter 관리 키·학습자 키 발급·한도·회수, OpenRouter 관리 API 클라이언트(여기서만 외부 호출) |
| `src/server/ink.ts` | 판서 저장·권한·검증·한도·다시보기·강사 쪽 기억(소켓 `ink:*` 는 `socket.ts`) |
| `src/server/me.ts`·`file-preview.ts` | 내 정보(이름 바꾸기 등)·자료 미리보기 판정 |
| `src/server/courses.ts` | 과정·소속·PIN 입장·제한기 |
| `src/server/roster.ts` | 명단·CSV·비밀번호 초기화·계정 소유 |
| `src/server/quizzes.ts` | 퀴즈·응시·채점·강제 제출 sweep |
| `src/server/files.ts` | 파일 저장·공개 범위·교안 |
| `src/server/chat.ts`, `socket.ts`, `realtime.ts` | 소통 도메인·소켓·강제 퇴장/연결 끊기 |
| `src/server/peer.ts` | 접속 IP 결정(x-axlab-peer / 프록시 헤더) |
| `src/server/tunnel/protocol.ts` | 터널 프레임(JSON 제어 + `[4B id][payload]` 바이너리 바디), 상수(`PROTOCOL_VERSION`·창 256KB·프레임 1MB·제어 프레임 128KB·stats 8KB/5초·ping 20s) |
| `src/server/tunnel/hub.ts` | 자리 연결 레지스트리(globalThis 싱글턴 `getTunnelHub`)·공개 API(request(…, basePath, decorate)/openWs(…, owner)/isOnline/sendSeat/disconnect/refreshConfig/refreshCourse/closeBrowserStreams/browserViewers/onStats/onPresence/onSeat), 업그레이드 인증 |
| `src/server/course-frame.ts` | course 프레임 조립 `buildCourseFrame(courseId, userId)`(과정 env + 그 사람의 학습자 키, env 합계 64KB 넘으면 env: null(= 지금 줄 수 없음, client 는 .env 유지 — {} 는 빈 .env)·오류 로그, 실습 꺼짐이면 practice·materials null)·`notifyCourseChanged(courseId)`(설정 저장 경로가 부름 → 허브 `refreshCourse`, 그 과정에 앉은 자리마다 그 사람 몫). 로그엔 크기만 |
| `src/server/tunnel/connection.ts` | 연결 하나의 스트림 상태 기계: 다중화, 스트림 창+credit·대기열, `bufferedAmount` 백프레셔, 한도(제어 프레임 크기·stats) |
| `src/server/tunnel/streams.ts` | 연결 계약(`ConnHost`·`Limits`)과 스트림 모양(HTTP·WS) |
| `src/server/tunnel/headers.ts` | 터널 헤더 거르기(서버 인증·쿠키 차단, Set-Cookie host-only), 브라우저 쪽 오류 응답 |
| `src/server/lab-proxy.ts` | 실습 출처(자리마다): Host/포트 가르기, 티켓 → 쿠키 입장, `/lab/<id>` → `/lab/<id>/` 302(쿠키 Path 밖이라 서버가 먼저 — 질의·티켓 그대로), 요청마다 쿠키·`canOpenLab`·출처 검사, 응답 보안 머리글. globalThis 싱글턴 `getLabProxy` |
| `src/server/lab-mode.ts` | 실습 출처 방식 `labModeFromEnv`(공개 하위 도메인·LAN 포트 범위), Host 가르기 |
| `src/server/lan-ports.ts` | LAN 자리마다 포트(붙어 있고 앉은 동안, 떨어지면 60초 뒤 닫음) + 포트 장부(DB `lab_ports` — 놓은 포트는 12시간 다른 자리에 안 줌, 같은 자리는 예전 포트) |
| `src/server/lab-observers.ts` | `lab:observed`·`lab:observed-end`(다 봄: 그 자리 WS 없음 + 30초 HTTP 없음, 또는 착석 바뀜 — 20초마다 `sweepObservers`) |
| `src/server/lab-ticket.ts` | 실습 티켓(60초·한 번)·실습 세션 쿠키(12시간) 서명·검증(HMAC, 서버 비밀에서 뽑은 키, labId·userId 결합) |
| `src/server/cookie-guard.ts` | LMS 쿠키 던지기 방어(겹친 인증 쿠키·쿠키 폭탄) — server.ts(Next 앞)·socket.ts(핸드셰이크) |
| `src/server/version.ts` | `GET /api/version` 의 `{version, protocol, minClient}` |
| `src/server/seats.ts` | 자리 대시보드·실습 칸 서버 쪽: 권한 `canViewSeats`(과정 instructor·assistant — HTTP·소켓·SSR 공용), `listCourseSeats`·`myLab`(자리 IDE 포함 — 실습 칸 이름은 과정 설정이 아니라 자리 client 가 쓰는 IDE), 자원 보고 거르기(CPU·메모리·디스크·GPU)·마지막 값(globalThis — 착석이 끝나면 지움), `startSeatFeed`(허브 착석·연결·자원 → `seats:<courseId>` 방에 `seats:update` 델타 자리마다 1초 묶기, 앉은 사람에게 `lab:mine` 바뀔 때만). server.ts 가 시작 |
| `src/lib/seats.ts` · `src/lib/course/actions/lab.ts` | 화면 공용 모양(SeatDto·MyLab)·`joinCommand`(착석 없는 사람 안내 문구 한 곳)·`LAB_SANDBOX`·`isLabDeniedMessage` / 스토어 실습 동작(티켓 → 실습 칸, 실습 화면 403 알림 → 새 티켓 한 번(5분에 한 번, 이어지면 다시 열기), 강사가 보고 있음, seats:update 반영, 열기·보기, 자리 폐기 `revokeSeat`(askThen 확인) |
| `src/server/devices.ts` | 자리(device) 등록·토큰·페어 코드·착석(device_seats) 바꾸기. 착석 변경은 허브 `sendSeat` 로 client 에 알림(아래 두 파일의 공개 이름도 다시 내보냄). 강사 자리 폐기 `revokeSeatAsStaff`(`DELETE /api/courses/<id>/seats/<labId>` — 과정 스태프 `isCourseStaff`, 그 과정 자리만, `revokeDevice` 로 토큰 무효·터널 4001) |
| `src/server/seat-access.ts` | 착석 조회 `currentSeat`·실습 열기 권한 `canOpenLab`·`labObservation`·작업 폴더 slug·labId 형식 |
| `src/server/device-limiter.ts` | 등록·페어 실패 제한기(메모리, globalThis) |
| `cli/python/src/axlab/client/protocol.py` | 터널 규약의 Python 짝 — 상수·검증이 `tunnel/protocol.ts` 와 같고 같은 골든 픽스처(`tests/fixtures/tunnel-frames.json`)로 묶임. 더 엄격: 중복 키·NaN·Infinity·bool 정수 거부 |
| `cli/python/src/axlab/client/tunnel.py` | client 연결 유지: `Authorization: Bearer` 업그레이드(리다이렉트·프록시 안 씀), 백오프 재연결 1→30초(±20%, 지수 상한), 닫힘 코드 처리(4001·401 멈춤 / 미페어 자리가 지워졌으면(401·4001 'expired') 백오프 뒤 다시 등록 — 몇 번이든, 4001 'revoked' 는 멈춤 / 4000 은 백오프 유지, 5번 연속이면 "다른 PC" 로 멈춤), 끊기면 어댑터에 `on_config(None)`, 자원 보고(앉은 동안만·바뀔 때만·30초·최소 5초·8KB 넘으면 안 보냄) |
| `cli/python/src/axlab/client/mux.py` | 연결 하나의 다중화: 스트림 창·연결 in-flight 16MB, 송신 대기열 하나(순서 보존), 스트림 상한(256·WS 64, 넘으면 503), 유휴 HTTP 스트림 정리 |
| `cli/python/src/axlab/client/localproxy.py` | 로컬 IDE 중계(127.0.0.1 포트 또는 Unix 소켓, keep-alive 풀, 리다이렉트·쿠키 저장·압축 해제 없음 — Cache-Control·ETag·Content-Encoding 그대로). `IdeProvider`(`target()→IdeTarget`·`status()`·`on_config`·`on_seat`). `IdeTarget`: 인증 머리글(덮기)·쿠키(합치기), 비밀, 접두 떼기(code-server), 실습 출처 아닌 Origin 403, IDE 아직 안 뜸 → 503 HTML(3초 새로 고침·`Retry-After: 3`) |
| `cli/python/src/axlab/client/proxy_headers.py` | 머리글·바디 거르기: 홉 단위 제거, 인증 쿠키 합치기, 비밀이 든 응답 머리글·주입 쿠키 Set-Cookie 버림, 압축 안 된 바디의 비밀 감시(BodyGuard) |
| `cli/python/src/axlab/client/seat.py` | `SeatIde`(IdeProvider 구현): 착석+labOrigin → 사람 폴더에서 IDE 하나. 전환은 일꾼 태스크 하나가 직렬로(끄고 켬, 시작 중 바뀌면 그 시작 취소), target 은 지금 착석의 IDE 일 때만, 착석 끝 → 끔(503), 터널 끊김엔 유지, 죽으면 다시 띄움(1→30초), `close()` 는 join 이 늘 부름. course 프레임은 받은 순간의 착석에 묶고(사람이 바뀌면 버림) course 일꾼이 그 사람 폴더에 직렬 적용, 사람이 바뀌면 앞사람 적용 취소, 성공해야 적용됨 — 잠시의 실패는 5→15→60초·5분마다 다시, IDE 시작 전 첫 적용을 `course_wait`(20초)까지 기다려 그 사람의 env 만 IDE 환경으로(떠 있는 IDE 는 다시 띄우지 않음 — 다음 시작부터) |
| `cli/python/src/axlab/client/course_apply.py` | course 프레임 적용: `write_env`(관리 안내 첫 줄, `'`·`\`·CR·LF 없으면 작은따옴표 아니면 큰따옴표 이스케이프 `\ " \n \r` — python-dotenv 호환, fsync 후 원자적·POSIX 0600, `usable_env` 가 PATH·PYTHON*·LD_* 등 거름 — OPENROUTER_API_KEY·AXLAB_* 는 통과), `apply_materials`(`GET /api/seat/materials?course=` device 토큰, 크기·sha256 확인, 쓰기 전 전 항목 검사 = tarfile `data_filter` + `check_member_name`(`..`·절대·드라이브·`\`·Windows 금지 이름) + 링크·장치·UTF-8 아닌 이름 거부 + 5,000개·1GB — `data_filter` 없는 3.11.0–3.11.3 은 자체 검사만, O_EXCL 로 **없는 파일만**(0644, 실행 비트 있던 것만 0755), `.axlab/…`·`.env` 자리와 가는 길의 교육생 링크·파일은 건너뜀, 한 파일 실패는 그 파일만, 멈춤 플래그(풀기 스레드가 항목·조각마다 확인)·남은 `.part` 치우기, `.axlab/materials.json` 버전·실패 목록 — 같은 버전 생략), `CourseSync`(실패를 transient/영구로 나눔) |
| `cli/python/src/axlab/client/log.py` | client 로그: 화면 + 회전 파일 `~/axlab/.logs/client.log`(2MB×3, 0600/0700), `RedactingFormatter` 가 값 모양(`sk-…`·`sk-or-…`·`glpat-…`·Bearer·`token=`·64 hex)과 `register_secret` 값(device 토큰·course env 값, 4자 이상)을 `[가림]` 으로 |
| `cli/python/src/axlab/client/{ide_base,ide_guard}.py` | 어댑터 공통(`start(workdir, base_path, lab_origin)→IdeTarget`·`stop`·`healthy`): 경비 밑에서 띄우기(stdin 닫힘·신호 → IDE 트리 끄기 — client 가 SIGKILL 돼도 고아 없음, IDE 가 갑자기 죽으면 적어 둔 자손 끄기), psutil 트리 끄기(TERM→5초→KILL), 0700 비밀 폴더(소켓 경로가 길면 /tmp 아래 — 경비가 `--cleanup` 으로 끈 뒤 지움), 자식 환경 변수 허용 목록 + `--pass-env` + 사람별 IPYTHONDIR·HISTFILE, 뜬 뒤 수신 소켓 확인(소켓 IDE 가 TCP 로 들으면 멈춤, TCP IDE 는 포트 주인이 IDE 트리인지) |
| `cli/python/src/axlab/client/{ide_jupyter,ide_vscode,ide_codeserver,workspace}.py` | Jupyter(같은 인터프리터 `-m jupyterlab`, POSIX Unix 소켓·Windows TCP, 토큰은 0600 설정 파일, page_config 토큰 비움, 설정 폴더는 비밀 폴더, 데이터 폴더·커널 목록은 사람 폴더 `.axlab/jupyter`), VS Code `code serve-web`(PATH 또는 기본 설치 위치, `--connection-token-file` → 쿠키 `vscode-tkn` 주입, POSIX `--socket-path`, `--default-folder`·`--server-data-dir` 사람 폴더), code-server(Unix 소켓 + `--auth none` + 빈 `--config`, 접두 떼기·Host=labOrigin), 작업 폴더 `~/axlab/<courseSlug>/<userSlug>/`(server slug 형식만, 0700, 링크 거부, `AXLAB_WORKSPACE`) |
| `cli/python/src/axlab/client/{register,config,stats,cli}.py` | server API(version·register·pair-code·leave), `~/.axlab/client.json`(0600, `AXLAB_HOME`), 자원 표본(psutil·nvidia-smi), `axlab client join|status|leave`·`axlab join`(IDE 고르기 `--ide` > 자동 감지 jupyter→code→code-server, 없으면 등록 전에 한국어 안내, `--pass-env NAME` 반복, TERM·HUP 도 정상 멈춤). 교육생용 사용법·문제 해결은 `cli/python/README.md` |
| `src/server/runpod/api.ts` | RunPod REST v2 클라이언트(Bearer 만, `AXLAB_RUNPOD_API`, 목록 커서 끝까지, 429 는 Retry-After 뒤 두 번까지 다시) — account·gpuTypes·datacenters·deployPod·podStatus·terminatePod·listPods(prefix)·create/deleteVolume |
| `src/server/runpod/settings.ts`·`keys.ts` | 과정 RunPod 설정 검증·저장(강사)·실습 방식 바꾸기, RunPod 관리 키(`GET /v2/account` 확인 뒤 암호화 저장) |
| `src/server/runpod/pods.ts` | 파드 수명: 열기(시작·예산·동시 수 확인 → 볼륨 확보 → env 조립 → GPU 순서·클라우드 순회 배포)·정지(한 번만)·비용 추정·소켓 알림·서버 id |
| `src/server/runpod/reaper.ts`·`activity.ts` | 정리기(유휴·최대 수명·준비 감시와 한 번 다시 열기·reconcile·고아)·활동 폴링과 준비 판정(10초 넘게 떨어진 두 정상 응답) |
| `src/server/runpod/volumes.ts` | 볼륨 맞추기(기록 없는 볼륨을 이름으로 주인 짐작해 붙이거나 `runpod_orphan_volumes` 에 — 저절로 지우지 않음)·남은 볼륨 알림(하루 한 번)·자리 탭 실습 볼륨 목록·기록 없는 볼륨 지우기(강사·서버 관리자) |
| `src/server/runpod/bulk.ts`·`schedule.ts` | 실습 시작·모두 시작·모두 정지·자리 대시보드 목록·볼륨 지우기 / KST 예약(한 번·매주·미리 열기, 놓친 시작·끝) |
| `src/server/runpod/s3.ts`·`delivery.ts`·`pyproject.ts` | SigV4 presign·S3 SSRF 검사·연결 시험 / 파드 전달 주소(S3·공개 주소 서명 `GET /api/runpod/fetch/<token>`·없음) / 실습 환경 pyproject·uv.lock(올린 것 검사·프리셋으로 만든 최소 pyproject) |
| `src/lib/runpod.ts` · `src/lib/course/runpod-view.ts` · `src/lib/course/actions/runpod.ts` | 이미지 2종·기본값·범위(서버·화면 공용) / 화면 설정 초안 ↔ 저장 본문·문구 / 스토어 RunPod 동작(설정·실습 칸·자리 대시보드) |
| `src/lib/time.ts` | KST 파싱·표시(서버·브라우저 시간대와 무관) |
| `src/app/api/**` | 얇은 HTTP 계층 |
| `src/components/**` | 원본 디자인 이식 화면 |

# Citations

1. `server.ts`, `src/instrumentation.ts`, `src/server/*`

# 압축 (permessage-deflate 끔 — 결정)

터널(`/tunnel`)과 브라우저 실습 WS 모두 `permessage-deflate` 를 쓰지 않는다(`hub.ts` `perMessageDeflate: false`, client `compression=None`). 계획(Global Constraints "네트워크 효율")은 "텍스트 위주 IDE 채널에만" 이었지만 실행 중 판단(ruling)으로 바꿨다: WebSocket 압축은 소켓마다 zlib 문맥(수백 KB)을 붙들어 강사 PC 하나에 수강생 40명 × (터널 + 브라우저 WS 여러 개)면 메모리·CPU 가 텍스트 절약보다 크고, 바디 대부분(정적 자산 gzip·이미지·wheel)은 이미 압축돼 있다. 대가: 커널·VS Code JSON 이 압축 없이 교육생 업링크·강사 Wi-Fi 를 지나고, 자리마다 다른 출처라 JupyterLab 정적 묶음이 강사 브라우저에 자리마다 따로 캐시된다. 바이너리 프레임(base64 없음)·`Cache-Control`/`ETag` 통과·흐름 제어는 그대로.
