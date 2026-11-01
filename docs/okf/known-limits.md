---
type: Reference
title: 알려진 제약과 다음 단계
description: v1 출시 시점의 솔직한 제약(언어·시각·쿠키·플랫폼·시험 범위), 라이선스·개인정보 관련 남은 일, 다음 단계 후보
tags: [axlab, roadmap, limits]
timestamp: 2026-11-01
---

# 끝난 보강 (OSS 1단계 이후)

| 예전 제약 | 지금 |
|---|---|
| 마이그레이션 경로가 실행 위치(cwd)에 묶임 | `AXLAB_MIGRATIONS_DIR` → 앱 루트(`AXLAB_APP_ROOT`)/drizzle → cwd 순으로 찾음 |
| 과정 기능 on/off 를 서버가 강제하지 않음 | 학습자 대상 퀴즈·소통·자료·교안 API/소켓을 서버가 차단 |
| 강사가 자기 표시 이름을 못 바꿈 | `PATCH /api/me` + 환경 설정 모달 |
| 첫 강사 = 첫 이메일 가입자 | 첫 실행 설정 화면(`/setup`) + 설정 코드(서버 PC 의 localhost 는 생략). 추가 강사 가입은 `AXLAB_ALLOW_SIGNUP=true` 일 때만 |
| 교안은 PDF 만 | HTML 단일 파일·zip 교안, sandbox 렌더, 쪽 공유 |

# v1 의 제약

## 사용
- **화면은 한국어만** 지원한다(서버 메시지·배너·대부분의 문서도 한국어).
- **모든 시각이 KST 고정**이다(퀴즈 시각은 KST 벽시계 문자열로 저장) — 다른 시간대의 과정은 표시가 어긋난다. 다국가 과정이 생기면 오프셋 저장으로 바꾼다.
- 명단 가져오기는 **CSV 만**(`.xlsx` 는 아직 없음).
- AI 튜터는 v1 범위 밖이다(화면·설정·기능 id 모두 없음 — 2026-11-01 결정).
- 자동 파기·계정 삭제 화면이 없다 — 보관 기간은 운영자가 수동으로 지킨다(`docs/privacy-data-inventory.md`).
- 외부 로그인은 **공개 도메인(https)이 있는 설치에서만** 된다 — Google·Kakao·Naver 등은 사설 IP·localhost 콜백을 받지 않는다(같은 내부망의 사내 IdP 는 가능). 교육장 사설 IP 설치에서 외부 계정 로그인을 중개하는 기능은 OSS 범위 밖이다.

## 보안·세션
- 강사가 LMS 에서 로그아웃해도 이미 받은 **실습 쿠키는 최대 12시간** 남고 열린 실습 WebSocket 도 바로 끊기지 않는다(과정 제외·착석 종료는 바로 끊김 — 로그아웃만 별도 연결 없음). 공용 PC 에서 강사가 실습 화면을 열었다면 브라우저를 닫거나 쿠키를 지운다.
- 로그아웃 시 채팅 소켓은 페이지 새로고침으로 닫힌다(서버 측 강제 종료 없음).
- 교육장 LAN 모드는 평문 http(README "보안 안내").
- 공용 PC 같은 OS 계정: 사람 사이 보안 경계 없음(심어 둔 코드·device 토큰 탈취) — OS 계정 분리가 유일한 경계(`security-controls.md` 남은 위험).
- 동의 쿠키는 SameSite=Lax — `form_post` 콜백 공급자에서는 외부 첫 로그인이 동의 오류로 끝난다.

