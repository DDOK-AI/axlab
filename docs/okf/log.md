# Log

## 2026-12-31
- **Update**: operations·known-limits·README·README.en·위키·CHANGELOG — `axlp-server` 1.0.0 에 macOS arm64·x64, Linux x64·arm64 wheel 추가 게시, 시험 스크립트 `scripts/ci/platform.sh`

## 2026-12-30
- **Update**: operations(시험·릴리스 게시)·engineering-practices·known-limits·overview·decisions — GitHub Actions 제거, 사내 장비에서 시험·게시, Python 최소 3.11.5
- **Update**: 제품 이름 AXLAB → AXLP(AX Learning Platform) — 코드·패키지·환경 변수·설정 파일·문서 전부. 이 로그와 decisions·설계 기록의 옛 이름은 당시 기록이라 그대로 둠
- **Update**: README·README.en 재구성, 가이드 12쪽을 `docs/wiki/` 에 두고 GitHub 위키로 게시(`scripts/build-wiki.mjs`), 의존성 취약점 수정(next·better-auth·ws·engine.io·semver·tornado·soupsieve)
- **Update**: operations(릴리스 게시·이미지 빌드 소스)·engineering-practices(릴리스 체크리스트)·known-limits·runpod-manual-e2e(v2 실파드 기록)·README·CHANGELOG — 1.0.0 공개 준비

## 2026-12-29
- **Update**: architecture·decisions·operations·security-controls·known-limits + runpod-manual-e2e·privacy-data-inventory·CHANGELOG — RunPod REST v2 로 옮김(v1 폐기, GraphQL 안 씀): CPU 디스크 20GB·볼륨 10GB 하한, CPU 종류 순회, 호출 한도, 볼륨 5분 규칙
- **Update**: security-controls·known-limits·operations·supply-chain-security·CHANGELOG — 현장 시험(k3s 빈 PC 3대, macOS 2대, Windows 11) 결과: 1MB 넘는 WebSocket 메시지 조각 전송(터널 규약 3), code-server 4.151 빈 설정, 실습 출처 `frame-ancestors 'self'`, 이른 stats 보관, better-sqlite3 빌드 제외, http 의 VS Code 웹뷰 안내

## 2026-11-08
- **Creation**: 턴 로그 2026-11-08 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-08.md)
- **Update**: security-controls·operations·known-limits·decisions·overview·README·CHANGELOG — 공개 전 보안 점검(2026-11-08): 첫 설정 코드 생략 제거(`/setup#code=…` 링크), JSON 본문 상한, client 패키지 요구사항 문법, 계정 단위 로그인 잠금(고정 크기 해시 칸), `AXLAB_TRUST_PROXY_HEADER`, PIN 응답 시간·잠금 연장, 열린 리디렉션·보안 머리글, 페어링 안내. 알려진 제약에 남은 위험 추가. 버전 1.0.0.

## 2026-11-07
- **Creation**: 턴 로그 2026-11-07 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-07.md)

## 2026-11-06
- **Creation**: 턴 로그 2026-11-06 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-06.md)

## 2026-11-05
- **Creation**: 턴 로그 2026-11-05 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-05.md)

## 2026-11-04
- **Creation**: 턴 로그 2026-11-04 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-04.md)

## 2026-11-03
- **Creation**: 턴 로그 2026-11-03 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-03.md)

