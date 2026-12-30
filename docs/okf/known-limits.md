---
type: Reference
title: 알려진 제약과 다음 단계
description: v1 출시 시점의 솔직한 제약(언어·시각·쿠키·RunPod 실습·플랫폼·시험 범위), 라이선스·개인정보 관련 남은 일, 다음 단계 후보
tags: [axlp, roadmap, limits]
timestamp: 2026-11-02
---

# 끝난 보강 (OSS 1단계 이후)

| 예전 제약 | 지금 |
|---|---|
| 마이그레이션 경로가 실행 위치(cwd)에 묶임 | `AXLP_MIGRATIONS_DIR` → 앱 루트(`AXLP_APP_ROOT`)/drizzle → cwd 순으로 찾음 |
| 과정 기능 on/off 를 서버가 강제하지 않음 | 학습자 대상 퀴즈·소통·자료·교안 API/소켓을 서버가 차단 |
| 강사가 자기 표시 이름을 못 바꿈 | `PATCH /api/me` + 환경 설정 모달 |
| 첫 강사 = 첫 이메일 가입자 | 첫 실행 설정 화면(`/setup`) + 설정 코드(어디서 열든 필요 — 배너 링크 `/setup#code=…` 가 칸을 채움). 추가 강사 가입은 `AXLP_ALLOW_SIGNUP=true` 일 때만 |
| 교안은 PDF 만 | HTML 단일 파일·zip 교안, sandbox 렌더, 쪽 공유 |

# v1 의 제약

## 사용
- **화면은 한국어만** 지원한다(서버 메시지·배너·대부분의 문서도 한국어).
- **모든 시각이 KST 고정**이다(퀴즈 시각은 KST 벽시계 문자열로 저장) — 다른 시간대의 과정은 표시가 어긋난다. 다국가 과정이 생기면 오프셋 저장으로 바꾼다.
- 명단 가져오기는 **CSV 만**(`.xlsx` 는 아직 없음).
- AI 튜터·평가 리더보드는 v1 범위 밖이다(화면·설정·기능 id 모두 없음 — 2026-11-01 결정). v1 평가는 기존 퀴즈(객관식·단답형)뿐이다.
- 판서: 강사 쪽(공유 중인 쪽)의 서버 기억은 프로세스 메모리라 서버를 다시 켜면 비고, 늦게 온 사람은 강사가 다음에 쪽·공유를 바꿀 때 받는다. 손글씨 → 텍스트 변환은 없다. 개인 필기도 서버 관리자는 DB 로 볼 수 있다(화면·API 로는 본인만).
- 감사 기록 화면은 거르기·CSV 까지 — 기록을 지우거나 고치는 화면은 일부러 없다(보관 기간 자동 정리만).
- 자동 파기·계정 삭제 화면이 없다 — 보관 기간은 운영자가 수동으로 지킨다(`docs/privacy-data-inventory.md`).
- 외부 로그인은 **공개 도메인(https)이 있는 설치에서만** 된다 — Google·Kakao·Naver 등은 사설 IP·localhost 콜백을 받지 않는다(같은 내부망의 사내 IdP 는 가능). 교육장 사설 IP 설치에서 외부 계정 로그인을 중개하는 기능은 OSS 범위 밖이다.

