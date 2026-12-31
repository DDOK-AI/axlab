# AXLP

**AX Learning Platform — 강사 PC 한 대로 여는 실시간 강의·실습 플랫폼**

[![License](https://img.shields.io/badge/license-Apache--2.0-1C3C83)](LICENSE)
[![PyPI](https://img.shields.io/pypi/v/axlp?color=1C3C83)](https://pypi.org/project/axlp/)

[English](README.en.md) · [가이드](docs/wiki/Home.md) · [릴리스](https://github.com/DDOK-AI/axlp/releases) · [변경 기록](CHANGELOG.md) · [기여](CONTRIBUTING.md) · [보안](SECURITY.md)

교안에 판서하면 수강생 화면에 바로 보입니다. 수강생 PC의 Jupyter와 VS Code는 강의 화면 안에 열립니다. 강사는 강의실 화면에서 모두의 상태를 보다가, 막힌 사람이 있으면 그 사람의 실습을 바로 열어 도와줄 수 있습니다.

클라우드 계정은 없어도 됩니다. 강의 데이터는 강사 PC의 폴더 하나에 모입니다.

![강사 강의 화면 — 교안 위에 판서하고 수강생에게 쪽을 공유하는 중](docs/images/lecture.png)

## 빠른 시작

강사 PC에서 아래 명령 한 줄을 실행하세요. 설치부터 실행까지 한 번에 됩니다. 관리자 권한은 필요 없습니다.

```powershell
# Windows(PowerShell)
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"; & "$env:USERPROFILE\.local\bin\uvx.exe" --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

```bash
# macOS·Linux
curl -LsSf https://astral.sh/uv/install.sh | sh && ~/.local/bin/uvx --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

```bash
# uv가 이미 있으면
uvx --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

> 강사 PC는 **Windows(x64)**, **macOS 13 이상(Apple Silicon·Intel)**, **Linux(glibc, x64·arm64)** 에서 됩니다. Alpine처럼 다른 환경이라면 [Docker](#docker로-실행)로 실행하세요.

서버가 뜨면 세 단계만 거치면 됩니다.

1. 터미널에 나온 **첫 설정 링크**를 열어 강사 계정을 만듭니다. 운영체제가 방화벽 허용을 물으면 **허용**합니다.
2. 과정을 만들고 입장 비밀번호를 정한 뒤, 수강생에게 **접속 주소·PIN·입장 비밀번호**를 알려 줍니다.
3. 실습도 하려면 수강생에게 강사 화면에 나온 한 줄을 자기 PC에서 실행하게 합니다.

```bash
curl -fsSL http://<강사 PC 주소>:3000/join | sh        # macOS·Linux
```

```powershell
irm http://<강사 PC 주소>:3000/join.ps1 | iex           # Windows PowerShell
```

처음이라면 [강사 빠른 시작](docs/wiki/강사-빠른-시작.md)을 따라 해 보세요. 수강생에게는 [수강생 가이드](docs/wiki/수강생-가이드.md)를 보내면 됩니다.

### 끄기, 다시 켜기, 올리기

- **끄기:** 서버가 도는 터미널에서 `Ctrl+C`를 누릅니다.
- **다시 켜기:** 같은 명령을 다시 실행합니다. 계정과 과정은 `~/axlp-data` 폴더에 그대로 있습니다.
- **새 버전으로 올리기:** 서버를 끄고 `~/axlp-data`를 복사해 둔 뒤, 명령의 버전 번호만 바꿔 실행합니다. 새 버전은 [릴리스](https://github.com/DDOK-AI/axlp/releases)에서 확인합니다.
- **포트나 데이터 폴더 바꾸기:** 명령 끝에 `server --port 4000`이나 `server --data-dir <폴더>`를 붙입니다.

## 할 수 있는 일

| | |
|---|---|
| **교안과 판서** | PDF·HTML 교안에 펜, 형광펜, 도형, 텍스트로 판서합니다. 긋고 있는 획까지 수강생에게 실시간으로 보입니다. 수강생은 나만 보는 필기를 남기고, 지난 판서를 순서대로 다시 볼 수 있습니다 |
| **실습 칸** | 수강생 PC의 Jupyter나 VS Code를 강의 화면 안에 엽니다. 수강생 PC에 포트를 열지 않습니다 |
| **강의실 화면** | 연결, CPU와 메모리, 패키지 설치 상태를 보고 필요하면 수강생의 실습을 열어 도와줍니다. 누가 언제 열었는지는 수강생도 볼 수 있습니다 |
| **실습 준비물** | 실습 자료, 패키지, 환경 변수를 모든 수강생 PC에 한 번에 나눠 줍니다. AI 실습용 OpenRouter 키를 사람마다 한도를 정해 발급할 수도 있습니다 |
| **RunPod 실습(선택)** | 수강생 PC 대신 클라우드 GPU에서 실습합니다. 쓰지 않으면 자동으로 꺼지고, 과정마다 예산을 정해 둘 수 있습니다 |
| **퀴즈** | 객관식·단답형, 서버 채점, 임시 저장, 마감 때 자동 제출, 응시 현황 |
| **자료와 소통** | 자료실과 과제 제출, 채널, 1:1 메시지, 스레드 |
| **입장과 기록** | PIN·명단(CSV)·외부 로그인(OIDC), 보조강사 권한, 감사 기록 |

## 화면 둘러보기

**강의실** 화면에는 교탁 앞에 수강생 책상이 놓입니다. 누가 접속했는지, 누가 끊겼는지, 누구의 PC에서 설치가 막혔는지 한눈에 보입니다.

![강의실 화면: 교탁 앞에 수강생 12명의 책상이 놓이고 한 명은 연결이 끊긴 모습](docs/images/seats.png)

<table>
<tr>
<td width="50%"><img src="docs/images/learn.png" alt="왼쪽은 강사 판서가 보이는 교안, 오른쪽은 수강생 PC의 Jupyter"></td>
<td width="50%"><img src="docs/images/seat-view.png" alt="강의실 화면에서 수강생의 Jupyter를 연 모습"></td>
</tr>
<tr>
<td align="center"><b>수강생 화면</b><br>강사를 따라가는 교안과 내 PC의 Jupyter</td>
<td align="center"><b>실습 도와주기</b><br>강의실에서 책상의 모니터를 누르면 그 수강생의 실습이 열립니다</td>
</tr>
<tr>
<td width="50%"><img src="docs/images/quiz.png" alt="퀴즈 응시 현황 표"></td>
<td width="50%"><img src="docs/images/prep.png" alt="과정 설정의 교안, 패키지, 실습 자료"></td>
</tr>
<tr>
<td align="center"><b>퀴즈</b><br>누가 냈고 몇 점인지 바로 확인</td>
<td align="center"><b>수업 준비</b><br>교안, 패키지, 실습 자료를 한 곳에서 등록</td>
</tr>
</table>

## 어떻게 돌아가나

```mermaid
flowchart LR
  T["강사 브라우저"] --> S
  L["수강생 브라우저"] --> S
  S["강사 PC — axlp[server]<br/>교안 · 판서 · 퀴즈 · 채팅 · 실습 중계"]
  C["수강생 PC — axlp[client]<br/>Jupyter · VS Code"] -- "바깥으로 나가는 연결 하나" --> S
  S --- D[("데이터 폴더 하나")]
  S -. "선택" .-> R["RunPod<br/>클라우드 실습"]
```

실습 방식은 과정마다 고릅니다.

| | 수강생 PC(기본) | RunPod |
|---|---|---|
| 실습이 도는 곳 | 수강생 각자의 PC | 강사의 RunPod 계정 |
| 수강생이 할 일 | 한 줄 명령 실행 | 브라우저에서 **실습 열기** |
| 비용 | 없음 | 켜 둔 시간만큼 |
| GPU | 그 PC에 있으면 | NVIDIA GPU 선택 |

## 요구 사항

| | |
|---|---|
| 강사 PC(서버) | Windows 10 이상(x64), macOS 13 이상(Apple Silicon·Intel), Linux(glibc, x64·arm64) |
| 수강생 PC(실습) | Python 3.11.5~3.14가 도는 Windows·macOS·Linux. Python은 한 줄 명령이 준비합니다 |
| 브라우저 | Chrome·Edge 125 이상, Safari 18 이상 |
| 네트워크 | 강사와 수강생이 같은 Wi-Fi나 유선망. 서버 포트 3000, 실습 포트 3100~3999 |

Alpine Linux, Windows arm64, 32비트 PC용 패키지는 없습니다. 이런 환경에서는 Docker나 소스로 실행하세요.

## Docker로 실행

```bash
git clone https://github.com/DDOK-AI/axlp.git && cd axlp
docker compose -f deploy/compose.yml up -d --build
docker compose -f deploy/compose.yml logs axlp      # 첫 설정 코드
```

이미지는 그 PC에서 만듭니다. 공개 주소, 프록시, 백업, 업그레이드는 [설치와 운영](docs/wiki/설치와-운영.md)에 있습니다.

## RunPod 실습

과정 설정에서 RunPod API 키를 넣고 실습 방식을 바꾸면, 수강생마다 Jupyter와 VS Code가 든 클라우드 컴퓨터가 하나씩 열립니다. 요금은 강사의 RunPod 계정에서 나갑니다.

**파드 주소에는 비밀번호가 없습니다.** 주소를 아는 사람은 그 파드와 환경 변수를 볼 수 있으니 중요한 비밀값은 넣지 마세요. 서버를 끄면 자동 정지도 멈춥니다. 수업이 끝나면 서버를 끄기 전에 **모두 종료**를 눌러 주세요. 설정 순서와 작업 보존 방식은 [RunPod 실습](docs/wiki/RunPod-실습.md)에 있습니다.

## 보안 안내

- **교육장 LAN은 평문 http입니다.** 같은 Wi-Fi의 다른 사람이 로그인 정보를 엿보거나 설치 스크립트를 바꿀 수 있습니다. 믿을 수 있는 망에서 쓰고, 민감한 수업은 https 프록시 뒤에서 운영하세요.
- **강사와 보조강사는 수강생의 실습 환경을 열 수 있습니다.** 그 PC의 계정으로 코드를 실행하는 것과 같으니 수업 전에 알려 주세요.
- **여럿이 같은 PC 계정을 쓰면 사람 사이의 보안 경계가 없습니다.**
- 만 14세 미만을 포함해, 강사가 만든 계정과 PIN으로 들어온 수강생의 개인정보 동의는 운영자가 받아야 합니다.

자세한 내용은 [보안과 개인정보](docs/wiki/보안과-개인정보.md), 취약점 신고는 [SECURITY.md](SECURITY.md)를 보세요.

## 문서

| 강사 | 수강생 | 운영자 | 개발자 |
|---|---|---|---|
| [빠른 시작](docs/wiki/강사-빠른-시작.md) | [수강생 가이드](docs/wiki/수강생-가이드.md) | [설치와 운영](docs/wiki/설치와-운영.md) | [개발자 가이드](docs/wiki/개발자-가이드.md) |
| [수업 운영](docs/wiki/수업-운영-가이드.md) | [문제 해결](docs/wiki/문제-해결.md) | [보안과 개인정보](docs/wiki/보안과-개인정보.md) | [기여 안내](CONTRIBUTING.md) |
| [실습 환경 준비](docs/wiki/실습-환경-준비.md) | | [외부 로그인](docs/oss-external-login.md) | [설계 문서](docs/okf/index.md) |
| [RunPod 실습](docs/wiki/RunPod-실습.md) | | [설정 예시](axlp.example.yaml) | [알려진 제약](docs/okf/known-limits.md) |

## 지금 버전의 범위

화면은 한국어만 지원하고 시각은 한국 시각입니다. 평가는 퀴즈까지이고 AI 튜터와 순위표는 없습니다. RunPod 실습은 Chrome과 Edge에서 확인했고, Safari와 Firefox에서는 아직 확인하지 못했습니다. 나머지는 [알려진 제약](docs/okf/known-limits.md)에 있습니다.

## 기여와 라이선스

버그 신고와 제안은 [이슈](https://github.com/DDOK-AI/axlp/issues)로, 코드는 풀 리퀘스트로 보내 주세요. 먼저 [기여 안내](CONTRIBUTING.md)와 [행동 강령](CODE_OF_CONDUCT.md)을 읽어 주세요.

[Apache License 2.0](LICENSE) — Copyright 2026 주식회사 똑똑한청년들(DDOK Inc.). [NOTICE](NOTICE), [서드파티 고지](THIRD_PARTY_NOTICES.md).
