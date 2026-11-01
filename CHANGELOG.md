# Changelog

형식: [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/), 버전: [SemVer](https://semver.org/lang/ko/). 서버·client·CLI 는 같은 번호를 함께 올린다.

## [Unreleased]

> 아직 게시하지 않은 0.2.0 개발분을 포함한다. 첫 공개 릴리스 때 `[1.0.0]` 이 된다.

### Added
- OpenRouter 관리 키(과정마다 하나, 암호화 저장·저장 전 OpenRouter 확인)와 학습자별 키 발급·한도·회수(`/api/courses/<id>/keys`), 과정 옵션 "OpenAI 호환 이름도 넣기"(켜면 학습자 .env 에 OPENAI_API_KEY·OPENAI_BASE_URL). 과정 설정의 RunPod 관리 키 칸은 없앴어요. DB 마이그레이션 `0013_course_keys`(앞으로만).
- CI(GitHub Actions `ci.yml`): 빠른 검사(Node 22·24 — tsc·lint·vitest·서드파티 고지·공개 내보내기 유출 검사) + 플랫폼 행렬(macOS arm64·x64, Linux x64·arm64, Windows x64 — client pytest 3.11·3.14, 번들·wheel 빌드, 설치 시험, wheel 아티팩트). 게시 단계 없음
- 설치 시험 `scripts/ci/install-e2e.mjs`: 강사 한 줄(로컬 wheel) → 서버 → 수강생 한 줄(uv 없는 PC 모양)로 자리 등록·터널 연결까지
- client: 터널이 연결되면 "강사 서버와 실습 연결이 됐어요." 한 줄
- 자리 대시보드에서 강사·보조강사가 교육생 자리를 폐기할 수 있어요(`DELETE /api/courses/<id>/seats/<labId>`) — 자리 토큰이 무효가 되고 터널이 끊겨, 교육생은 연결 명령을 다시 실행해 앉아야 해요.
- 업로드 저장 공간 한도: 학습자는 과정마다 사람당 합계 `AXLAB_UPLOAD_QUOTA_MB`(기본 500), 과정 전체 합계 `AXLAB_COURSE_QUOTA_MB`(기본 5120). 넘으면 413 과 '저장 공간 한도를 넘었어요'.
- 착석 고지: 페어 화면·`/join` 스크립트·Python client 가 "자리에 앉으면 이 과정의 강사·보조강사가 이 PC 의 실습 환경(코드·터미널)을 내 계정 권한으로 열어 볼 수 있어요"를 보여 줘요.
- `scripts/build-server-bundle.mjs --help`, 모르는 인자는 종료 코드 2.
- 라이선스: Apache-2.0(`LICENSE`·`NOTICE`, © 2026 주식회사 똑똑한청년들), npm·PyPI 패키지 메타데이터(`license`, PEP 639 `license-files`)
- 서드파티 고지 `THIRD_PARTY_NOTICES.md`(npm 운영 의존성·Python client/server extra·글꼴·pdf.js 자산, 원문 포함, copyleft·알 수 없음 표시) — `node scripts/third-party-notices.mjs`, `--check` 와 테스트로 lock 과 맞는지 확인. 서버 번들·Docker 이미지·wheel 에 담김
- 앱 "오픈소스 라이선스" 화면 `/licenses`(로그인 화면 바닥글·계정 메뉴)
- 운영 설정 파일 `axlab.yaml`(`AXLAB_DATA_DIR`, `AXLAB_CONFIG`): 운영자·개인정보 보호책임자·약관/처리방침 주소·최소 나이·보관 안내·로그인 공지 + 서버·로그인 설정 일부(환경 변수가 이김). 형식 오류는 한국어로 알리고 시작하지 않음, 처음 실행 때 주석 처리된 예시(0600) 생성 — `axlab.example.yaml`
- 가입 동의: 약관·처리방침·최소 나이를 설정하면 첫 설정·강사 가입·외부 로그인 첫 로그인에 동의 칸, 서버가 강제하고 동의 시각·주소·판을 계정에 기록(`POST /api/consent`)
- 로그인·첫 설정 화면 바닥글(운영자·개인정보 보호책임자·보관 안내·약관 링크)과 공지
- 문서: 개인정보 항목 목록(`docs/privacy-data-inventory.md`), 운영자용 처리방침 템플릿(`docs/privacy-notice-template.md`)
- 한 줄 설치: 강사 PC `uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"`(uv 없으면 공식 uv 설치 프로그램 + 같은 줄 — README "빠른 시작") → 배너에 LAN 주소·첫 설정 코드·수강생 한 줄. 수강생 PC `curl -fsSL http://<강사IP>:<포트>/join | sh` / Windows `irm http://<강사IP>:<포트>/join.ps1 | iex` → uv(없으면 고정 버전 설치) → 서버와 같은 버전의 client(의존성 고정 목록) → 페어링 주소
- `axlab server`(server extra 가 있으면 명령 없는 `axlab` 도): Node 런타임 `nodejs-wheel-binaries` 24.19.0 + OS·아키텍처별 서버 번들 `axlab-server`(Next standalone + esbuild `server.mjs`), 데이터 `~/axlab-data`(0700, `AXLAB_DATA_DIR`·`--data-dir`), `--port`·`--host`
- `scripts/build-server-bundle.mjs`: 번들 → 고정 Node 로 기동 시험(`/setup` 200·`/join`·`/api/version`) → wheel(`dist/wheels/`), 플랫폼 태그 행렬(macOS arm64·x64, Linux glibc x64·arm64, Windows x64 — 각 플랫폼에서 빌드)
- `/join`·`/join.ps1`(서버 주소 = `AXLAB_PUBLIC_URL` 또는 허용 모양의 Host, 그 밖 400), `AXLAB_CLIENT_SPEC`(개발 전용 로컬 wheel 시험), 옛 uv(고정 버전 미만)면 고정 버전 설치, Python `>=3.11,<3.15`
- 교육장 주소 고르기: 기본 경로 주소 먼저, VM 브리지·VPN·컨테이너 브리지는 뒤로(배너에 후보 전부·인터페이스 이름) — 설정 주소·수강생 한 줄·실습 출처가 같은 주소
- 프로토타입 화면 5종 이식(Next.js 15), 브랜드 AXLAB, KST 시각 처리
- SQLite/Drizzle 저장, Better Auth(강사·명단 계정·PIN 익명·외부 OIDC), 첫 실행 설정(설정 코드)
- 과정·소속·PIN 입장(다층 시도 제한), 명단(CSV·강사 지정 비밀번호·계정 소유)
- 퀴즈(서버 채점·정답 비공개·임시 저장·마감 강제 제출), 자료(PDF·HTML 교안, 샌드박스)
- 커스텀 서버 + socket.io 소통(채널·DM·스레드·반응), 과정 기능 on/off 서버 강제, 표시 이름 변경
- Docker 배포 이미지(`deploy/Dockerfile`), 시작 시 설정 경고
- 실습 릴레이(server): 교육생 PC client 가 바깥으로 붙는 터널(`/tunnel`, 바이너리 프레임·스트림 흐름 제어·device 토큰), 자리 등록·페어링·착석(`/pair`), 자리마다 다른 출처의 실습 화면(LAN 포트 `AXLAB_LAB_PORT_RANGE` 또는 자기 도메인 `AXLAB_LAB_DOMAIN`), 실습 티켓·실습 쿠키, `GET /api/version`
- 학습 화면 실습 칸(내 착석의 IDE, 착석 없으면 강사 서버의 한 줄(`curl -fsSL <주소>/join | sh` / `irm <주소>/join.ps1 | iex`) 안내, 실습 화면이 거절되면 새 티켓 한 번)·강사 자리 대시보드(자원·연결 상태, 보기·열기, "강사가 보고 있음" 띠)
- 교육생 PC client(`axlab client join|status|leave`, PyPI `axlab[client]`): 자리 등록·페어링 주소 열기, 실습 터널(백오프 재연결·흐름 제어·닫힘 코드 처리), 로컬 IDE HTTP·WebSocket 중계, 자원 보고. Python 패키지 버전은 서버와 같은 번호(0.2.0), Python `>=3.11,<3.15`
- client IDE 실행: 앉은 사람 폴더(`~/axlab/<과정>/<사람>/`)에서 Jupyter(기본, client extra)·VS Code `code serve-web`·code-server 를 띄우고 사람이 바뀌면 바꿔 띄움, 착석이 끝나면 끔. `--ide` 생략 시 설치된 것 자동 감지. IDE 토큰은 client 만 알고 브라우저로 가지 않음, client 가 어떻게 끝나도 IDE 가 남지 않음. macOS·Linux 에서는 IDE 의 HTTP 서버가 TCP 포트를 열지 않음(Unix 소켓 — Jupyter 커널은 127.0.0.1 ZMQ·HMAC 서명), 사람별 IPython·터미널 기록·VS Code 확장·Jupyter 커널 목록
- client `--pass-env NAME`(사내 인증서·프록시 등 교육생이 고른 환경 변수만 IDE·커널로)
- 문서: 교육생 사용법·문제 해결(`cli/python/README.md`), 설치자용 실습 화면 출처 설정(LAN 포트·자기 도메인 + Caddy/Traefik 예, Docker 포트 — `docs/okf/operations.md`)
- 공개 배포 내보내기 `pnpm export:public <폴더>`(`scripts/export-public.mjs`): 커밋된 트리에서 `.publicignore` 경로·`axlab-internal` 구간을 빼고 유출 검사(사내 주소·토큰 모양 등) 후 깨끗할 때만 씀, 예외 `.publicleak-allow`
- 문서: 영문 `README.en.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`(Contributor Covenant 2.1), GitHub 이슈·PR 템플릿
- Docker Compose 예시 `deploy/compose.yml`(교육장 LAN — 서버 포트 + 실습 포트 범위 같은 번호, 데이터 볼륨)

### Changed
- `axlab-server` macOS wheel 태그를 `macosx_13_0_*` 로 — Node 런타임(nodejs-wheel-binaries 24.19.0)이 macOS 13 이상만 지원해요.
- 서버를 시작할 때마다 데이터 폴더(`AXLAB_DATA_DIR`)가 그룹·다른 사용자에게 열려 있으면 0700 으로 고치고, 고칠 수 없으면 경고해요(POSIX).
- `AXLAB_SECRET` 이 32자보다 짧으면 시작할 때 경고해요.
- 첫 설정: 서버를 띄운 PC 의 브라우저(`http://localhost:<포트>/setup`, 프록시 없음)에서 열면 설정 코드를 묻지 않음 — 다른 PC·공개 주소(`AXLAB_TRUST_PROXY=true` 또는 이 PC 가 아닌 `AXLAB_PUBLIC_URL`)·리버스 프록시 경유·Host/Origin 이 localhost 가 아닌 요청(DNS 리바인딩)은 그대로 코드 필요
- 계정 로그인 탭의 안내 문장을 없앰(강사 가입 폼 안내만 남김)
- `js-yaml` 4.3.2 를 운영 의존성으로(이미 lock 에 있던 버전)
- 의존성 갱신(모두 정확한 버전, 올라온 지 14일 지난 것만): Next.js·eslint-config-next 15.5.4→16.4.2, React·React DOM 19.1.0→19.3.1,
  TypeScript 5.9.3→6.0.3, ESLint 9.39.5→10.13.0(flat config — eslint-config-next 16 을 바로 씀, `@eslint/eslintrc` 제거),
  pdfjs-dist 5.7.284→6.4.299, @types/node 20→22.20.5, @types/yauzl 2.10.3→3.4.0, ws 8.22.0, zustand 5.0.15, vite 8.3.4(직접 고정), pnpm 10.34.7
- TypeScript 7.0.2 는 보류: typescript-eslint 8.x 가 TS 7(네이티브 컴파일러, 기존 JS API 없음)을 지원하지 않아 `pnpm lint` 가 멈춤
- Python(client): `exclude-newer` 14일 기준으로 다시 풀어 websockets 17.3→17.2 등 전이 의존성 재해석, `/join` 고정 목록 재생성
- 학습 화면 PDF 교안은 pdf.js 6 이 그린다 — 최소 브라우저 Chrome 125·Safari 18(AbortSignal.any·CSS light-dark() 필요)
- React Compiler 규칙(eslint-plugin-react-hooks 7)에 맞춰 렌더 중 ref 쓰기·effect 안 setState 를 useEffectEvent·useSyncExternalStore·렌더 중 상태 조정으로 바꿈(동작 같음)
- 서버 번들: Next 16(Turbopack) standalone 의 외부 패키지 별칭 링크(`.next/node_modules/better-sqlite3-<해시>`)를 원래 패키지를 다시 내보내는 작은 패키지로 바꿔 담음
- 서버·`axlab`·`axlab-server`·`@axlab/cli` 가 같은 버전 번호를 씀. package.json engines `22.x || 24.x`
- 수강생 한 줄에서 `AXLAB_IDE=vscode|code-server|jupyter` 로 IDE 고르기(고정 설치 그대로), 자리 IDE·실습 칸 이름은 client 가 알린 것, 자리 카드에 디스크, `/lab/<id>` → `/lab/<id>/` 는 서버가, 최저 client 0.2.0, 미페어 자리 재등록은 백오프로 계속
- 학습 화면 실습 칸의 연결 안내와 client 의 버전 불일치 안내가 한 줄 설치 명령(`curl … /join | sh`, Windows `irm … /join.ps1 | iex`)을 가리킨다
- `axlab open`·`https://axlab.run` 기본값·Homepage 제거(axlab.run 은 관리형 플랫폼 이름 — OSS 아님). npm `@axlab/cli` 는 버전·설치 안내만
- 리팩토링: 비동기 scrypt, 공통 제한기, N+1 제거(DM·첨부·CSV·퀴즈 sweep), store 도메인 분리
- README 를 제품 안내로 다시 씀(요구 사항·빠른 시작·첫 설정·수업 흐름·데이터/백업/업그레이드/삭제·접속 문제·보안 안내), 개발 내용은 `CONTRIBUTING.md` 로
- 지원 플랫폼 표기: 서버 macOS 13 이상(Node 런타임 wheel 하한), Windows 10 이상 x64, Linux glibc x64·arm64
- PyPI 메타데이터: 저작자 DDOK Inc.(contact@ddok.ai), 프로젝트 주소·분류자, `axlab-server` Python `>=3.11,<3.15`, `axlab` sdist 에서 테스트·`uv.lock` 제외. npm `@axlab/cli` 는 v1 에서 게시하지 않음(`"private": true`)
- 외부 로그인 중개("AXLAB 계정으로 로그인")는 OSS 범위에서 뺌 — 외부 로그인은 공개 도메인 또는 같은 망의 사내 IdP 로
- `.env.example`·`axlab.example.yaml`: `AXLAB_ALLOW_SIGNUP` 은 `true` 일 때만 추가 강사 가입, 첫 강사는 늘 `/setup`
- 개인정보 처리방침 템플릿: 처리 근거·필수/선택, 쿠키 설치·거부 방법, 열람청구 부서, 파기 절차·방법, 강사의 실습 환경 원격 열람 고지

### Fixed
- Windows: 작업 폴더와 서버 번들이 다른 드라이브면 `/setup` 등이 500(Next 가 드라이브 붙은 경로를 이어 붙임) — 번들 폴더로 cwd 를 옮김(상대 경로 환경 변수는 먼저 절대 경로로)
- 서버 번들 빌드의 기동 시험이 배너 문구 변경 뒤로 늘 시간 초과로 실패하던 것, 빈 포트를 6만대로 고르면 기본 실습 포트 범위가 65535 를 넘어 서버가 시작을 거절하던 것
- client: IDE 경비가 IDE 를 띄운 직후 끄기 신호를 받으면 IDE 가 고아로 남던 것(착석이 빠르게 바뀔 때 IDE 둘이 겹침)
- client: 막 뜨는 IDE 자식 프로세스의 소켓을 잠깐 못 읽으면(AccessDenied) 바로 포기하던 것 — 짧게 다시 확인
- `axlab` sdist 에 `.venv` 아닌 이름의 가상 환경이 들어가 빌드가 실패하던 것(`.venv*/` 제외)
- 서드파티 고지 확인이 macOS 전용 패키지(fsevents)가 없는 Linux·Windows 에서 실패하던 것
- 저장소 줄 끝 LF 고정(`.gitattributes`)
- 첫 설정 `POST /api/setup` 의 localhost 설정 코드 생략은 loopback Origin 이 있을 때만 — Origin 없는 요청은 설정 코드가 필요해요.
- 의존성 취약점: tornado 6.6(GHSA-pcg2-g6cj-q92c·GHSA-pw9p-v7r6-gx4p·GHSA-r4j5-9xpp-3985), certifi 2026.10.18(PYSEC-2026-4320), esbuild 0.25.12(GHSA-67mh-4wv8-2f99, drizzle-kit 경유).
- Better Auth 라우트의 요청 복제(`withAuthClientIp`)가 다른 런타임의 Request 에서도 동작(Node 25 의 `#state` 500)

### Security
- pnpm `minimumReleaseAge`(14일)를 `pnpm-workspace.yaml` 에 다시 켬. 예외는 better-auth 1.7.14 묶음(버전 단위)뿐
- 실습 응답에서 `Clear-Site-Data`·`Service-Worker-Allowed`·`NEL`·`Report-To`·`Reporting-Endpoints`·`Alt-Svc` 를 버림(교육생 IDE 응답이 강사의 LMS 쿠키를 지우거나 서비스 워커 범위를 넓히지 못하게)
- 터널 제어 프레임 한도(128KB, 앉지 않은 자리 8KB — 넘으면 1009)·stats 8KB·앉은 자리만·자리마다 5초에 하나. client 도 같은 한도로 보내기 전에 막음
- LAN 실습 포트를 놓은 뒤 12시간 동안 다른 자리에 주지 않음(포트 장부 DB `lab_ports`, 재시작해도 유지) — 출처별 브라우저 상태가 다른 자리로 넘어가지 않게. DB 마이그레이션 0008(앞으로만)
- 평문 LAN(http) 위험을 서버 배너 한 줄·README·운영 문서에 명시(같은 Wi-Fi 의 누구나 강사 세션·실습 쿠키·자리 토큰을 엿보고 `/join` 을 바꿔칠 수 있음 — 믿을 수 있는 망, 가능하면 https `AXLAB_PUBLIC_URL`)
- 서명 httpOnly 세션, Origin 검사(소켓), 로그인 시도 제한 IP 위조 방지, 교안 sandbox·서명 키
- 상태 변경 HTTP 라우트 Origin 검사, 클릭재킹 머리글, https LMS 쿠키 `__Host-`, 같은 사이트 쿠키 던지기 방어(https 는 `__Host-` 세션 겹침만 로그아웃, 지우는 Set-Cookie 12KB 예산)
- client: IDE 토큰 브라우저 비노출, 자식 환경 변수 허용 목록(Windows 시스템 변수 보강), client 가 SIGKILL 돼도 경비가 IDE 트리와 비밀 폴더를 정리, 긴 TMPDIR 이면 짧은 /tmp 비밀 폴더(sun_path)
- Docker 베이스 이미지를 버전 태그 + digest 로 고정(`node:22.23.4-alpine3.24@sha256:…`), `.dockerignore` 에 빌드 산출물·내부 문서 추가

### Migration
- DB 마이그레이션 0009: `users` 에 `consent_at`·`consent_terms_url`·`consent_privacy_url`·`consent_min_age`·`consent_version`(앞으로만, 기존 행은 null)
- DB 마이그레이션 0008: 실습 포트 장부 `lab_ports`(앞으로만)

### Removed
- 쓰지 않는 Next 기본 SVG(`public/next.svg` 등 5개).