## 보안·세션
- 강사가 LMS 에서 로그아웃해도 이미 받은 **실습 쿠키는 최대 12시간** 남고 열린 실습 WebSocket 도 바로 끊기지 않는다(과정 제외·착석 종료는 바로 끊김 — 로그아웃만 별도 연결 없음). 공용 PC 에서 강사가 실습 화면을 열었다면 브라우저를 닫거나 쿠키를 지운다.
- 로그아웃 시 채팅 소켓은 페이지 새로고침으로 닫힌다(서버 측 강제 종료 없음).
- 교육장 LAN 모드는 평문 http(README "보안 안내").
- 공용 PC 같은 OS 계정: 사람 사이 보안 경계 없음(심어 둔 코드·device 토큰 탈취) — OS 계정 분리가 유일한 경계(`security-controls.md` 남은 위험).
- 동의 쿠키는 SameSite=Lax — `form_post` 콜백 공급자에서는 외부 첫 로그인이 동의 오류로 끝난다.
- **보조강사는 권한(perms)과 상관없이 모든 교육생 PC·RunPod 파드의 실습 화면을 연다**(`seat-access.ts canOpenLab` 는 역할만 본다 — perms 는 퀴즈·자료·명단·공지에만 쓰인다). 믿을 수 있는 사람만 보조강사로 두세요.
- 페어링 화면의 자리·PC 이름은 client 가 스스로 알린 값이라 남이 같은 이름으로 꾸밀 수 있다 — "내가 직접 연 자리 프로그램이 맞을 때만 연결, 연결하면 API 키·환경 변수가 전달된다"는 안내로만 완화(서버가 본 IP 표시는 아직 없음).
- PIN 입장 비밀번호는 4자리 숫자다 — PIN 이 투영 화면에 보이면 무차별 대입 대상이다. PIN 잠금이 반복될수록 길어지지만(10분→30분→2시간) PIN 자체의 자동 만료는 없다. 수업이 끝나면 PIN 을 끄세요.
- 계정 잠금은 남이 일부러 틀려서 그 사람을 잠깐(첫 잠금 1분) 잠글 수 있다. 칸이 우연히 겹치면 두 사람의 횟수가 합쳐진다(13만 칸, 수업 규모에서는 드묾). 기록은 메모리뿐이라 서버를 다시 띄우면 비워진다.
- CSP(콘텐츠 보안 정책)는 아직 없다 — `nosniff`·`Referrer-Policy`·틀 넣기 방어만. 실습 화면·교안 iframe·Next 인라인 스크립트와 함께 설계해야 해서 다음 단계 후보.
- 수강생 설치 스크립트가 uv 공식 설치 프로그램(고정 버전, https)을 체크섬 없이 받고, client 의존성 고정(`--constraints`)은 버전만이고 해시가 아니다.
- 평문 LAN(http)에서는 터널 프레임을 바꿔치기할 수 있다. client 는 패키지 사양을 서버와 같은 문법으로 거르지만 그 밖의 서버 지시(환경 변수·자료 등)는 서버를 믿는다 — https 공개 주소·믿을 수 있는 망에서 쓰세요.
- RunPod: `AXLP_PUBLIC_URL` 이 없으면 파드의 `LMS_ORIGIN` 을 요청 Origin 에서 가져온다(비브라우저 학습자가 자기 파드에서만 바꿀 수 있음 — RunPod 를 쓰면 `AXLP_PUBLIC_URL` 을 정하세요). 기본 이미지는 개인 Docker Hub 계정(`baem1n/lms-runpod-*`)의 고정 태그다 — 빌드 소스는 `deploy/runpod-images`, digest 표는 `operations.md`.

