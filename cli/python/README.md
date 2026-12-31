# AXLP

**강사 PC 한 대로 여는 실시간 강의·실습 플랫폼**

교안에 판서하면 수강생 화면에 바로 보이고, 수강생 PC의 Jupyter와 VS Code가 강의 화면 안에 열립니다. 강사는 강의실 화면에서 모두의 상태를 보고, 막힌 사람의 실습을 바로 도와줄 수 있습니다.

![강의실 화면](https://raw.githubusercontent.com/DDOK-AI/axlp/main/docs/images/seats.png)

## 강사

[uv](https://docs.astral.sh/uv/)가 있으면 한 줄로 시작합니다.

```bash
uvx --python ">=3.11.5,<3.15" "axlp[server]==1.0.1"
```

터미널에 나온 첫 설정 링크를 열어 강사 계정을 만드세요. uv가 없다면 [빠른 시작](https://github.com/DDOK-AI/axlp#빠른-시작)의 명령을 쓰면 됩니다. Windows(x64), macOS 13 이상, Linux(glibc, x64·arm64)에서 실행됩니다.

## 수강생

강사 화면에 나온 한 줄을 그대로 실행하세요. 관리자 권한은 필요 없습니다.

```bash
curl -fsSL http://<강사 PC 주소>:3000/join | sh        # macOS·Linux
```

```powershell
irm http://<강사 PC 주소>:3000/join.ps1 | iex           # Windows PowerShell
```

브라우저가 열리면 로그인하고 **이 자리에 앉기**를 누릅니다. 터미널 창은 수업이 끝날 때까지 켜 두세요.

자리에 앉으면 강사와 보조강사가 이 PC의 실습 환경을 열어 볼 수 있습니다. 누가 언제 열었는지는 실습 화면에서 확인할 수 있습니다.

## 더 보기

- [가이드](https://github.com/DDOK-AI/axlp/wiki): 강사, 수강생, 운영자용 안내
- [수강생 프로그램 자세히](https://github.com/DDOK-AI/axlp/blob/main/docs/client-reference.md): IDE 고르기, 네트워크, 문제 해결
- [소스 코드](https://github.com/DDOK-AI/axlp), [변경 기록](https://github.com/DDOK-AI/axlp/blob/main/CHANGELOG.md)

Apache License 2.0