## 실습 연결
- 실습 화면 출처: LAN 포트 방식은 Docker 에서 포트 범위를 같은 번호로 내보내야 해 무겁다(`operations.md` "실습 화면 출처") — Docker·공개 운영은 `AXLAB_LAB_DOMAIN` 권장. 다른 등록 도메인의 실습 출처는 지원하지 않음.
- client 는 프록시를 쓰지 않는다 — 프록시로만 밖에 나가는 망에서 바깥 서버에 붙을 수 없음(커널의 `pip` 용 프록시·인증서는 `--pass-env` 로 넘김).
- client: 과정 자료·.env "없는 파일만" 풀기, 과정 설정 `ide` 는 아직 없음(서버에 자료 패키지·환경 변수 API 가 없음).
- client IDE: code-server 는 가짜로만 시험(`--socket`·`/healthz`·Origin 검사 가정). VS Code 1.144 serve-web·JupyterLab 4.6 은 실제로 시험. Windows client 는 CI(Windows Server 2022)에서 pytest·실제 Jupyter·설치 시험(PowerShell 5.1 한 줄)을 통과하지만 실제 교육생 PC(Windows 10/11 데스크톱) 실기 시험은 아직(TCP + 포트 주인 확인, 경비·트리 끄기는 psutil, 새 프로세스 그룹, job object 없음). POSIX 신호·권한 시험 일부는 Windows 에서 건너뛴다(해당 기능이 없음).
- 교육장 주소는 기본 경로 주소 먼저·가상/터널 인터페이스는 뒤(이름 규칙) — 오프라인 교육장 + 이름 규칙에 없는 가상 어댑터면 틀린 주소가 먼저일 수 있다(배너의 다른 후보를 강사가 골라 알림).

## 설치·플랫폼
- 서버 지원 플랫폼: Windows 10+ x64, macOS 13+ arm64·x64, Linux glibc x64·arm64. macOS 하한 13 은 Node 런타임 `nodejs-wheel-binaries` 24.19.0 의 wheel(`macosx_13_0`)이 정한다. 그 밖(musl Linux·Windows arm64·32비트)은 `uvx` 가 "axlab-server==<버전> has no wheels with a matching platform tag" 로 멈춤 → 소스 실행·Docker.
- 실측 범위(이 문서 갱신 시점): **CI 가 다섯 플랫폼 모두에서** 확인한다(`.github/workflows/ci.yml` — macOS arm64(`macos-14`)·x64(`macos-15-intel`), Linux glibc x64·arm64(Ubuntu 24.04), Windows x64(Server 2022)): client pytest(Python 3.11·3.14, 실제 Jupyter 포함), 번들 빌드·고정 Node 기동 시험·wheel, 설치 시험(강사 한 줄 → 서버 → 수강생 한 줄 — uv 없는 PC 모양으로 uv 설치·client 설치·자리 등록·터널 연결, `operations.md` "설치 패키지 빌드"). CI 가 하지 않는 것: 브라우저 로그인·착석(페어링 완료)·실습 칸에서 IDE 를 실제로 쓰는 것(이 전 과정은 macOS arm64 에서만 사람이 시험), 실제 VS Code(러너에 없음), Windows 10·macOS 13 같은 하한 OS(러너는 최신 쪽), 다른 망의 PC 끼리. Linux wheel 태그의 glibc 하한(2.28)은 better-sqlite3·Node 공식 바이너리 기준 **추정**이다(러너 glibc 2.39).
- Node 런타임: PyPI `nodejs-wheel-binaries` 의 22.x 는 22.20.0(2025-09)에서 멈춰 보안 수정이 없다 → 설치 패키지는 24.x(LTS). 소스 실행·Docker 는 22(engines `22.x || 24.x`).
- Docker 이미지는 미리 만든 공개 이미지가 없고(직접 빌드), 크기가 크다(약 1.1GB — tsx 런타임·devDeps 포함). 경량화는 다음 단계.
- `npx` 단일 실행 패키지는 없다(npm `@axlab/cli` 는 v1 비게시).

# 라이선스·고지

- 서드파티 고지의 npm 목록은 운영 의존성 전체(번들이 실제 담는 것보다 넓음): `lightningcss`(MPL-2.0)·`@img/sharp-libvips-*`(LGPL-3.0)는 빌드 도구·`next/image` 용으로 서버 wheel 번들에는 sharp 가 빠지지만 Docker 이미지(`node_modules` 통째 복사)에는 들어갈 것으로 **추정**(미확인) — Docker 이미지를 배포하게 되면 LGPL 고지·교체 가능성 확인 필요.
- pdf.js 의 `quickjs-eval.wasm` 은 패키지에 라이선스 원문이 없다(QuickJS 는 MIT 로 알려짐 — 추정, 원문 확인 필요).

# 다음 단계 후보

- AI 튜터(v1 범위 밖 — 다시 넣으면 OpenAI 호환 API 로)
- 영어 등 다국어 화면, 시간대 설정
- `.xlsx` 명단, 자동 파기·계정 삭제 화면
- 로그아웃 시 실습 쿠키·소켓 서버 측 종료
- Docker 이미지 경량화·공개 이미지(GHCR)
- Postgres 지원