## 실습 연결
- 실습 화면 출처: LAN 포트 방식은 Docker 에서 포트 범위를 같은 번호로 내보내야 해 무겁다(`operations.md` "실습 화면 출처") — Docker·공개 운영은 `AXLP_LAB_DOMAIN` 권장. 다른 등록 도메인의 실습 출처는 지원하지 않음.
- client 는 프록시를 쓰지 않는다 — 프록시로만 밖에 나가는 망에서 바깥 서버에 붙을 수 없음(커널의 `pip` 용 프록시·인증서는 `--pass-env` 로 넘김).
- client: 실습 자료는 **없는 파일만** 푼다 — 강사가 같은 이름의 파일을 고쳐 다시 올려도 이미 받은 교육생 파일은 바뀌지 않는다(교육생이 지우면 다음 동기화 때 새로 받음). `.env` 는 서버가 관리해 늘 다시 쓴다(교육생이 고친 줄은 사라짐) — 단 교육생이 직접 만든 `.env`(관리 안내 첫 줄이 없음)가 있으면 건드리지 않고 `.env.axlp` 에 쓴다(자리 카드에 한 줄로 보임, 그 파일은 교육생 코드가 직접 읽어야 함). 착석이 끝나면 그 사람의 관리 `.env`·`.env.axlp` 를 지우고 과정 커널 spec 의 env 를 뺀다. 과정 패키지 설치는 교육생 PC 의 인터넷(PyPI)이 필요하다.
- 과정 비밀값은 서버 비밀(`secret`·`AXLP_SECRET`)로 암호화한다 — 비밀을 바꾸거나 잃으면 값을 다시 입력해야 한다. 이미 교육생 PC `.env` 에 쓰인 값은 착석 중에 서버에서 지워도 다음 프레임 전까지 그 PC 에 남는다(착석이 끝나면 client 가 지운다. OpenRouter 키는 회수로 무효화 — 과정에서 빼면 자동 회수).
- **평문 http 의 VS Code 웹뷰**: code-server·VS Code 의 노트북 출력·마크다운 미리보기는 보안 컨텍스트(https·localhost)에서만 뜬다(VS Code 가 `crypto.subtle`·서비스 워커를 요구). 교육장 LAN(http)에서는 편집기·터미널만 되고 실습 칸에 안내가 보인다 — 노트북 실습은 Jupyter 로, 또는 `AXLP_PUBLIC_URL` https 로.
- macOS client: 터미널에 '로컬 네트워크' 권한이 없으면(처음 물을 때 거부, 또는 SSH 세션이 끝난 뒤 남은 프로세스) 강사 서버에 붙지 못한다(`OSError` 반복) — 시스템 설정 › 개인정보 보호 및 보안 › 로컬 네트워크에서 터미널을 켠다.
- client IDE: code-server 4.151 은 실제로 시험(2026-12-29, Linux·macOS). VS Code 1.144 serve-web·JupyterLab 4.6 은 실제로 시험. Windows client 는 CI(Windows Server 2022)에서 pytest·실제 Jupyter·설치 시험(PowerShell 5.1 한 줄)을 통과하고 실제 Windows 11 PC 에서도 한 줄 연결·Jupyter 실습을 확인했다(2026-12-29, 서버는 macOS). Windows 10 은 아직(TCP + 포트 주인 확인, 경비·트리 끄기는 psutil, 새 프로세스 그룹, job object 없음). POSIX 신호·권한 시험 일부는 Windows 에서 건너뛴다(해당 기능이 없음).
- 교육장 주소는 기본 경로 주소 먼저·가상/터널 인터페이스는 뒤(이름 규칙) — 오프라인 교육장 + 이름 규칙에 없는 가상 어댑터면 틀린 주소가 먼저일 수 있다(배너의 다른 후보를 강사가 골라 알림).

