# AXLAB

[English](README.en.md) · [변경 기록](CHANGELOG.md) · [보안](SECURITY.md) · [기여](CONTRIBUTING.md) · 라이선스 [Apache-2.0](LICENSE)

AXLAB 은 강사를 위한 실시간 강의·실습 플랫폼입니다. 강사 PC 한 대에서 서버를 띄우면, 같은 Wi-Fi 에 있는 수강생이 브라우저로 `http://<강사 PC IPv4>:<포트>` 에 접속해 교안을 함께 보고, 퀴즈를 풀고, 채팅으로 묻고 답합니다. 수강생 PC 에서 명령 한 줄을 실행하면 그 PC 의 Jupyter·VS Code 가 강의 화면 안에 실습 칸으로 들어오고, 강사는 자리 화면에서 모두의 실습 상태를 보고 필요하면 바로 열어 도와줍니다. 인터넷 서비스나 클라우드 계정 없이, 데이터는 강사 PC 의 폴더 하나에 남습니다.

<!-- screenshot: 강사 강의 화면(교안 + 실습 칸 + 채팅) -->

## 기능

- **강의 화면** — PDF·HTML 교안을 띄우고, 강사가 "쪽 공유"를 켜면 수강생 화면이 강사가 보는 쪽을 따라갑니다.
- **실습 칸** — 수강생 PC 의 IDE(Jupyter 기본, VS Code·code-server 선택)를 강의 화면 안에 엽니다. 수강생 PC 는 바깥으로 연결 하나만 열고, 들어오는 포트는 열지 않습니다.
- **자리 화면** — 강사가 수강생 PC 의 연결 상태·자원 사용량을 보고 실습 환경을 열어 볼 수 있습니다.
- **퀴즈** — 서버 채점, 정답 비공개, 임시 저장, 마감 시 자동 제출.
- **자료실** — 파일 올리기·내려받기, 제출함.
- **실시간 소통** — 채널·DM·스레드·반응.
- **입장 방법** — 강사가 알려 준 PIN·입장 비밀번호 + 닉네임(계정 없이), 강사가 등록한 명단 계정(CSV), 운영자가 설정한 외부 로그인(OIDC/OAuth2 — 공개 도메인 필요).
- **운영 설정** — 운영자 정보·약관/개인정보 처리방침 링크·가입 동의·최소 나이·로그인 공지를 설정 파일 하나로.

화면은 지금 한국어만 지원합니다.

## 요구 사항

