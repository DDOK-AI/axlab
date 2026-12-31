# Changelog

형식: [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/), 버전: [SemVer](https://semver.org/lang/ko/). 서버·client·CLI 는 같은 번호를 함께 올린다.

## [Unreleased]

## [1.0.1] - 2026-12-31

> 1.0.0 client 도 이 서버에 붙는다. 데이터 구조는 바뀌지 않았다.

### Changed

- 강사의 '자리' 화면을 **강의실** 화면으로 바꿨다. 카드 목록 대신 교탁 앞에 수강생 책상이 놓이고, 순서는 PC 이름으로 고정된다. 설치 중·실패·끊김은 책상에 바로 보이고 PC 정보와 자리 폐기는 '자세히' 안에 있다.
- 화면 문구를 다듬었다. '교육생'과 '학습자'로 섞어 쓰던 말을 '수강생'으로 모으고, 띄어쓰기와 어려운 표현을 고쳤다.
- PyPI 의 `axlp` 소개 글을 짧게 새로 쓰고, 자세한 내용은 `docs/client-reference.md` 로 옮겼다.
- Mac 전용 시험 스크립트 `scripts/ci/mac-arm64.sh` 를 `scripts/ci/platform.sh` 로 바꾸고 Intel Mac(Rosetta)·Linux x64·arm64 에서도 돌게 했다.

## [1.0.0] - 2026-12-30

> 첫 공개 릴리스. 게시한 적 없는 0.2.0 개발분을 포함한다. 강사 PC용 설치 패키지는 Windows x64, macOS arm64·x64, Linux glibc x64·arm64 용이 있다(macOS·Linux 는 2026-12-31 에 같은 태그에서 빌드해 더했다). 서버·Python client·서버 번들·npm 안내 패키지는 같은 번호.
> 이 릴리스 전의 client(0.x)는 터널 규약이 달라 붙지 않는다 — 교육생은 강사 서버의 한 줄로 client 를 다시 설치한다(아래 Changed 의 터널 규약 2).

### 공개 전 마지막 변경 (2026-11-08 이후)

아래 Added 절의 RunPod 설명 가운데 이미지 6종·GraphQL 부분은 이 변경으로 바뀌었다.

#### Changed
- **이름을 AXLAB 에서 AXLP(AX Learning Platform)로 바꿨다.** 패키지 `axlp`·`axlp-server`, 명령 `axlp`, 환경 변수 `AXLP_*`, 설정 파일 `axlp.yaml`, DB `axlp.db`, 데이터 폴더 `~/axlp-data`, HTML 교안 메시지 `axlp:*`. 옛 이름은 읽지 않는다 — 옛 이름으로 띄운 서버가 있으면 환경 변수·파일 이름을 바꿔야 이어서 쓸 수 있고, 다른 이름으로 만든 HTML 교안은 메시지 이름을 고쳐야 쪽 맞추기가 된다.
- **RunPod 연동을 REST v2(`https://api.runpod.io/v2`)로 옮겼다.** RunPod 가 REST v1 을 2026-11-15 에 닫았다. GraphQL 도 쓰지 않는다. 시험용 주소 환경 변수는 `AXLP_RUNPOD_API` 하나(`AXLP_RUNPOD_GRAPHQL`·`AXLP_RUNPOD_REST` 제거).
  - CPU 파드 디스크는 10~20GB, 네트워크 볼륨은 10GB 부터(RunPod v2 규칙). 전에 저장한 값은 이 범위로 읽는다.
  - CPU 재고가 없으면 다른 CPU 종류로 넘어간다. 호출 한도(429)에 걸리면 기다렸다 다시 한다. `ERROR` 상태가 된 파드도 지운다.
  - 만든 지 5분이 안 된 볼륨을 지우려 하면 까닭을 알려 준다.
- RunPod 실습 이미지: Jupyter·VS Code 이미지를 한 통합 이미지(`lab` — cpu·gpu 2종)로 합쳤다. 한 파드가 JupyterLab(8888)과 code-server(8080)를 함께 띄우고, 학습 화면 실습 칸의 **Jupyter / VS Code 탭**으로 오간다(열어 둔 화면은 유지, 마지막에 쓴 도구는 브라우저가 기억). 준비됨·활동 확인은 두 도구를 모두 묻는다. 과정 만들기 창에서 실습 환경(Jupyter/VS Code) 선택을 뺐다.
- 과정 만들기: 입장 PIN 칸(선택) — 비우면 6자리를 자동으로 만들고, 넣으면 그 번호로 만든다(겹치면 409, 6자리가 아니면 400).

- RunPod 실습 이미지의 빌드 소스를 `deploy/runpod-images` 에 넣었다.
- 시험과 PyPI 게시를 GitHub Actions 대신 사내 장비에서 한다. 워크플로(`ci.yml`·`release.yml`)를 뺐다. Mac 시험은 `scripts/ci/mac-arm64.sh`.
- Python 최소 버전을 3.11 에서 **3.11.5** 로 올렸다(client·server). 낮은 버전만 있는 PC 에서는 한 줄 명령이 새 Python 을 받는다.
- README 를 다시 쓰고 실제 화면 그림을 넣었다. 강사·수강생·운영자·개발자 가이드를 `docs/wiki/` 에 두고 GitHub 위키로 게시한다(`scripts/build-wiki.mjs`).

#### Security
- 알려진 취약점이 있는 의존성을 올렸다: next 16.4.2→16.4.6, better-auth 1.7.14→1.7.30, ws 8.22.0→8.23.2, engine.io 6.6.11→6.6.13, semver 7.8.6·6.3.2, vite 8.3.8, tornado 6.6.2, soupsieve 4.1.5(3.11.5 미만에서 쓰이던 2.10 은 없앴다), 개발 도구가 쓰는 cross-spawn 7.0.6→7.1.2. 모두 올라온 지 14일이 지난 버전이고, better-auth 의 14일 예외는 없앴다.
  - better-auth 1.7.30 에 맞춰 외부 로그인 공급자 재시도(시작 때 discovery 가 늦은 경우)를 고치고 시험을 더했다.

#### Removed
- AI 도구(Claude Code·Codex)를 미리 담은 RunPod 이미지(`codeserver-ai`)를 목록에서 뺐다 — 재배포·수정 허용 여부가 확인되지 않았다(`docs/okf/known-limits.md`). 쓰고 싶은 교육생은 파드에서 직접 설치해 본인 계정으로 로그인한다.

#### Fixed
- 1MB 를 넘는 WebSocket 메시지에서 실습 연결이 끊기던 문제(1009) — Jupyter 의 큰 출력(그림·대화형 그래프), code-server 확장 전체. 큰 메시지를 조각으로 나눠 보낸다(메시지 32MB 까지). **터널 규약 3** — 이전 client 는 붙지 않으니 교육생은 한 줄 명령을 다시 실행한다.
- 실습 포트를 옆 포트로 옮기는 동안 포트 진단(`ready`)이 "없음"을 돌려주던 문제.
- code-server 4.151 이 빈 설정 파일 때문에 바로 끝나던 문제.
- 실습 화면의 VS Code 웹뷰(노트북 출력·미리보기)가 `frame-ancestors` 에 막히던 문제. 평문 http 에서는 VS Code 가 웹뷰를 열지 않으므로 실습 칸에 안내를 보인다.
- 자리 화면의 자료 버전·패키지 상태가 옛 값에 멈출 수 있던 문제 — 5초 안에 온 보고를 버리지 않고 마지막 것을 반영한다.
- 소스 설치(`pnpm install`)가 컴파일러 없는 PC 에서 better-sqlite3 빌드로 실패하던 문제 — 패키지에 든 바이너리를 쓴다. Docker 이미지 빌드에서도 컴파일러를 뺐다.
- 서드파티 고지: 라이선스를 알 수 없던 pdf.js QuickJS 실행기(MIT)의 원문을 채우고, 알 수 없는 항목이 남으면 고지 생성이 멈추게 했다. "검토가 필요한 라이선스" 표를 "조건이 붙은 라이선스와 지키는 방법"으로 정리했다.

### Added
- 교안 바꾸기·지우기 전 판서 삭제 확인: 지금 교안에 판서가 있으면 "공유 판서 N획, 교육생 개인 필기 M명" 이 지워진다고 확인 창으로 먼저 알린다(`GET /api/courses/<id>/slides/ink-loss`, 직원만·개인 필기는 합계만). 서버도 교안 올리기·교안 삭제·교안 파일 삭제에 `?confirmInkLoss=true` 를 요구해 다른 client 가 조용히 지우지 못하게 하고(409 + 개수), 지워질 때 감사 `ink.cleared_by_deck_replace` 를 남긴다
- RunPod 실습: 과정 실습 방식(교육생 PC / RunPod)·RunPod 설정(이미지 6종·GPU 종류·디스크·작업 보존 S3/네트워크 볼륨/없음·비용 안전장치)·RunPod 관리 키(연결 시험 GraphQL `myself`, 암호화 저장). RunPod 호출은 `Authorization: Bearer` 머리글만. DB 마이그레이션 `0016_runpod`(앞으로만 — `course_keys` 에 `provider` 칸, 기존 키는 `openrouter`)
- RunPod 실습: 파드에 실습 자료·pyproject.toml·uv.lock·작업 스냅샷을 서명 주소로만 전달 — S3 보존이면 SigV4 presigned URL(7일, 교육생별 `axlp/<과정>/<교육생>/workspace.tar.gz`, 의존성 없이 직접 구현·AWS 시험 벡터 검증, MinIO·R2 경로 스타일), 아니면 `AXLP_PUBLIC_URL` 의 서명 주소 `GET /api/runpod/fetch/<token>`(버전 고정·7일), 둘 다 없으면 보내지 않음(공개 주소는 https·공개 호스트만). 자료·pyproject 가 바뀌면 S3 로 미리 올리고, 50MB 넘는 자료는 파드 열기가 기다리지 않는다. 공개 주소는 바뀐 뒤 이전 버전을 24시간 더 내준다. RunPod 과정 실습 환경 파일 올리기(`PUT/DELETE /api/courses/<id>/runpod/pyproject`, 없으면 실습 패키지 프리셋으로 최소 pyproject(`requires-python >=3.12`, base 프리셋은 없음 — Jupyter·ipykernel·torch 는 이미지 것)), S3 연결 시험(`POST /api/courses/<id>/runpod/s3-test`). DB 마이그레이션 `0017_runpod_pyproject`(앞으로만)
- RunPod 실습: 교육생 파드 수명 — 학습 화면 `실습 열기`(본인)·정지(본인·강사·보조)·강사 `실습 시작`·`모두 시작`(명단 계정 + 들어와 있는 PIN 교육생, 4개씩, 교육생별 결과)·`모두 종료`, GPU 목록 순서대로 재고 시도 + "커뮤니티 클라우드도 시도", 교육생별 네트워크 볼륨(처음 열 때 만들고 그 데이터센터에만 파드, 강사가 지움), 정지 = 파드 삭제. 비용 안전장치 기본 켜짐(유휴 30분·과정 예산 $50·동시 50·최대 8시간·교육생 직접 열기 꺼짐), 정리기(30초)·RunPod 목록 맞추기(시작·10분마다, 고아 `axlp-<서버 id>-` 파드 삭제·강사 알림), 예약 실습 시간(KST 한 번·매주, 시작 10분 전 미리 열기, 놓친 시작·끝 적용), 감사 `runpod.*`
- RunPod 실습: 실습 칸이 파드 주소(`https://<podId>-<포트>.proxy.runpod.net`)를 그대로 띄움 — 토큰·비밀번호 없음(사용자 결정, 받아들인 노출은 README "RunPod 실습"). 파드 env `LMS_ORIGIN`·`CS_TRUSTED_ORIGINS` = 연 AXLP 출처. 1분마다 Jupyter `/api/status`·code-server `/healthz` 로 활동 확인, 준비 판정(10초 넘게 떨어진 두 정상 응답)과 준비 감시(CPU 6분·GPU 15분 뒤 한 번 다시 열기)
- RunPod 실습 화면: 과정 설정 실습 환경(방식 카드, 이미지 셀렉트 박스, GPU 순서, 디스크, 보존 3카드·S3 연결 시험·데이터센터, 비용 안전장치, 자료 전달 안내, pyproject 올리기, 예약), 학습 화면 실습 칸(진행 단계·iframe·꺼짐·오류·보존 없음 경고), 자리 화면 RunPod 보기(상태·GPU·클라우드·가동 시간·추정 비용·열기·정지, 누적 추정/예산)
- RunPod 실습: 남은 자원이 늘 보이고 끌 수 있게(최종 리뷰) — 자리 탭 "실습 볼륨"(볼륨이 있으면 보존 방식·실습 방식과 상관없이, 과정에서 빠진 교육생 표시, 한 명·모두 지우기), 교육생 PC 방식으로 바꾼 뒤에도 남은 파드·볼륨이 있으면 요약·`모두 정지`·실습 볼륨 띠, 교육생 PC 로 바꿀 때 켜진 파드가 있으면 확인 뒤 함께 모두 정지. 맞추기가 `axlp-<서버 id>-vol-` 볼륨을 나열해 기록에 없는 볼륨을 이름으로 주인을 짐작해 붙이거나 `runpod_orphan_volumes` 에 적고(저절로 지우지 않음) 서버 관리자 `/admin` 에 목록·지우기, 과정에서 빠진 교육생·기록 없는 볼륨은 강사 알림 `volume_orphan`·감사 `runpod.volume_orphan_notice`(하루 한 번)·서버 시작 경고. 볼륨 만들기 응답을 못 받으면 이름으로 찾아 기록. 정리기가 파드를 끄지 못하면 강사 알림 `stop_failed`·감사 `runpod.stop_failed`(10분에 한 번), 켜진 파드가 있는데 RunPod 키가 없거나 풀 수 없으면 시작·맞추기 때 경고(`key_problem`)와 자리 탭 경고 띠. DB 마이그레이션 `0021_runpod_orphan_volumes`(앞으로만)
- 문서: README "RunPod 실습"(준비물·이미지·보존 3방식 장단점·자료 전달·비용 안전장치·예약), 이미지 digest 표(`docs/okf/operations.md`), 실파드 수동 확인 체크리스트·기록 `docs/runpod-manual-e2e.md`
- 판서 색·굵기 직접 고르기: 펜·형광펜·텍스트마다 따로(직선·네모는 펜), 색은 기본 8색 + 최근 색 6개 + 직접 고르기(색 선택기·#RRGGBB 입력), 굵기는 빠른 굵기 셋 + 슬라이더(펜 1–24·형광펜 8–48px) + 미리보기, 텍스트는 S·M·L·XL. 사람마다 이 브라우저에 기억, 학습자 내 필기에도 굵기. 저장·전송 모양 그대로
- 판서 필기감: 한 프레임에 합쳐진 포인터 중간 표본(getCoalescedEvents)까지 모두 쓰고 1€ 필터로 떨림만 거름(240Hz 시뮬레이션: 일정 속도 지연 약 0.4–0.5px, 멈췄다 출발한 처음 100ms 최대 약 1.1–2.2px, 손을 떼면 실제 뗀 자리로 끝남), 그리는 중인 획은 저지연 위 캔버스에만 프레임마다 그리고(확정 획 전부를 다시 그리지 않음 — 받는 쪽도 진행 중 캔버스 분리), 예측 표본(getPredictedEvents)은 미리보기 꼬리에만, 확정 단순화 허용 오차를 0.0006→0.00045 로 줄여 손 뗄 때 곡선이 납작해지거나 튀지 않음(확정 크기 약 15% 늘어남), 형광펜은 확정 순간 겹쳐 진해지지 않음, 펜을 쓰는 동안 손바닥 터치·두 손가락 터치 무시. 판서 CSS 는 자동 생성 `screens/main.css` 에서 손으로 관리하는 `src/styles/ink.css` 로 옮김(`pnpm design:css` 를 돌려도 사라지지 않음 — 시험). 저장·전송 모양은 그대로(옛 획도 똑같이 그려짐)
- 강의 판서: PDF·HTML 교안 위에 떠 있는 판서 도구막대(펜·형광펜·직선·네모·텍스트·지우개·선택, 색·굵기, 끌어서 옮기기·가장자리 붙기·접기). 강사(와 자료·공지 권한 보조강사)의 공유 판서는 수강생에게 실시간으로(그리는 중인 획까지), 수강생은 자기만 보는 개인 필기. 실행 취소/다시(Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z), 도구 단축키 V·P·H·L·R·T·E(한글 입력 상태에서도 키 자리로), 수강생의 "강사 판서 보기"·"강사 따라가기" 스위치, 쪽마다 판서 다시보기(교안 위 재생). 교안을 바꾸면 그 교안의 판서는 지워지고, 과정에서 빠진 사람의 개인 필기도 지워짐. DB 마이그레이션 `0015_annotations`(앞으로만)
- 실습 자료: 강사가 올린 파일·zip 을 서버가 `materials.tar.gz` 로 묶고(과정마다 최신 하나, 버전), 앉은 자리의 client 가 받아 작업 폴더에 **없는 파일만** 풀어요(교육생이 고친 파일은 덮지 않음). DB 마이그레이션 `0014_course_materials`(앞으로만)
- 과정 환경 변수: 강사가 정한 이름·값(암호화 저장, 값은 강사만 다시 볼 수 있음 — 값 보기는 감사 `course.env_revealed`, 이름만)이 앉은 교육생 PC 의 작업 폴더 `.env` 로 — 학습자별 OpenRouter 키도 함께. 교육생이 직접 만든 `.env` 가 있으면 건드리지 않고 `.env.axlp` 에 쓰고 자리 카드에 한 줄로 알려요. 착석이 끝나면(사람 바뀜·자리 비움·client 종료) 그 사람의 관리 `.env`·`.env.axlp` 를 지우고 과정 커널 spec 의 환경 변수를 빼요
- 명단에서 빼면(명단 계정·익명 입장자) 그 사람의 학습자 OpenRouter 키를 자동 회수 — OpenRouter 가 받지 않으면 키 목록에 '회수 대기'로 남아 다시 회수할 수 있어요
- 실습 패키지: 묶음(고정 버전) + 직접 추가(PEP 508 한 줄씩)를 고르면 client 가 과정마다 venv 를 만들어 설치하고 Jupyter 커널·VS Code 인터프리터로 잇고, 설치 상태를 자리 대시보드에 보고. DB 마이그레이션 `0012_course_env_practice`(앞으로만)
- 터널 course 프레임(규약 2): 착석 직후와 과정 설정이 바뀔 때 그 사람 몫의 env·실습 자료·패키지를 client 로
- 감사 기록: 로그인·첫 설정·과정 설정(바뀐 칸 이름만)·명단·자료·교안·퀴즈 공개·착석·자리 폐기·강사의 실습 칸 열기 등을 `audit_events` 에(고치거나 지우는 API 없음, `axlp.yaml` `audit.retention_days` — 기본 365일 — 가 지나면 자동 삭제). 과정 설정 "감사 기록" 탭(강사)·CSV, 서버 관리자 `/admin/audit`, 수강생 학습 화면 "내 실습 칸을 연 기록". DB 마이그레이션 `0010`·`0011`(앞으로만)
- 구조화 로그: 서버 로그를 JSON 한 줄씩 `<데이터 폴더>/logs/axlp.log`(10MB×5 회전, `AXLP_LOG_LEVEL`·`AXLP_LOG_MAX_BYTES`·`AXLP_LOG_FILES`)에, 요청마다 `x-request-id`, 접근 로그는 경로만(쿼리 없음). 비밀번호·토큰·키·설정 코드 모양은 `[가림]`. client 로그 `~/axlp/.logs/client.log`(2MB×3, 같은 가림)
- 과정 비밀값 암호화(서버 비밀에서 HKDF → AES-256-GCM, 과정·용도 AAD): 환경 변수 값·OpenRouter 키
- 내 정보 창(이름 바꾸기·내 계정 정보), 자료 미리보기(이미지·텍스트는 바로, PDF 는 앱 안 pdf.js)
- E2E 스모크 `pnpm e2e`(Playwright, 헤드리스 Chromium — `e2e/smoke.spec.ts`): 빈 데이터 폴더로 첫 설정(localhost) → 과정 → PDF 교안 → 강사 펜 판서 → 다른 브라우저의 PIN 입장 수강생이 판서(저장된 획·실시간 획)를 봄 → 퀴즈 공개·응시·제출 → 강사 응시 현황. CI `e2e` 잡(ubuntu)
- OpenRouter 관리 키(과정마다 하나, 암호화 저장·저장 전 OpenRouter 확인)와 학습자별 키 발급·한도·회수(`/api/courses/<id>/keys`), 과정 옵션 "OpenAI 호환 이름도 넣기"(켜면 학습자 .env 에 OPENAI_API_KEY·OPENAI_BASE_URL). 과정 설정의 RunPod 관리 키 칸은 없앴어요. DB 마이그레이션 `0013_course_keys`(앞으로만).
- CI(GitHub Actions `ci.yml`): 빠른 검사(Node 22·24 — tsc·lint·vitest·서드파티 고지·공개 내보내기 유출 검사) + 플랫폼 행렬(macOS arm64·x64, Linux x64·arm64, Windows x64 — client pytest 3.11·3.14, 번들·wheel 빌드, 설치 시험, wheel 아티팩트). 게시 단계 없음
- 설치 시험 `scripts/ci/install-e2e.mjs`: 강사 한 줄(로컬 wheel) → 서버 → 수강생 한 줄(uv 없는 PC 모양)로 자리 등록·터널 연결까지
- client: 터널이 연결되면 "강사 서버와 실습 연결이 됐어요." 한 줄
- 자리 대시보드에서 강사·보조강사가 교육생 자리를 폐기할 수 있어요(`DELETE /api/courses/<id>/seats/<labId>`) — 자리 토큰이 무효가 되고 터널이 끊겨, 교육생은 연결 명령을 다시 실행해 앉아야 해요.
- 업로드 저장 공간 한도: 학습자는 과정마다 사람당 합계 `AXLP_UPLOAD_QUOTA_MB`(기본 500), 과정 전체 합계 `AXLP_COURSE_QUOTA_MB`(기본 5120). 넘으면 413 과 '저장 공간 한도를 넘었어요'.
- 착석 고지: 페어 화면·`/join` 스크립트·Python client 가 "자리에 앉으면 이 과정의 강사·보조강사가 이 PC 의 실습 환경(코드·터미널)을 내 계정 권한으로 열어 볼 수 있어요"를 보여 줘요.
- `scripts/build-server-bundle.mjs --help`, 모르는 인자는 종료 코드 2.
- 라이선스: Apache-2.0(`LICENSE`·`NOTICE`, © 2026 주식회사 똑똑한청년들), npm·PyPI 패키지 메타데이터(`license`, PEP 639 `license-files`)
- 서드파티 고지 `THIRD_PARTY_NOTICES.md`(npm 운영 의존성·Python client/server extra·글꼴·pdf.js 자산, 원문 포함, copyleft·알 수 없음 표시) — `node scripts/third-party-notices.mjs`, `--check` 와 테스트로 lock 과 맞는지 확인. 서버 번들·Docker 이미지·wheel 에 담김
- 앱 "오픈소스 라이선스" 화면 `/licenses`(로그인 화면 바닥글·계정 메뉴)
- 운영 설정 파일 `axlp.yaml`(`AXLP_DATA_DIR`, `AXLP_CONFIG`): 운영자·개인정보 보호책임자·약관/처리방침 주소·최소 나이·보관 안내·로그인 공지 + 서버·로그인 설정 일부(환경 변수가 이김). 형식 오류는 한국어로 알리고 시작하지 않음, 처음 실행 때 주석 처리된 예시(0600) 생성 — `axlp.example.yaml`
- 가입 동의: 약관·처리방침·최소 나이를 설정하면 첫 설정·강사 가입·외부 로그인 첫 로그인에 동의 칸, 서버가 강제하고 동의 시각·주소·판을 계정에 기록(`POST /api/consent`)
- 로그인·첫 설정 화면 바닥글(운영자·개인정보 보호책임자·보관 안내·약관 링크)과 공지
- 문서: 개인정보 항목 목록(`docs/privacy-data-inventory.md`), 운영자용 처리방침 템플릿(`docs/privacy-notice-template.md`)
- 한 줄 설치: 강사 PC `uvx --python ">=3.11.5,<3.15" "axlp[server]==0.2.0"`(uv 없으면 공식 uv 설치 프로그램 + 같은 줄 — README "빠른 시작") → 배너에 LAN 주소·첫 설정 코드·수강생 한 줄. 수강생 PC `curl -fsSL http://<강사IP>:<포트>/join | sh` / Windows `irm http://<강사IP>:<포트>/join.ps1 | iex` → uv(없으면 고정 버전 설치) → 서버와 같은 버전의 client(의존성 고정 목록) → 페어링 주소
- `axlp server`(server extra 가 있으면 명령 없는 `axlp` 도): Node 런타임 `nodejs-wheel-binaries` 24.19.0 + OS·아키텍처별 서버 번들 `axlp-server`(Next standalone + esbuild `server.mjs`), 데이터 `~/axlp-data`(0700, `AXLP_DATA_DIR`·`--data-dir`), `--port`·`--host`
- `scripts/build-server-bundle.mjs`: 번들 → 고정 Node 로 기동 시험(`/setup` 200·`/join`·`/api/version`) → wheel(`dist/wheels/`), 플랫폼 태그 행렬(macOS arm64·x64, Linux glibc x64·arm64, Windows x64 — 각 플랫폼에서 빌드)
- `/join`·`/join.ps1`(서버 주소 = `AXLP_PUBLIC_URL` 또는 허용 모양의 Host, 그 밖 400), `AXLP_CLIENT_SPEC`(개발 전용 로컬 wheel 시험), 옛 uv(고정 버전 미만)면 고정 버전 설치, Python `>=3.11,<3.15`
- 교육장 주소 고르기: 기본 경로 주소 먼저, VM 브리지·VPN·컨테이너 브리지는 뒤로(배너에 후보 전부·인터페이스 이름) — 설정 주소·수강생 한 줄·실습 출처가 같은 주소
- 프로토타입 화면 5종 이식(Next.js 15), 브랜드 AXLP, KST 시각 처리
- SQLite/Drizzle 저장, Better Auth(강사·명단 계정·PIN 익명·외부 OIDC), 첫 실행 설정(설정 코드)
- 과정·소속·PIN 입장(다층 시도 제한), 명단(CSV·강사 지정 비밀번호·계정 소유)
- 퀴즈(서버 채점·정답 비공개·임시 저장·마감 강제 제출), 자료(PDF·HTML 교안, 샌드박스)
- 커스텀 서버 + socket.io 소통(채널·DM·스레드·반응), 과정 기능 on/off 서버 강제, 표시 이름 변경
- Docker 배포 이미지(`deploy/Dockerfile`), 시작 시 설정 경고
- 실습 릴레이(server): 교육생 PC client 가 바깥으로 붙는 터널(`/tunnel`, 바이너리 프레임·스트림 흐름 제어·device 토큰), 자리 등록·페어링·착석(`/pair`), 자리마다 다른 출처의 실습 화면(LAN 포트 `AXLP_LAB_PORT_RANGE` 또는 자기 도메인 `AXLP_LAB_DOMAIN`), 실습 티켓·실습 쿠키, `GET /api/version`
- 학습 화면 실습 칸(내 착석의 IDE, 착석 없으면 강사 서버의 한 줄(`curl -fsSL <주소>/join | sh` / `irm <주소>/join.ps1 | iex`) 안내, 실습 화면이 거절되면 새 티켓 한 번)·강사 자리 대시보드(자원·연결 상태, 보기·열기, "강사가 보고 있음" 띠)
- 교육생 PC client(`axlp client join|status|leave`, PyPI `axlp[client]`): 자리 등록·페어링 주소 열기, 실습 터널(백오프 재연결·흐름 제어·닫힘 코드 처리), 로컬 IDE HTTP·WebSocket 중계, 자원 보고. Python 패키지 버전은 서버와 같은 번호(0.2.0), Python `>=3.11,<3.15`
- client IDE 실행: 앉은 사람 폴더(`~/axlp/<과정>/<사람>/`)에서 Jupyter(기본, client extra)·VS Code `code serve-web`·code-server 를 띄우고 사람이 바뀌면 바꿔 띄움, 착석이 끝나면 끔. `--ide` 생략 시 설치된 것 자동 감지. IDE 토큰은 client 만 알고 브라우저로 가지 않음, client 가 어떻게 끝나도 IDE 가 남지 않음. macOS·Linux 에서는 IDE 의 HTTP 서버가 TCP 포트를 열지 않음(Unix 소켓 — Jupyter 커널은 127.0.0.1 ZMQ·HMAC 서명), 사람별 IPython·터미널 기록·VS Code 확장·Jupyter 커널 목록
- client `--pass-env NAME`(사내 인증서·프록시 등 교육생이 고른 환경 변수만 IDE·커널로)
- 문서: 교육생 사용법·문제 해결(`cli/python/README.md`), 설치자용 실습 화면 출처 설정(LAN 포트·자기 도메인 + Caddy/Traefik 예, Docker 포트 — `docs/okf/operations.md`)
- 공개 배포 내보내기 `pnpm export:public <폴더>`(`scripts/export-public.mjs`): 커밋된 트리에서 `.publicignore` 경로·`axlp-internal` 구간을 빼고 유출 검사(사내 주소·토큰 모양 등) 후 깨끗할 때만 씀, 예외 `.publicleak-allow`
- 문서: 영문 `README.en.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`(Contributor Covenant 2.1), GitHub 이슈·PR 템플릿
- Docker Compose 예시 `deploy/compose.yml`(교육장 LAN — 서버 포트 + 실습 포트 범위 같은 번호, 데이터 볼륨)

### Changed
- RunPod 실습 이미지 태그 `261102` → `261102b`(`RUNPOD_IMAGE_TAG`): Jupyter 이미지가 처음 열 때 띄우던 "official Jupyter news" 알림을 끔(JupyterLab 설정 기본값 `fetchNews: "false"`·`checkForUpdates: false` — 교육생이 설정에서 다시 켤 수 있음), 커널 표시 이름 `Python 3 (lms)` → `Python 3 (AXLP)`(커널 id `python3` 은 그대로라 노트북 연결은 같음). code-server 이미지는 내용이 `261102` 와 같다. digest 는 `docs/okf/operations.md`
- **터널 규약 2(호환 안 됨)**: 서버와 client 의 규약 번호가 같아야 붙어요. 이 브랜치 전의 client(규약 1)는 서버가 거절하므로 교육생은 강사 서버의 한 줄(`curl … /join | sh` / `irm … /join.ps1 | iex`)로 client 를 다시 설치해야 해요. 같은 번호 안에서는 새 프레임 종류·선택 필드를 더해도 옛 client 가 끊기지 않아요(모르는 종류는 무시)
- 서버 로그: 운영 로그가 콘솔 문장에서 JSON 한 줄씩 `<데이터 폴더>/logs/axlp.log` 로 옮겨졌어요(콘솔에는 사람이 읽는 한 줄도 그대로). 파일 쓰기는 비동기 이어 쓰기 스트림(요청마다 동기 I/O 없음)
- 과정 환경 변수 예약 이름을 client 차단 목록과 맞춤(`TERM`·`TZ`·`LOGNAME`·`IPYTHONDIR`·`HISTFILE`·`LC_*`·Windows 시스템 이름 추가) — 저장은 되는데 교육생 PC 에서 조용히 빠지던 이름을 설정 화면에서 바로 거절
- Docker 이미지는 운영 의존성만 담아요(`pnpm prune --prod` + 선택 peer 로만 닿는 패키지 삭제), 서드파티 고지의 npm 목록도 같은 배포 트리만(164→85)
- `axlp-server` macOS wheel 태그를 `macosx_13_0_*` 로 — Node 런타임(nodejs-wheel-binaries 24.19.0)이 macOS 13 이상만 지원해요.
- 서버를 시작할 때마다 데이터 폴더(`AXLP_DATA_DIR`)가 그룹·다른 사용자에게 열려 있으면 0700 으로 고치고, 고칠 수 없으면 경고해요(POSIX).
- `AXLP_SECRET` 이 32자보다 짧으면 시작할 때 경고해요.
- 첫 설정: 서버를 띄운 PC 의 브라우저(`http://localhost:<포트>/setup`, 프록시 없음)에서 열면 설정 코드를 묻지 않음 — 다른 PC·공개 주소(`AXLP_TRUST_PROXY=true` 또는 이 PC 가 아닌 `AXLP_PUBLIC_URL`)·리버스 프록시 경유·Host/Origin 이 localhost 가 아닌 요청(DNS 리바인딩)은 그대로 코드 필요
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
- 서버·`axlp`·`axlp-server`·`@axlp/cli` 가 같은 버전 번호를 씀. package.json engines `22.x || 24.x`
- 수강생 한 줄에서 `AXLP_IDE=vscode|code-server|jupyter` 로 IDE 고르기(고정 설치 그대로), 자리 IDE·실습 칸 이름은 client 가 알린 것, 자리 카드에 디스크, `/lab/<id>` → `/lab/<id>/` 는 서버가, 최저 client 0.2.0, 미페어 자리 재등록은 백오프로 계속
- 학습 화면 실습 칸의 연결 안내와 client 의 버전 불일치 안내가 한 줄 설치 명령(`curl … /join | sh`, Windows `irm … /join.ps1 | iex`)을 가리킨다
- `axlp open`·`https://axlab.run` 기본값·Homepage 제거(axlab.run 은 관리형 플랫폼 이름 — OSS 아님). npm `@axlp/cli` 는 버전·설치 안내만
- 리팩토링: 비동기 scrypt, 공통 제한기, N+1 제거(DM·첨부·CSV·퀴즈 sweep), store 도메인 분리
- README 를 제품 안내로 다시 씀(요구 사항·빠른 시작·첫 설정·수업 흐름·데이터/백업/업그레이드/삭제·접속 문제·보안 안내), 개발 내용은 `CONTRIBUTING.md` 로
- 지원 플랫폼 표기: 서버 macOS 13 이상(Node 런타임 wheel 하한), Windows 10 이상 x64, Linux glibc x64·arm64
- PyPI 메타데이터: 저작자 DDOK Inc.(contact@ddok.ai), 프로젝트 주소·분류자, `axlp-server` Python `>=3.11,<3.15`, `axlp` sdist 에서 테스트·`uv.lock` 제외. npm `@axlp/cli` 는 v1 에서 게시하지 않음(`"private": true`)
- 외부 로그인 중개("AXLP 계정으로 로그인")는 OSS 범위에서 뺌 — 외부 로그인은 공개 도메인 또는 같은 망의 사내 IdP 로
- `.env.example`·`axlp.example.yaml`: `AXLP_ALLOW_SIGNUP` 은 `true` 일 때만 추가 강사 가입, 첫 강사는 늘 `/setup`
- 개인정보 처리방침 템플릿: 처리 근거·필수/선택, 쿠키 설치·거부 방법, 열람청구 부서, 파기 절차·방법, 강사의 실습 환경 원격 열람 고지

### Fixed
- 출시 전 QA(2026-11-02): 판서 — 쪽 밖 여백까지 끈 획이 통째로 저장 거절되던 문제(점을 쪽 가장자리로 붙임), 도구를 고른 직후 캔버스가 기본 300×150 으로 잡혀 첫 획이 어긋나던 문제. HTML 교안 — 새로 고침·바로 열기 때 교안의 첫 쪽 알림을 놓쳐 쪽 이동·쪽 공유·강사 따라가기가 나타나지 않던 문제. 입장 설정 — 새 과정의 빈 PIN 칸이 처음부터 오류로 보이고, 입장 비밀번호를 넣고 '새 PIN' 을 눌러도 '비밀번호를 먼저' 로 막히던 문제. 계정 로그인 칸에서 Enter 로 로그인. 서버 포트가 사용 중이면 한국어 한 줄 + 종료 코드 1(전에는 스택 두 번·종료 코드 0). 외부 로그인 단추 CSS 를 손으로 관리하는 `src/styles/login-extra.css` 로(디자인 CSS 재생성에 지워지지 않게 — 시험). RunPod 모두 종료 뒤에도 끝난 "모두 시작" 결과 카드가 남던 문제. 교육생 PC client 가 실습 패키지·자료 상태가 바뀌면 30초 주기를 기다리지 않고 바로 보고(짧은 설치도 "설치 중"이 보임), 과정 패키지가 있는 과정은 Jupyter 에 "과정 환경" 커널만(기본 python3 숨김). Better Auth 로그를 서버 로그로 보내고 LAN 모드의 영어 "Base URL is not set" 경고를 뺌. 명단 등록 화면 이름 "CSV"
- client(Windows): 텍스트 파일(.env·kernel.json·settings.json·materials.json·설치 로그)과 화면 출력을 utf-8 로 고정 — 기본 인코딩이 cp1252·cp949 인 Windows 에서 한국어 출력·uv 출력에 `UnicodeEncodeError` 로 죽던 것(정적 검사 시험 포함)
- client: 실습 패키지 설치를 멈출 때 uv 래퍼만이 아니라 프로세스 트리째 종료 — Windows 에서 자손이 출력 파이프를 쥐고 있어 설치 스레드가 멈추지 않던 것
- client: 교육생이 만든 `.env` 를 착석·재연결·설정 저장마다 관리 파일로 덮어쓰던 것
- Windows: 작업 폴더와 서버 번들이 다른 드라이브면 `/setup` 등이 500(Next 가 드라이브 붙은 경로를 이어 붙임) — 번들 폴더로 cwd 를 옮김(상대 경로 환경 변수는 먼저 절대 경로로)
- 서버 번들 빌드의 기동 시험이 배너 문구 변경 뒤로 늘 시간 초과로 실패하던 것, 빈 포트를 6만대로 고르면 기본 실습 포트 범위가 65535 를 넘어 서버가 시작을 거절하던 것
- client: IDE 경비가 IDE 를 띄운 직후 끄기 신호를 받으면 IDE 가 고아로 남던 것(착석이 빠르게 바뀔 때 IDE 둘이 겹침)
- client: 막 뜨는 IDE 자식 프로세스의 소켓을 잠깐 못 읽으면(AccessDenied) 바로 포기하던 것 — 짧게 다시 확인
- `axlp` sdist 에 `.venv` 아닌 이름의 가상 환경이 들어가 빌드가 실패하던 것(`.venv*/` 제외)
- 서드파티 고지 확인이 macOS 전용 패키지(fsevents)가 없는 Linux·Windows 에서 실패하던 것
- 저장소 줄 끝 LF 고정(`.gitattributes`)
- 첫 설정 `POST /api/setup` 의 localhost 설정 코드 생략은 loopback Origin 이 있을 때만 — Origin 없는 요청은 설정 코드가 필요해요.
- 의존성 취약점: tornado 6.6(GHSA-pcg2-g6cj-q92c·GHSA-pw9p-v7r6-gx4p·GHSA-r4j5-9xpp-3985), certifi 2026.10.18(PYSEC-2026-4320), esbuild 0.25.12(GHSA-67mh-4wv8-2f99, drizzle-kit 경유).
- Better Auth 라우트의 요청 복제(`withAuthClientIp`)가 다른 런타임의 Request 에서도 동작(Node 25 의 `#state` 500)
- RunPod: 준비 감시가 podStatus 를 기다리는 사이 본인·강사·모두 정지·명단 빼기로 끈 파드를 다시 열던 것 — 이 감시가 끈 것만, 아직 과정 소속이고 실습이 시작됐거나 직접 열기일 때만 다시 연다. 열기는 gate 와 상관없이 과정 소속만(모두 시작 중 명단에서 빠진 교육생에게 파드를 만들지 않음)
- RunPod: 맞추기가 목록에 없는 켜진 행을 바로 닫던 것 — 파드별 조회로 404·TERMINATED 일 때만 닫는다(목록이 잘려도 켜진 파드를 잊지 않게)
- RunPod: 첫 폴링 전 유휴 정지 유예를 시작 시각이 아니라 준비된 시각부터(모르면 시작 시각부터) — 주석과 코드가 달랐던 것

### Security
- **첫 설정 코드 생략(localhost 우회) 제거 — 공개 서버의 첫 관리자 탈취 방지.** 예전에는 서버 PC 의 localhost 에서 열면 설정 코드를 묻지 않았는데, 판별에 쓰는 Host·Origin 은 브라우저가 아닌 클라이언트가 마음대로 쓸 수 있어, `AXLP_PUBLIC_URL`·`AXLP_TRUST_PROXY` 를 설정하지 않은 채 같은 PC 의 최소 리버스 프록시 뒤에 둔 공개 서버에서 코드 없이 서버 관리자를 만들 수 있었다. 이제 코드는 어디서 열든 늘 필요하다. 시작 배너가 `/setup#code=…` 링크를 알려 주고 설정 화면이 칸을 채운다(`#` 뒤는 서버로 가지 않는다)
- 인증 없이 닿는 JSON 경로의 본문 크기 상한 — 일반 API 1MB, 첫 설정·동의·기기 등록·로그인 16KB. 선언 길이만이 아니라 읽은 바이트를 세어 chunked·거짓 길이도 끊는다(예전엔 상한이 없어 큰 본문으로 서버 메모리를 바닥낼 수 있었다)
- client 가 서버와 같은 패키지 요구사항 문법(PEP 508 이름·extras·버전 지정자만)으로 한 번 더 걸러 설치 — 주소(`pkg @ https://…`·`git+…`)·경로·환경 표식·압축/휠 파일 이름·옵션은 설치하지 않는다(평문 LAN 에서 터널 프레임을 바꿔치기해도 임의 휠이 설치되지 않게)
- 계정 단위 로그인 잠금 — 같은 아이디로 5회 틀리면 1분, 8회 5분, 12회 30분, 20회 1시간(IP 제한이 꺼지거나 우회돼도). 같은 아이디는 동시에 한 건만 확인하고(병렬 추측 방지), 잠금 기준은 경로가 쓰는 필드만 읽고, 저장은 비밀 키 HMAC 으로 정하는 고정 크기 해시 칸이라(13만 칸) 무작위 아이디로 밀어내 횟수를 지우거나 전체를 잠글 수 없다
- `AXLP_TRUST_PROXY_HEADER`(`cf-connecting-ip` 또는 `x-forwarded-for`) — 프록시 뒤에서 믿을 IP 헤더를 하나만 정한다. 비우면 예전 순서(호환)이고 시작 때 경고한다. Cloudflare 가 아닌 프록시 뒤에서는 `cf-connecting-ip` 위조로 IP 별 제한을 피할 수 있었다
- PIN 입장: 없는 PIN·꺼진 PIN 도 해시 비용을 치러 응답 시간으로 PIN 존재 여부를 알 수 없게 하고, PIN 잠금이 반복되면 10분 → 30분 → 2시간으로 늘린다
- 쿠키 가드 431 화면의 새로고침 주소가 `//호스트` 모양이 되어 사이트 밖으로 갈 수 있던 열린 리디렉션 수정, 모든 경로에 `X-Content-Type-Options: nosniff`·`Referrer-Policy`, 페어링 화면에 "PC 이름은 스스로 알린 값 — 연결하면 키·환경 변수가 전달된다" 안내, 첫 설정 이메일 길이를 정규식 앞에서 검사
- RunPod 실습 이미지 태그 `261026` → `261102`(`RUNPOD_IMAGE_TAG`): code-server 이미지에 빌드 때 생긴 기본 password 가 든 `~/.config/code-server/config.yaml` 이 남아 있던 것을 뺀 판(어느 레이어에도 없음, 이미지 점검이 code-server 설정의 `password:` 줄을 실패로 봄). 실행 방식·확장·CLI 버전은 `261026` 과 같다. digest 는 `docs/okf/operations.md`
- RunPod: 키는 `Authorization: Bearer` 머리글로만(URL 에 넣지 않음)·암호화 저장, 파드에는 S3 자격증명 대신 presigned URL 만, S3 주소 SSRF 검사, 이미지 예약 env 이름(`WS_*`·`JUPYTER_*`·`LMS_*`·`PASSWORD`·`HASHED_PASSWORD`·`CS_TRUSTED_ORIGINS`·`RUNPOD_*`) 거부, 파드 주소는 본인·강사·보조에게만(staff 열기 감사 `lab.staff_open`). 운영 LMS 의 느슨한 Jupyter 설정(`allow_origin='*'`·XSRF 끔)은 옮기지 않음
- 접근 로그에서 RunPod 자료 받기 경로의 토큰을 가림(`/api/runpod/fetch/[가림]` — 7일 유효한 서명 주소가 로그에 남지 않게)
- 과정 비밀값(환경 변수 값·OpenRouter 관리 키·학습자 키)은 DB 에 암호문만, 감사 기록에는 이름만. OpenRouter 로 보내는 학습자 키 이름은 과정·사람 id 해시 8자리(`axlp-<과정>-<사람>`) — 이름·이메일을 보내지 않음
- 로그·감사 기록의 비밀값 가림(키 이름 낱말 규칙 + 값 모양), 로그인 실패는 입력한 아이디 대신 있는 계정/'알 수 없는 사용자'로만
- 실습 자료 풀기: 경로 탈출·링크·장치 파일·Windows 금지 이름 거부, 개수·크기 상한, 없는 파일만 만들기(O_EXCL)
- pnpm `minimumReleaseAge`(14일)를 `pnpm-workspace.yaml` 에 다시 켬. 예외는 better-auth 1.7.14 묶음(버전 단위)뿐
- 실습 응답에서 `Clear-Site-Data`·`Service-Worker-Allowed`·`NEL`·`Report-To`·`Reporting-Endpoints`·`Alt-Svc` 를 버림(교육생 IDE 응답이 강사의 LMS 쿠키를 지우거나 서비스 워커 범위를 넓히지 못하게)
- 터널 제어 프레임 한도(128KB, 앉지 않은 자리 8KB — 넘으면 1009)·stats 8KB·앉은 자리만·자리마다 5초에 하나. client 도 같은 한도로 보내기 전에 막음
- LAN 실습 포트를 놓은 뒤 12시간 동안 다른 자리에 주지 않음(포트 장부 DB `lab_ports`, 재시작해도 유지) — 출처별 브라우저 상태가 다른 자리로 넘어가지 않게. DB 마이그레이션 0008(앞으로만)
- 평문 LAN(http) 위험을 서버 배너 한 줄·README·운영 문서에 명시(같은 Wi-Fi 의 누구나 강사 세션·실습 쿠키·자리 토큰을 엿보고 `/join` 을 바꿔칠 수 있음 — 믿을 수 있는 망, 가능하면 https `AXLP_PUBLIC_URL`)
- 서명 httpOnly 세션, Origin 검사(소켓), 로그인 시도 제한 IP 위조 방지, 교안 sandbox·서명 키
- 상태 변경 HTTP 라우트 Origin 검사, 클릭재킹 머리글, https LMS 쿠키 `__Host-`, 같은 사이트 쿠키 던지기 방어(https 는 `__Host-` 세션 겹침만 로그아웃, 지우는 Set-Cookie 12KB 예산)
- client: IDE 토큰 브라우저 비노출, 자식 환경 변수 허용 목록(Windows 시스템 변수 보강), client 가 SIGKILL 돼도 경비가 IDE 트리와 비밀 폴더를 정리, 긴 TMPDIR 이면 짧은 /tmp 비밀 폴더(sun_path)
- Docker 베이스 이미지를 버전 태그 + digest 로 고정(`node:22.23.4-alpine3.24@sha256:…`), `.dockerignore` 에 빌드 산출물·내부 문서 추가

### Migration
- **새로 예약한 환경 변수 이름은 교육생 PC(client 방식) 과정에도 적용돼요**: `PASSWORD`·`HASHED_PASSWORD`·`CS_TRUSTED_ORIGINS`·`WS_*`·`LMS_*`·`RUNPOD_*` 를 새로 저장할 수 없고, 이미 이 이름으로 저장된 과정 환경 변수는 지워지지 않지만 **RunPod 파드뿐 아니라 교육생 PC 의 `.env` 로도 더는 전달되지 않아요**(설정 화면 행에 '예약된 이름이라 전달되지 않아요'). 이 이름을 쓰던 과정은 다른 이름으로 바꿔 저장해 주세요
- DB 마이그레이션 0016~0021(RunPod — 과정 실습 방식·설정·파드·볼륨·pyproject·예약·파드 클라우드·준비 감시·기록에 없는 볼륨) — 모두 앞으로만. 0018 은 쓰지 않게 된 `runpod_pods.secret_enc` 를 지우고, 0020 은 `course_runpod.cloud_type` 을 모두 `SECURE` 로 바꿔요(첫 클라우드는 늘 보안 — 커뮤니티는 넘어가기로만)
- DB 마이그레이션 0010~0015(감사 기록·감사 색인·과정 환경 변수/실습 패키지·OpenRouter 키·실습 자료·판서) — 모두 앞으로만, 기존 데이터는 그대로
  - 0010 은 감사 기록과 함께 `users.is_owner`(서버 관리자 — 서버 범위 감사 기록 `/admin/audit`)를 더하고, 가장 먼저 만든 익명 아닌 강사 계정 하나를 서버 관리자로 채워요
  - 0012 의 `courses.practice_preset` 은 기존 과정에 `base`, `practice_extra` 는 `[]`, `openai_compat` 은 꺼짐으로 채워요
  - 학습자 키 상태에 `revoke_pending`(회수 대기)이 더해졌어요(텍스트 칸 — 마이그레이션 없음)
- DB 마이그레이션 0009: `users` 에 `consent_at`·`consent_terms_url`·`consent_privacy_url`·`consent_min_age`·`consent_version`(앞으로만, 기존 행은 null)
- DB 마이그레이션 0008: 실습 포트 장부 `lab_ports`(앞으로만)

### Removed
- AI 튜터(과정 기능 id·탭·화면) — v1 범위 밖(2026-11-01 결정). 옛 과정에 저장된 기능 설정의 `tutor` 키는 읽을 때 버려요. 평가 리더보드도 v1 에 넣지 않음
- 쓰지 않는 Next 기본 SVG(`public/next.svg` 등 5개).