## 2026-11-02
- **Update**: known-limits + runpod-manual-e2e·design-notes — 출시 전 QA: CPU 파드 여는 시간 '보통 40~90초'(실측 84~90초·모두 시작 33~60초), 실파드로 예약 미리 열기·3명 모두 시작·유휴 정지·예산 차단(모의) 확인 기록, 명단 등록 화면 이름 'CSV'. client: 과정 상태가 바뀌면 stats 바로 보고, 과정 venv 과정은 Jupyter 에 '과정 환경' 커널만
- **Update**: architecture·security-controls·operations·known-limits·decisions·index + README·README.en·CHANGELOG·privacy-data-inventory·privacy-notice-template·design-notes, 새 `docs/runpod-manual-e2e.md` — RunPod Task 6 문서: RunPod 실습 절(준비물 키·잔액, 이미지 6종, 파드 주소 무인증(받아들인 위험)·완화, 보존 3방식 장단점·비용, 자료 전달 S3/공개 https/없음, 비용 안전장치 기본값, 모두 시작·종료, KST 예약·미리 열기, GPU 순서·커뮤니티 넘어가기, 준비 감시 한 번 다시 열기), 이미지 digest 표(`docker buildx imagetools inspect`), 다음 태그 할 일(code-server 기본 config.yaml password 제거), 실파드 확인 기록(네트워크 볼륨 복원·GPU torch.cuda — 2026-11-02)
- **Update**: (RunPod Task 1, 문서는 Task 6) — RunPod API 클라이언트(`src/server/runpod/api.ts`, Bearer 만·20초·오류 분류 auth/no_stock/quota/transient), 과정 RunPod 설정·실습 방식(`settings.ts`, `courses.labBackend`), RunPod 관리 키(`keys.ts`, `course_keys.provider`), DB 마이그레이션 `0016_runpod`
- **Update**: (RunPod Task 2, 문서는 Task 6) — S3 SigV4 presign·연결 시험(`src/server/runpod/s3.ts`), 파드 전달 주소 S3/공개 주소 서명/없음(`delivery.ts`, `GET /api/runpod/fetch/<token>`), 실습 환경 파일(`pyproject.ts`, 테이블 `runpod_pyproject`), DB 마이그레이션 `0017_runpod_pyproject` · S3 주소 SSRF 막기(공개 https·내부 대역 거부·주소 고정·리다이렉트 안 따라감, 시험 전용 `AXLAB_S3_ALLOW_PRIVATE`)
- **Creation**: 턴 로그 2026-11-02 시작 (Stop 훅 자동 기록) → [턴 로그](/turn-log/2026-11-02.md)
- **Update**: domain-rules·security-controls·operations·engineering-practices·known-limits + CHANGELOG·porting-views·spec·privacy-notice-template — 최종 리뷰 수정: 교육생 `.env` 보존(`.env.axlab`)·착석 끝 비밀 파일 정리, 명단에서 빼면 학습자 키 자동 회수(`revoke_pending`), 예약 이름 공유 픽스처(`tests/fixtures/reserved-env.json`), `course.env_revealed` 감사, 로그 비동기 스트림, Docker 운영 의존성만(`scripts/prod-tree.mjs`)·고지 배포 트리만, 규약 번호 규칙(같은 번호 안 앞으로 호환), 기능 on/off 서버 강제 문구 바로잡기, 릴리스 체크리스트(1.0.0·MIN_CLIENT_VERSION)
- **Update**: overview·architecture·security-controls·auth-and-access·operations·known-limits·decisions + README·README.en·CHANGELOG·privacy-data-inventory·privacy-notice-template·.env.example — v1 Task 15 문서 정리: v1 범위(교안+판서·실습·기본 평가, AI 튜터·리더보드 범위 밖), 판서 사용법·단축키, 실습 준비물(자료·환경 변수·패키지·OpenRouter 키), 로그(`logs/axlab.log`·가림)·감사 기록 위치와 보관(기본 365일), 개인정보 항목(감사 기록·로그·판서·개인 필기·과정 비밀값·OpenRouter 로 보내는 값·교육생 PC `.env`), 백업 시 `secret` 의 중요성. E2E 스모크 `pnpm e2e`(Playwright 1.64.1, `e2e/serve.mjs` 운영 빌드 `.next/e2e`·임시 데이터 폴더, CI `e2e` 잡)
- **Update**: architecture·design-notes — 판서 Task 4 리뷰 1차: 같은 획 지우기·다시 저장 순서 보장, 단축키 키 자리(한글 입력), 따라가기는 강사 공유 중일 때만 이동, 모달·팝오버 중 단축키 무시, 팝오버 키보드, 교안 바뀌면 기록 비움, 탭 사이 팔레트 자리 동기, 지우기 실행 취소 범위 판단 기록
- **Update**: architecture·design-notes — 판서 Task 4: 학습 화면 통합(PDF·HTML 교안 위 판서 층, HTML 은 도구 있을 때만 포인터), 떠 있는 판서 도구 팔레트(끌기·가장자리 붙기·접기·단축키), 실행 취소/다시(같은 소켓 동작), 학습자 강사 판서 보기·강사 따라가기 스위치, 서버 y 범위 0..1 바로잡기
- **Update**: architecture — 판서 Task 3 리뷰 1차: 진행 중 획에 deckFileId·보기 토글 반영, 한도 분리(묶음 30/s·응답 이벤트 40/s), 지우기 묶음(≤200), 오래된 진행 중 획 주기 정리, `ink:rejoin`(교안 다시 켬), 강사 쪽 메모리 기억 한계 명시, 학습자 sharing = 자기 따라가기
- **Update**: architecture — 판서 Task 3: 실시간 확정 획(`ink:stroke/erase/clear`)·진행 중 획(`ink:live` 휘발성 묶음, 묶음마다 절대 첫 점)·강사 쪽(`slide:page`, 서버 기억), 방 `slides:<courseId>`(교안 기능 기준), 사람당 초당 40개 한도, 소켓 버퍼 80KB, `InkLayer` 3층 합성