| 항목 | 내용 |
|---|---|
| 강사 PC(서버) | Windows 10 이상(x64), macOS 13 이상(Apple Silicon·Intel), Linux(glibc, x64·arm64) |
| 수강생 PC(실습 연결) | Windows·macOS·Linux 에서 Python 3.11~3.14 가 돌아가면 됩니다 — 한 줄 명령이 [uv](https://docs.astral.sh/uv/) 와 Python 을 알아서 준비합니다 |
| 브라우저 | 최신 Chrome·Edge·Safari(Chrome 125·Safari 18 이상) |
| 네트워크 | 강사·수강생이 같은 망(같은 Wi-Fi·유선 LAN). 서버 포트 3000, 실습 포트 3100~3999(자리마다 하나) |
| 권한 | 관리자 권한 필요 없음. 처음 실행할 때 운영체제가 묻는 **방화벽 허용 창에서 "허용"** 을 누릅니다 |

musl Linux(Alpine 등), Windows arm64, 32비트에서는 설치 패키지가 없습니다 — [Docker](#docker-로-실행) 나 소스 실행([CONTRIBUTING.md](CONTRIBUTING.md))을 쓰세요.

## 빠른 시작 — 강사 PC

명령 한 줄로 설치하고 바로 실행합니다. 설치 도구는 [uv](https://docs.astral.sh/uv/)(공식 설치 프로그램)입니다.

```bash
# uv 가 이미 있으면
uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"

# macOS·Linux, uv 가 없으면
curl -LsSf https://astral.sh/uv/install.sh | sh && ~/.local/bin/uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"
```

```powershell
# Windows(PowerShell), uv 가 없으면 — 설치 프로그램이 지금 창의 PATH 를 바꾸지 않아 uvx 를 전체 경로로 부른다
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"; & "$env:USERPROFILE\.local\bin\uvx.exe" --python ">=3.11,<3.15" "axlab[server]==0.2.0"
```

`--python ">=3.11,<3.15"` 은 오래된 Python(예: macOS 기본 3.9)이나 아직 지원하지 않는 새 Python 을 고르지 않게 합니다 — 맞는 것이 없으면 uv 가 사용자 폴더에 받아 씁니다.

서버가 뜨면 터미널 배너에 **접속 주소**(LAN IPv4), **첫 설정 코드**, **수강생용 한 줄 명령**이 나옵니다. 다음에도 같은 명령으로 실행합니다. 끄려면 터미널에서 Ctrl+C.

- 포트 바꾸기: `... "axlab[server]==0.2.0" server --port 4000`
- 데이터 폴더 바꾸기: `--data-dir <폴더>` 또는 환경 변수 `AXLAB_DATA_DIR`

## 처음 설정

1. **서버를 띄운 PC 의 브라우저**에서 `http://localhost:3000/setup` 을 엽니다. 이때는 설정 코드를 묻지 않습니다.
   다른 PC 에서 `http://<접속 주소>/setup` 으로 열 때만 터미널 배너의 **설정 코드**를 넣습니다.
2. 이름·이메일·비밀번호를 넣으면 그 계정이 첫 강사가 됩니다.

<!-- screenshot: 첫 설정 화면 -->

## 수업 열기

1. **과정 만들기** — 강사 화면에서 과정을 만들고 입장 PIN·입장 비밀번호를 정합니다. 필요하면 명단(CSV)으로 수강생 계정을 만들고 보조강사를 추가합니다.
2. **수강생 입장** — 수강생은 브라우저로 배너의 접속 주소(`http://<강사 PC IPv4>:3000`)를 열고 PIN·입장 비밀번호와 닉네임으로 들어옵니다(명단 계정이면 아이디·비밀번호).
3. **실습 연결** — 수강생 PC 터미널에서 배너(또는 학습 화면 실습 칸)에 나온 한 줄을 그대로 실행합니다.

   ```bash
   curl -fsSL http://<강사PC주소>:3000/join | sh             # macOS·Linux
   ```

   ```powershell
   irm http://<강사PC주소>:3000/join.ps1 | iex                # Windows PowerShell
   ```

   스크립트에 서버 주소와 버전이 들어 있어 따로 입력할 것이 없습니다. uv 가 없으면 설치하고, 서버와 같은 버전의 client 를 설치한 뒤 브라우저를 엽니다 → 로그인하고 **이 자리에 앉기** → 강의 화면 실습 칸에 이 PC 의 IDE 가 나타납니다. 터미널 창은 수업 동안 켜 둡니다. IDE 고르기·문제 해결은 [`cli/python/README.md`](cli/python/README.md).
4. **실습 보기** — 강사는 자리 화면에서 자리마다 연결 상태를 보고, 열기를 눌러 그 수강생의 실습 환경을 엽니다(수강생 화면에 "강사가 보고 있음" 띠가 보입니다).

<!-- screenshot: 수강생 학습 화면(실습 칸에 Jupyter) -->
<!-- screenshot: 강사 자리 화면 -->

## 데이터·백업·업그레이드·삭제

- **데이터 위치**: `~/axlab-data`(Windows `%USERPROFILE%\axlab-data`) — `axlab.db`(SQLite), `files/`(올린 파일), `secret`(세션 서명 키), `axlab.yaml`(운영 설정).
- **백업**: 서버를 끄고 이 폴더를 통째로 복사합니다. 켠 채로 뜨려면 `sqlite3 axlab.db ".backup backup.db"` 와 `files/` 복사.
- **업그레이드**: 같은 한 줄에서 버전 번호(`==` 뒤)만 새 버전으로 바꿔 실행합니다. 데이터 폴더는 그대로 쓰고, 필요한 DB 변경은 시작할 때 자동으로 적용됩니다(앞으로만 — 되돌리려면 업그레이드 전 백업으로). 수강생은 강사 화면의 한 줄을 다시 실행하면 서버와 같은 버전이 설치됩니다.
- **삭제**: 서버를 끄고 데이터 폴더를 지운 뒤 `uv cache clean`(uv 캐시 전체)으로 받아 둔 패키지를 지웁니다(uv 자체도 지우려면 [uv 문서](https://docs.astral.sh/uv/getting-started/installation/#uninstallation)). 수강생 PC 는 `~/.axlab/`(자리 정보)와 `~/axlab/`(실습 작업 폴더)을 지우고 `uv cache clean`.

## 수강생이 접속하지 못할 때

| 증상 | 확인할 것 |
|---|---|
| 브라우저에서 접속 주소가 열리지 않음 | 강사·수강생이 **같은 Wi-Fi** 인지. 주소를 `http://` 포함해 배너 그대로 입력했는지 |
| 같은 Wi-Fi 인데 안 열림 | **게스트 Wi-Fi·AP 격리**(클라이언트 격리)가 켜진 망은 기기끼리 통신이 막힙니다 — 일반 Wi-Fi 를 쓰거나 공유기에서 격리를 끕니다 |
| 강사 PC 에서만 열림 | 강사 PC **방화벽**: 처음 실행 때 묻는 창에서 허용했는지(macOS "들어오는 연결 허용", Windows "액세스 허용" — 공용/개인 네트워크 둘 다). 이미 거부했다면 방화벽 설정에서 이 프로그램(node)을 허용 |
| 어제는 됐는데 오늘 안 됨 | 강사 PC **IP 가 바뀌었을 수** 있습니다 — 서버를 다시 켜고 배너의 새 주소와 새 한 줄을 알려 줍니다 |
| 서버가 시작하지 않고 포트 오류 | **포트가 사용 중**입니다 — 다른 프로그램을 끄거나 `server --port 4000` 처럼 다른 포트로 |
| 배너 주소가 172.x·VPN 주소 | 배너에 나온 다른 후보 중 교육장 Wi-Fi 의 주소를 알려 줍니다(VPN 은 수업 중 끄는 것을 권장) |
| 실습 칸이 "연결되지 않음" | 수강생 PC 의 한 줄 터미널이 켜져 있는지, **이 자리에 앉기**를 눌렀는지 |

## 보안 안내

- **교육장 LAN 은 평문 http 입니다.** 같은 Wi-Fi 에 있는 누구나(Wi-Fi 비밀번호를 아는 사람 포함) 강사 세션 쿠키(강사 계정 전체), 실습 쿠키(12시간 — 강사가 본 자리의 IDE·터미널), 자리 토큰(그 자리 사칭)을 엿볼 수 있고 `/join` 스크립트를 바꿔칠 수 있습니다. 믿을 수 있는(격리된) 망에서 쓰고, 민감한 수업은 리버스 프록시 뒤 https(`AXLAB_PUBLIC_URL`)로 운영하세요.
- **강사·보조강사는 수강생의 실습 환경을 열 수 있습니다** — 그 수강생 PC 의 OS 계정 권한으로 코드·터미널을 쓰는 것과 같습니다. 수업 전에 수강생에게 알려 주세요. 여러 수강생이 같은 OS 계정을 쓰는 공용 PC 에는 사람 사이 보안 경계가 없습니다.
- **만 14세 미만 수강생의 개인정보 동의는 운영자 책임입니다.** `axlab.yaml` 의 `legal.min_age` 는 스스로 계정을 만드는 화면(첫 설정·강사 가입·외부 로그인 첫 로그인)에만 나이 확인 칸을 띄웁니다 — 강사가 만든 명단 계정과 PIN 입장은 대상이 아닙니다. 저장 항목은 [`docs/privacy-data-inventory.md`](docs/privacy-data-inventory.md), 처리방침 초안은 [`docs/privacy-notice-template.md`](docs/privacy-notice-template.md).
- 취약점 신고: [SECURITY.md](SECURITY.md).

## 설정

- 운영 설정 파일 `axlab.yaml`(데이터 폴더, 처음 실행 때 주석 처리된 예시가 생깁니다): 운영자 정보·약관/처리방침 주소·최소 나이·로그인 공지·공개 주소·실습 포트 범위·외부 로그인 — 항목 설명은 [`axlab.example.yaml`](axlab.example.yaml).
- 환경 변수(`.env`): [`.env.example`](.env.example). 같은 설정이 둘 다 있으면 환경 변수가 이깁니다.
- 외부 로그인: [`docs/oss-external-login.md`](docs/oss-external-login.md). 리버스 프록시·자기 도메인 운영과 실습 화면 출처: [`docs/okf/operations.md`](docs/okf/operations.md).

## Docker 로 실행

```bash
docker compose -f deploy/compose.yml up -d --build
docker compose -f deploy/compose.yml logs -f axlab      # 배너(첫 설정 코드)
```

이미지는 [`deploy/Dockerfile`](deploy/Dockerfile) 로 이 PC 에서 만듭니다(미리 만든 공개 이미지는 아직 없습니다). 실습 포트 범위·LAN 주소 설정은 [`deploy/compose.yml`](deploy/compose.yml) 주석을 보세요.

## 라이선스

[Apache License 2.0](LICENSE) — Copyright 2026 주식회사 똑똑한청년들 (DDOK Inc.). [`NOTICE`](NOTICE), 서드파티 고지 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)(앱에서는 로그인 화면 아래 "오픈소스 라이선스").

개발 환경·테스트·구조·기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md), 보안 문제 신고는 [SECURITY.md](SECURITY.md), 행동 강령은 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