## RunPod 실습
- **파드 주소에 인증이 없다**(사용자 결정) — 주소를 아는 사람은 파드와 env 를 쓴다(`security-controls.md` 남은 위험).
- **REST v2 로 옮긴 뒤 실파드 확인**(2026-12-29, Chromium 헤드리스): CPU(셀 실행·끄기), GPU(RTX 4090 — 첫 GPU 재고 없음에서 다음 GPU 로 넘어감, torch CUDA), 네트워크 볼륨 보존·지우기. 모두 시작·예약·유휴 정지는 v2 에서 실파드로 다시 보지 않았다(가짜 v2 서버 시험만).
- **v1 때 실파드 확인 범위**(2026-11-02, Chromium 헤드리스, `docs/runpod-manual-e2e.md`): Jupyter · CPU, VS Code · CPU(렌더), Jupyter · GPU(RTX 2000 Ada, `torch.cuda.is_available()` True), 네트워크 볼륨 보존(파일 → 정지 → 다시 열기 → 그대로, 강사 볼륨 지우기). 예약 미리 열기·교육생 3명 모두 시작·유휴 정지(5분)·예산 차단(모의 — 추정 비용을 DB 에서 올림)도 2026-11-02 QA 에서 실파드로 확인. **아직 실파드로 확인하지 않은 것**: S3 보존 복원(가짜 S3·SigV4 시험만), VS Code + AI 도구 이미지, GPU code-server, Safari·Firefox 의 다른 사이트 iframe.
- RunPod 이 RUNNING 이라고 하는데 파드 웹 서버가 끝내 404 를 주는 경우가 있다(원인 미확인 — RunPod 호스트·배치 문제로 **추정**). 준비 감시가 CPU 6분·GPU 15분 뒤 한 번 다시 열고, 그 전에는 교육생이 끄고 다시 열어야 한다.
- 부팅 직후 RunPod 프록시가 200·404·502 를 오가 바로 띄우면 JupyterLab 이 빈 화면일 수 있다 — 10초 넘게 떨어진 두 정상 응답을 기다려 iframe 을 띄운다(열기부터 iframe 까지 CPU 보통 40~90초, GPU 약 3분 — 실측: 2026-11-02 QA 에서 한 명 열기 84~90초, 모두 시작 33~60초).
- 서버가 꺼져 있는 동안에는 유휴·최대 수명·예약 정지가 돌지 않는다(다시 켜지면 놓친 예약 끝·고아 정리를 적용).
- 누적 비용은 **추정**(시간당 가격 × 켜진 시간) — 디스크·네트워크 볼륨 저장 요금은 빠진다. 실제 청구는 RunPod 콘솔.
- 네트워크 볼륨 보존은 볼륨이 있는 데이터센터에서만 파드가 열린다(그 데이터센터 GPU 재고에 묶임, 보안 클라우드 전용). 볼륨 데이터센터를 바꿔도 이미 만든 교육생 볼륨은 그대로다(지우고 다시 만들어야 함 — 작업도 사라짐).
- S3 보존은 이미지가 5분마다·꺼질 때 올린다 — 갑자기 지워지면 마지막 5분 변경을 잃을 수 있고, 50MB 넘는 파일은 담지 않는다(이미지 기본값).
- S3 도 공개 https 주소도 없는 LAN 설치에서는 실습 자료·pyproject 를 파드에 보낼 수 없다(환경 변수만).
- 실습 자료를 바꾸면 이미 켜진 파드에는 가지 않는다 — 다시 열어야 새 버전(없는 파일만 추가).
- 실습 방식을 바꾸면 이미 켜진 실습 환경·자리는 그대로(다음 열기부터). 마이그레이션 0020 이전에 만든 파드 행은 출처 기록이 없어 준비 감시가 다시 열지 않고 끈다.

## 설치·플랫폼
- 서버 지원 플랫폼: Windows 10+ x64, macOS 13+ arm64·x64, Linux glibc x64·arm64. macOS 하한 13 은 Node 런타임 `nodejs-wheel-binaries` 24.19.0 의 wheel(`macosx_13_0`)이 정한다. 그 밖(musl Linux·Windows arm64·32비트)은 `uvx` 가 "axlp-server==<버전> has no wheels with a matching platform tag" 로 멈춤 → 소스 실행·Docker.
- 실측 범위(이 문서 갱신 시점): 2026-12-31 까지 **다섯 플랫폼 모두에서** 확인했다(macOS arm64·x64, Linux glibc x64·arm64(Ubuntu 24.04), Windows x64). 1.0.0 의 macOS x64 는 Apple Silicon 의 Rosetta, Linux arm64 는 Apple Silicon 의 가상 머신에서 확인했고 실제 Intel Mac 에서는 돌려 보지 않았다. 그 뒤로는 GitHub Actions 를 쓰지 않고 가진 기기에서만 돌린다(`operations.md`): client pytest(Python 3.11·3.14, 실제 Jupyter 포함), 번들 빌드·고정 Node 기동 시험·wheel, 설치 시험(강사 한 줄 → 서버 → 수강생 한 줄 — uv 없는 PC 모양으로 uv 설치·client 설치·자리 등록·터널 연결, `operations.md` "설치 패키지 빌드"). 브라우저 흐름은 E2E 스모크(`pnpm e2e`, ubuntu 헤드리스 Chromium)가 첫 설정·과정·PDF 교안·판서(저장·실시간)·PIN 입장·퀴즈 응시/제출까지 확인한다. 시험하지 않는 것: 브라우저에서 착석(페어링 완료)·실습 칸에서 IDE 를 실제로 쓰는 것·자료/패키지 적용을 한 흐름으로(이 전 과정은 macOS arm64 에서만 사람이 시험 — 부분은 pytest 가), Safari·Firefox, 터치·펜 입력, 실제 VS Code(시험 기기에 없음), Windows 10·macOS 13 같은 하한 OS, 다른 망의 PC 끼리. Linux wheel 태그의 glibc 하한(2.28)은 better-sqlite3·Node 공식 바이너리 기준 **추정**이다(시험 기기 glibc 2.39).
- Node 런타임: PyPI `nodejs-wheel-binaries` 의 22.x 는 22.20.0(2025-09)에서 멈춰 보안 수정이 없다 → 설치 패키지는 24.x(LTS). 소스 실행·Docker 는 22(engines `22.x || 24.x`).
- Docker 이미지는 미리 만든 공개 이미지가 없고(직접 빌드), 크기가 크다(약 1.1GB — tsx 런타임·devDeps 포함). 경량화는 다음 단계.
- `npx` 단일 실행 패키지는 없다(npm `@axlp/cli` 는 v1 비게시).