## 2026-11-01
- **Update**: domain-rules·design-notes — Task 6 리뷰 1차: 실습 자료 이름을 여러 OS 기준으로(Windows 금지 이름·대소문자/NFC 겹침 거부, NFC 로 저장), tar 대체 이름에 `..`·맨 앞 `/` 없음, 파일 상한은 파일만 셈, 저장 공간 사전 확인(올린 바이트·zip 머리글), 지우기 `?version=` 409, 내려받기 ENOENT 한 번 재시도, 자리 내려받기는 실습 기능 켜짐일 때만, 시작 때 `sweepMaterials`
- **Update**: domain-rules·security-controls·design-notes — v1 과정 기능 Task 6: 실습 자료 업로드 → 실제 `materials.tar.gz`(`materials.ts`, 의존성 없는 ustar+PAX 작성기 `tar.ts`), zip 안전 풀기 공통화(`safe-zip.ts` — deck·materials), `course_materials`(0014, version 이어 올리기), 자리 토큰 내려받기 `GET /api/seat/materials`, 저장 공간 한도에 묶음 크기 셈, 설정 카드 XHR 진행률·서버 결과·내려받기
- **Update**: domain-rules — v1 과정 기능 Task 5: OpenRouter 관리 키·학습자 키 발급·한도·회수(`learner-keys.ts`·`openrouter.ts`, `course_keys`·`learner_keys` 0013), OpenAI 호환 이름 옵션(충돌 시 거부), RunPod 칸 제거
- **Update**: security-controls·domain-rules·design-notes — Task 4 리뷰 1차: 압축·휠 파일 이름 거부, 예약 접두사 `UV_`·`PIP_`·`PYTHON`·`LD_`·`DYLD_`·`JUPYTER_`·`CONDA_`(+`VIRTUAL_ENV`·`NODE_OPTIONS`), ipykernel 직접 추가 불가, IDE 는 과정 PATCH 한 길(`course.practice_saved {ide}`·알림), 보조강사는 환경 변수 탭 숨김·실습 설정 읽기만(`getPracticeFor`), 가려진 값 적었다 지우면 keep, 암호문 정확히 세 조각
- **Update**: auth-and-access — 로그 가림: 설정 코드 모양(`XXXX-XXXX`)을 앞뒤 하이픈·영숫자에 붙지 않을 때만, 감사 식별자 칸은 `redactId`(짧은 모양 제외) — UUID 의 숫자 4-4 조각이 `[가림]` 으로 저장되던 것
- **Update**: security-controls·domain-rules·design-notes — v1 과정 기능 Task 4: 과정 비밀값 암호화(`secrets.ts` HKDF→AES-256-GCM·AAD), 과정 환경 변수 서버 저장(`course_env`, keep·reveal 강사만·감사 이름만), 실습 패키지 묶음(고정 버전)·직접 추가(PEP 508 검사)·`resolvePackages`, `courses.practice_preset/practice_extra/openai_compat`(0012), 감사 이름 `env.save` → `course.env_saved` + `course.practice_saved`, `notifyCourseChanged` 자리(`course-frame.ts`)
- **Update**: auth-and-access·security-controls·design-notes — Task 3 리뷰 1차: 로그인 실패는 입력값 대신 있는 계정(이름·targetId)/'알 수 없는 사용자'(`auth-audit.ts`), PIN 입장 `auth.pin_join`·`auth.pin_failed`(IP 1분 한 줄), 감사 탭은 강사만, CSV 20,000줄 안내·`x-axlab-truncated`, 조사 도우미 `josa.ts`, 강사 실습 열기 기록은 티켓 때만(12시간 쿠키 재열기 미기록) 명시
- **Update**: auth-and-access·design-notes — v1 과정 기능 Task 3: 기존 기능 감사 연결(로그인·가입·첫 설정·과정 설정 바뀐 칸 이름·명단·자료·교안·퀴즈 공개·착석·폐기·강사 실습 칸 열기 10분 묶음), 과정 설정 "감사 기록"·CSV(BOM·수식 주입 방지)·`/admin/audit`(관리자만)·학습 화면 "내 실습 칸을 연 기록", 색인 `audit_events_action_target_idx`(0011)
- **Update**: operations·known-limits·CHANGELOG — 플랫폼 CI(`ci-matrix`): GitHub Actions `ci.yml`(checks Node 22·24 + platform 행렬 macOS arm64·x64·Linux x64·arm64·Windows x64 — pytest 3.11·3.14·번들 빌드·설치 시험 `scripts/ci/install-e2e.mjs`), 다섯 플랫폼 CI 확인으로 실측 범위 갱신, CI 가 찾은 이식성 버그(Windows 다른 드라이브 cwd `/setup` 500·기동 시험 배너·포트 범위·sdist 가상 환경·OS 전용 고지·시험 인코딩·IDE 경비의 시작 직후 신호 경쟁) 수정
- **Update**: security-controls·auth-and-access·architecture — v1.0.0 출시 전 손질(`hyg-code`): 착석 고지(강사·보조강사가 실습 환경을 열 수 있음 — 페어 화면·/join·client), 자리 대시보드 '자리 폐기'(`revokeSeatAsStaff`), 학습자·과정별 업로드 저장 공간 한도(`files-quota.ts`), 첫 설정 POST 의 localhost 생략은 loopback Origin 필수, 데이터 폴더 0700 강제·짧은 `AXLAB_SECRET` 경고, tornado·certifi·esbuild 취약점 수정(uv 패키지 단위 예외), axlab-server macOS 태그 13_0
- **Update**: overview·known-limits·operations·decisions·engineering-practices·index·auth-and-access·security-controls + README·README.en·CONTRIBUTING·SECURITY·CHANGELOG·docs/supply-chain-security — v1.0.0 공개 준비(hyg-docs): 공개 내보내기 `pnpm export:public`(`.publicignore`·`axlp-internal` 구간·유출 검사·`.publicleak-allow`), 내부 기록은 `internal/`(플랫폼 임시 운영·공급망 이력)과 `deploy/internal/` 로, macOS 13+ 하한, 외부 로그인 중개는 OSS 범위 밖, `AXLAB_ALLOW_SIGNUP` 설명 정정, v1 제약 목록 갱신
- **Update**: operations·decisions·README·design-notes — 첫 설정: 서버 PC 의 localhost(소켓 127.x·::1, 원래 요청에 전달 헤더 없음 — server.ts 가 `x-axlab-local` 로 표시, `AXLAB_TRUST_PROXY` 꺼짐 — `peer.ts isLoopbackRequest`)에서 열면 설정 코드 칸 없이, 공개 서버·다른 PC·프록시 경유는 코드 유지
- **Update**: operations·auth-and-access·security-controls·engineering-practices·architecture·decisions·known-limits — legal-config: Apache-2.0 라이선스·NOTICE·서드파티 고지 생성기(`scripts/third-party-notices.mjs`, lock 신선도 검사), SPDX 머리글 정책, 운영 설정 파일 `axlab.yaml`(검증·환경 변수 우선·처음 실행 예시), 가입 동의(약관·처리방침·최소 나이, 서버 강제·`users.consent_*`), 로그인 바닥글·`/licenses`, 개인정보 항목 목록·처리방침 템플릿(`docs/privacy-*.md`)
- **Update**: architecture — 의존성 갱신(`deps-update`): Next 16.4·React 19.3·TypeScript 6.0(7.0 보류 — typescript-eslint 미지원)·ESLint 10·pdfjs-dist 6·@types/node 22, pnpm `minimumReleaseAge` 14일 재활성화(better-auth 1.7.14 묶음만 버전 단위 예외), uv `exclude-newer` 14일. 서버 번들은 Turbopack 외부 패키지 별칭(`.next/node_modules/<이름>-<해시>`)을 작은 패키지로 바꿔 담는다
- **Update**: security-controls·operations·architecture·README·client README·CHANGELOG·계획 — 최종 리뷰 I4·I5·Minor 1·3·9: permessage-deflate 끔을 결정으로 기록(계획 수정), 평문 LAN 위험(강사 세션·실습 쿠키·자리 토큰·/join)을 문서·배너 한 줄로, `AXLAB_IDE` 로 IDE 고르기(고정 설치 그대로), 옛 문구(0.1.0·`uvx … join` 안내·"아직 없는 것") 정리
- **Update**: architecture — 최종 리뷰 Minor 8: 400줄 넘는 파일 나눔(devices → seat-access·device-limiter, tunnel/connection → streams; lab-proxy 는 I2 커밋), 동작 그대로
- **Update**: engineering-practices — 최종 리뷰 Minor 2·10·VIRTUAL: `MIN_CLIENT_VERSION` 0.2.0, 작업 폴더 이름·페어 주소 모양을 골든 픽스처로 양쪽 시험, 가상 인터페이스에 wg·ppp·ipsec·gpd·ZeroTier·`Local Area Connection*`·cni·flannel·podman·lxc
- **Update**: architecture — 최종 리뷰 Minor 4: 대시보드에 디스크(사용률·남은 GB) 표시, 끝난 자리의 자원 기록 지움
- **Update**: architecture — 최종 리뷰 Minor 5: 자리 IDE 는 client 가 알린 것(등록·다시 join 의 pair-code `{ide}`), 실습 칸·대시보드 이름도 그것으로
- **Update**: architecture — 최종 리뷰 Minor 7: 미페어 자리가 지워지면 client 가 백오프 뒤 몇 번이든 다시 등록(4001 revoked 는 멈춤)
- **Update**: architecture — 최종 리뷰 Minor 6: `/lab/<id>`(끝 / 없음) 302 는 실습 프록시가(쿠키 Path 밖이라 client 까지 못 감), client 의 죽은 slashless 경로 삭제
- **Update**: security-controls·architecture·operations — 최종 리뷰 I2: LAN 포트 장부(DB `lab_ports`, 놓은 포트 12시간 다른 자리에 안 줌·같은 자리는 예전 포트·재시작해도 남음·범위가 차면 오류), lab-proxy 를 lab-mode·lan-ports·lab-observers 로 나눔
- **Update**: security-controls·architecture — 최종 리뷰 I3: 텍스트 프레임 128KB·미착석 8KB(해석 전 검사, 1009), stats 8KB·앉은 자리만·자리마다 5초, client 도 같은 상수로 막음(골든 픽스처), 해석 비용 측정
- **Update**: security-controls — 최종 리뷰 I1: client 응답의 `Clear-Site-Data`·`Service-Worker-Allowed`·`NEL`·`Report-To`·`Reporting-Endpoints`·`Alt-Svc` 버림
- **Update**: operations·security-controls·known-limits·README — Task 9 리뷰 1차: 교육장 주소는 기본 경로 주소 먼저·가상/터널 인터페이스 뒤(`lan-address.ts`, 배너에 후보 전부·인터페이스 이름), `--python ">=3.11,<3.15"`(위 한계), 옛 uv 면 고정 버전 설치, 번들에 빌드 PC 경로 없음·typescript·빈 소스맵·기본 SVG 제외, 서버 지원 플랫폼과 그 밖의 오류, `AXLAB_CLIENT_SPEC` 은 교육생 PC 환경 변수
- **Update**: operations·security-controls·known-limits·decisions·engineering-practices·README·client README·CHANGELOG — 한 줄 설치(Task 9): 강사 `uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"`(axlab-server OS별 wheel + nodejs-wheel-binaries 24.19.0, `~/axlab-data`, 배너에 수강생 한 줄), 수강생 `/join`·`/join.ps1`(Host 허용 모양만·고정 목록 `--constraints`·uv 고정 버전), 번들 빌드·기동 시험, 버전 0.2.0, `axlab open`·axlab.run 기본값 제거, auth 요청 복제 런타임 무관
- **Update**: security-controls·operations — Task 8 리뷰 1차: 세션 쿠키 이름은 정확한 대소문자만(`__HOST-`·`BETTER-AUTH.` 변형은 남이 심은 것 — 로그아웃 없이 모든 자리에서 지움), 지우는 줄은 모든 이름의 Path=/ 먼저, 거절 알림은 자기 실습 칸만 닫을 수 있음, Docker 배너는 컨테이너 IP(호스트 LAN IP·AXLAB_PUBLIC_URL), nginx 권고는 미시험·https 에서 강사 응답에 12KB 정리 줄 가능
- **Update**: operations·architecture·known-limits·CHANGELOG·client README·deploy/compose.yml — 설치자용 실습 화면 출처(LAN 포트 기본·`AXLAB_LAB_DOMAIN` 자기 도메인, Caddy/Traefik 예, Docker 는 포트 범위 같은 번호·트레이드오프), 교육생 사용법·IDE 고르기·네트워크·문제 해결·공용 PC 한계, axlab.run 은 플랫폼(OSS 설정에 lab.axlab.run 없음)
- **Update**: architecture·security-controls — 실습 칸 다듬기: 실습 출처 403 화면이 LMS 에 거절 알림(postMessage) → 새 티켓 한 번·이어지면 다시 열기, 같은 주소면 iframe 다시 안 그림, 보기 모달 출처가 없어지면 기다리던 티켓 버림
- **Update**: security-controls — client 다듬기: 긴 TMPDIR 이면 비밀 폴더를 /tmp 아래로(sun_path), Windows 허용 변수 추가, `--pass-env NAME`(교육생이 고르는 인프라 변수), 경비가 SIGKILL 된 client 의 비밀 폴더 지움·subreaper 좀비 거둠, 사람별 Jupyter 커널 목록, "TCP 없음" → IDE HTTP 서버만(커널 ZMQ 127.0.0.1·HMAC)
- **Update**: security-controls — 쿠키 던지기 방어 다듬기: https 는 `__Host-` 세션 이름이 겹칠 때만 로그아웃(다른 이름은 지우기만), 깊은 경로(8마디 넘게)도 지움, 지우는 Set-Cookie 12KB 예산·431 은 큰 쿠키부터, writeHead 배열 꼴이 앱 Set-Cookie 를 지우지 않게
- **Update**: architecture·security-controls — 학습 화면 실습 칸(내 착석 → 티켓 iframe, sandbox·allow-top-navigation 없음, 착석 없으면 `uvx "axlab[client]" join <주소>` 안내)·강사 자리 대시보드(`seats` 탭, `GET /api/courses/<id>/seats`·소켓 `seats:watch`/`seats:update` 델타·자리마다 1초 묶기, 권한 `canViewSeats` 하나), `lab:mine`, `lab:observed-end`(다 보면 띠 거둠), client IDE 시작 전 503 은 3초 새로 고침
- **Update**: architecture·security-controls·known-limits·README — client 리뷰 1차: 세 IDE 모두 POSIX 에서 Unix 소켓(TCP 없음)·뜬 뒤 수신 소켓 확인(실패 시 닫힘), serve-web 토큰 파일·--default-folder, code-server 빈 --config, 환경 변수 허용 목록·사람별 IPYTHONDIR·HISTFILE·VS Code 데이터, 경비가 갑자기 죽은 IDE 의 커널 정리, labOrigin null 이면 지움, /lab/<id> → / 302, 공용 PC 같은 OS 계정은 경계 아님 명시
- **Update**: architecture·security-controls·known-limits — client IDE 어댑터(Jupyter 토큰 필수·page_config 토큰 비움, VS Code serve-web 토큰 쿠키 주입, code-server Unix 소켓), 사람별 작업 폴더·착석 전환(직렬·취소·503), IDE 경비(client 가 죽어도 고아 없음), 토큰 브라우저 비노출(머리글·Set-Cookie·바디), 실습 출처 아닌 Origin 403
- **Update**: architecture·security-controls — client 리뷰 1차: 터널 프록시 안 씀·백오프 지수 상한·정규식 전체 일치·재등록 실패 재시도·스트림 상한 503·Accept 지어내지 않기·끊기면 on_config(None)·4000 5번 연속이면 멈춤, tunnel.py → tunnel+mux 분리
- **Update**: architecture·security-controls — 교육생 PC client(Python `axlab client join|status|leave`): 터널(Bearer 만·리다이렉트 안 따라감·백오프 1→30초·4001/401 멈춤·미페어 만료 한 번 재등록·창/연결 16MB), 로컬 IDE 중계(127.0.0.1·keep-alive·캐시 머리글 통과), IDE 어댑터 자리(IdeProvider), 자원 보고
- **Update**: overview·decisions·operations — axlab.run 은 플랫폼(관리형) 이름, OSS 배포처 아님(사용자 결정 2026-11-01)
- **Update**: security-controls·operations·architecture — 실습 리뷰 1차: 권한 잃으면 열린 실습 WS 닫기(1008·20초 재확인), LAN 포트는 앉은 자리만, 티켓 발급 1분 30회·쓴 티켓 사람별 200, https LMS 쿠키 __Host-, 쿠키 던지기 방어(겹친 인증 쿠키·16KB 정리 화면·64KB 머리글), 입장 리다이렉트 정규화 경로
- **Update**: architecture·security-controls·operations — 실습 출처 프록시(자리마다 출처: 공개 하위 도메인·LAN 포트), 티켓·실습 쿠키, 요청마다 권한 재확인, 응답 보안 머리글, lab:observed, /api/version, AXLAB_LAB_DOMAIN·AXLAB_LAB_PORT_RANGE
- **Update**: security-controls·auth-and-access — ?next= 정규화 뒤 재검사, 클릭재킹 머리글, 미페어 자리 1시간·IP 당 60·총수 넘치면 오래된 것 지움, 페어 실패는 사용자 기준, 비밀번호 초기화 시 착석 종료
- **Update**: architecture·security-controls·auth-and-access — 자리 등록·페어링·착석(devices), 로그인 ?next=, 로그아웃·과정 제외 시 착석 종료
- **Update**: security-controls — 터널 Set-Cookie 이름 없는 쿠키 차단·Path 를 실습 경로로 묶기·개수/크기 한도, IP 전달 헤더 추가 제거
- **Update**: security-controls — 터널 헤더 거르기(서버 쿠키·인증 차단, Set-Cookie host-only)·메모리 한도·교체 경합
- **Update**: architecture·security-controls — 실습 터널 프로토콜·허브(/tunnel, 스트림 다중화·흐름 제어·위조 방어)
- **Update**: security-controls — 상태 변경 HTTP 라우트 Origin 검사(origin-guard, 소켓과 규칙 공유)
- **Creation**: engineering-practices — 모듈화·지식·버전·코드 관리 규약, CHANGELOG 도입
- **Initialization**: OSS 1단계 지식 번들 생성 — overview, architecture, auth-and-access, security-controls, domain-rules, operations, decisions, known-limits