# 라이선스·고지

- 서드파티 고지의 npm 목록은 운영 의존성 전체(번들이 실제 담는 것보다 넓음): `lightningcss`(MPL-2.0)·`@img/sharp-libvips-*`(LGPL-3.0)는 빌드 도구·`next/image` 용으로 서버 wheel 번들에는 sharp 가 빠지지만 Docker 이미지(`node_modules` 통째 복사)에는 들어갈 것으로 **추정**(미확인) — Docker 이미지를 배포하게 되면 LGPL 고지·교체 가능성 확인 필요.
- **AI 도구를 미리 담은 RunPod 이미지(`codeserver-ai` CPU·GPU)는 2026-11-08 에 공개 목록에서 뺐고, Jupyter·VS Code 이미지는 한 통합 이미지(`lab`)로 합쳤다(두 도구를 한 파드에서 함께 띄워 화면 탭으로 오간다).** Claude Code 는 "© Anthropic PBC. All rights reserved" 이고, Anthropic 안내(code.claude.com/docs/en/legal-and-compliance)는 호스팅 환경에 미리 설치하려면 Commercial Terms 동의와 조건(수정 금지·사용량 대리 결제 금지·사용자 본인 로그인)을 요구하며 로그인 토큰 수집·저장도 금지한다. OpenAI 확장은 수정(activitybar 패치)해 담았는데 수정·재배포 허용 여부를 확인하지 못했다. 다시 넣으려면 약관 동의·토큰 비저장 설계를 먼저 확인할 것. 사용자가 파드에서 직접 설치해 본인 계정으로 쓰는 것은 막지 않는다.
- pdf.js 의 `quickjs-eval.wasm` 은 pdfjs-dist 패키지에 라이선스 원문이 없어, pdf.js 저장소 `external/quickjs/` 의 원문(MIT, QuickJS 와 pdf.js.quickjs)을 `scripts/third-party-texts/quickjs/` 에 옮겨 고지에 실었다. pdfjs-dist 를 올릴 때 이 원문이 바뀌었는지 다시 대조할 것.

# 다음 단계 후보

- AI 튜터·평가 리더보드(v1 범위 밖 — 튜터를 다시 넣으면 OpenAI 호환 API 로)
- E2E 넓히기(착석·실습 칸·HTML 교안·보조강사 권한), Safari·Firefox
- RunPod: S3 보존·예약 미리 열기·여러 교육생 모두 시작 실파드 확인, 다음 이미지 태그(code-server 기본 config 제거)
- 영어 등 다국어 화면, 시간대 설정
- `.xlsx` 명단, 자동 파기·계정 삭제 화면
- 로그아웃 시 실습 쿠키·소켓 서버 측 종료
- Docker 이미지 경량화·공개 이미지(GHCR)
- Postgres 지원

