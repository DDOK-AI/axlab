# axlab

AXLAB 실시간 강의·실습 학습 지원 플랫폼의 CLI입니다. 교육생 PC 에서는 `axlab[client]` 로 자기 PC 의 IDE(Jupyter·VS Code)를
강의 화면의 실습 칸에 연결합니다.

## 설치·실행 (교육생 PC)

강사 화면(서버 시작 배너·학습 화면 실습 칸)에 나온 한 줄을 그대로 실행합니다. 관리자 권한은 필요 없습니다.

```bash
curl -fsSL http://<강사PC주소>:<포트>/join | sh          # macOS·Linux
irm http://<강사PC주소>:<포트>/join.ps1 | iex             # Windows PowerShell
```

스크립트는 서버가 만들어 주며 서버 주소·서버 버전이 박혀 있습니다. uv 가 없으면 사용자 폴더에 설치(공식 설치 프로그램, 고정 버전)하고,
서버와 같은 버전의 client 를 의존성 고정 목록 그대로 설치해 `axlab join <서버주소>` 를 실행합니다. 직접 실행하려면(uv 가 있을 때):

```bash
uvx --python ">=3.11,<3.15" "axlab[client]==<서버버전>" join http://<강사PC주소>:<포트>
```

1. 이 PC 를 "자리"로 등록하고 브라우저를 엽니다(안 열리면 터미널에 나온 주소를 직접 여세요).
2. 브라우저에서 로그인하고 **이 자리에 앉기**를 누릅니다.
3. 강의 화면의 실습 칸에 이 PC 의 IDE 가 나타납니다. 터미널 창은 수업 동안 켜 두세요(끄면 실습 칸이 "연결되지 않음"으로 바뀝니다 — 끝내려면 Ctrl+C).

다음부터 같은 명령을 다시 실행하면 등록한 자리를 그대로 씁니다. 다른 사람이 이 PC 에 앉으면 그 사람 폴더에서 IDE 를 다시 띄웁니다.

앉으면 사람 폴더(`~/axlab/<과정>/<사람>/`)에 강사가 정한 것이 들어옵니다.

- `.env` — 과정 환경 변수와 내 API 키. AXLAB 이 관리하는 파일이라 직접 고친 내용은 다음 갱신 때 덮어써집니다(macOS·Linux 는 본인만 읽기,
  Windows 는 사용자 프로필 기본 권한). 같은 변수는 IDE 의 `os.environ` 에도 들어갑니다 — 수업 중에 바뀐 값은 `.env` 에는 바로,
  Jupyter 는 새로 띄우거나 다시 시작한 커널부터(과정 커널 spec 에 지금 값을 적어 둡니다 — 열려 있던 Jupyter 를 다시 띄우지 않음),
  IDE 프로세스(VS Code·Jupyter 터미널)에는 IDE 를 시작할 때의 값이라 다음에 IDE 를 열 때(다시 앉기·client 다시 실행) 들어갑니다. 값은 python-dotenv 가 그대로 읽는 꼴로
  적습니다(보통 작은따옴표. 값에 `'`·`\`·줄바꿈이 있으면 큰따옴표 — 그때 값 안의 `${…}` 는 python-dotenv 가 다른 변수로 바꿀 수 있어요).
- 실습 자료 — **없는 파일만** 풉니다(`.env`·`.axlab` 자리는 풀지 않음, 실행 파일 표시는 유지). 내가 고친 파일은 새 버전이 와도 그대로이고, 원본이 필요하면 그 파일을 지우거나 이름을 바꾼 뒤 강사가
  새 버전을 올리면 다시 받습니다(같은 버전은 다시 풀지 않습니다 — `.axlab/materials.json`).
- 실습 패키지 — 강사가 고른 묶음(+ 직접 추가)을 **과정별 가상 환경** `~/axlab/<과정>/.venv` 에 uv 로 설치합니다(같은 PC·같은 과정이면
  함께 씀, Python 은 client 와 같은 판). 설치는 뒤에서 돌고 IDE 는 바로 열립니다. 같은 목록이면 다시 설치하지 않습니다(`.venv/.axlab-req`),
  설치 기록은 `~/axlab/<과정>/.venv-install.log`. 상태(설치 중·준비됨·실패 + 한 줄)는 강사의 자리 대시보드에 보입니다.
  - Jupyter: 커널 '과정 환경'(`axlab-course`)이 기본 커널입니다. 처음 설치가 끝나기 전·실패했을 때는 같은 이름의 커널이 기본 Python 으로 뜨고,
    설치가 끝난 뒤 커널을 다시 시작하면 과정 환경이 됩니다. 목록이 바뀌어 다시 설치하는 동안·실패한 뒤에도 이미 있던 과정 환경을 그대로 씁니다.
  - VS Code·code-server: 설치가 끝나면 사람 폴더 `.vscode/settings.json` 의 `python.defaultInterpreterPath` 를 그 venv 로 맞춥니다(다른 설정은 그대로,
    주석이 든 settings.json 은 고치지 않고 로그로 알림 — 그때는 인터프리터를 직접 고르세요).
  - 인터넷이 없으면 '패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요' 로 보이고 IDE 는 기본 Python 으로 씁니다. 인터넷·시간 초과 실패는
    5초 → 15초 → 1분 → 그 뒤 5분마다 스스로 다시 해 봅니다(패키지 풀이가 없는 등 다시 해도 같은 실패는 강사가 설정을 바꿀 때까지 기다림).
  - 같은 PC 에서 client 를 둘 띄워도 같은 과정 환경을 동시에 고치지 않습니다(`~/axlab/<과정>/.venv.lock`, 30분 넘은 잠금은 치움).
  - 다른 과정 자리에 앉으면 앞 과정의 설치는 멈춥니다(다음에 그 과정에 앉을 때 다시 설치).
  - uv 는 `AXLAB_UV` → PATH(지금 폴더는 보지 않음) → `/join` 이 설치한 곳(`~/.local/bin` 등) 순서로 찾습니다. Windows 는 `uv.exe` 만 씁니다. uv 에는 PATH·HOME·로캘·프록시(`HTTP(S)_PROXY`·`NO_PROXY`)·`UV_CACHE_DIR`
    (Windows 는 시스템 폴더 변수)만 넘기고, 과정 환경 변수(API 키 등)는 넘기지 않습니다.

```bash
uvx --python ">=3.11,<3.15" "axlab[client]==<서버버전>" client status   # 이 PC 의 자리 정보·서버 버전
uvx --python ">=3.11,<3.15" "axlab[client]==<서버버전>" client leave    # 자리 폐기(토큰 무효 — 다시 쓰려면 join)
```

## IDE 고르기

강사 화면의 한 줄에 `AXLAB_IDE` 만 붙입니다 — 버전·의존성 고정 설치는 그대로입니다.

```bash
curl -fsSL http://<강사PC주소>:<포트>/join | AXLAB_IDE=vscode sh        # VS Code 의 `code serve-web`
curl -fsSL http://<강사PC주소>:<포트>/join | AXLAB_IDE=code-server sh   # macOS·Linux 만
curl -fsSL http://<강사PC주소>:<포트>/join | AXLAB_IDE=jupyter sh       # 기본 — 함께 설치되어 따로 설치할 것이 없다
```

```powershell
$env:AXLAB_IDE='vscode'; irm http://<강사PC주소>:<포트>/join.ps1 | iex   # Windows PowerShell
```

- `--ide` 를 빼면 설치된 것을 고릅니다: Jupyter(늘 함께 설치됨) → VS Code → code-server.
- **VS Code**: `code` 명령이 PATH 에 없어도 기본 설치 위치를 찾습니다 — macOS `/Applications/Visual Studio Code.app`(또는 `~/Applications`),
  Windows `%LOCALAPPDATA%\Programs\Microsoft VS Code`·`Program Files`, Linux `/usr/share/code`·`/snap/bin`.
  처음 한 번은 VS Code 서버(약 600MB)를 내려받느라 몇 분 걸립니다(`~/.vscode/cli`, 사람마다 다시 받지 않음).
- **code-server**: PATH 의 `code-server` 를 씁니다. 안전하게 띄울 수 없으면(예: 사용자 설정 때문에 TCP 포트를 열면) 멈추고 이유를 알려 줍니다 — 그대로 계속하지 않습니다. Windows 는 지원하지 않습니다(`--ide vscode` 를 쓰세요).
- 작업 폴더는 앉은 사람마다 `~/axlab/<과정>/<사람>/` 입니다(`AXLAB_WORKSPACE` 로 바꿀 수 있음). IDE 설정·확장·Jupyter 커널 목록·셸 기록도 그 폴더의 `.axlab/` 안에 둡니다.
  Jupyter 커널은 함께 설치된 python3 와 그 사람이 직접 만든 커널(`python -m ipykernel install --user …`)만 보입니다 — PC 주인의 전역 커널은 보이지 않습니다.

## 네트워크

- **방화벽 설정이 필요 없습니다.** client 는 서버로 나가는 연결 하나만 쓰고, 이 PC 에 들어오는 포트를 열지 않습니다.
  IDE 는 이 PC 안에서만(macOS·Linux 는 Unix 소켓, Windows 는 127.0.0.1) 들립니다.
- **프록시를 쓰지 않습니다.** `HTTP(S)_PROXY` 가 설정돼 있어도 서버와 IDE 에 직접 연결합니다(교육장 LAN 주소가 프록시로 새거나 자리 토큰이 프록시를 거치지 않게).
  그래서 프록시를 거쳐야만 밖으로 나갈 수 있는 망에서 바깥 서버에 붙을 수는 없습니다.
- IDE·커널에는 환경 변수를 허용 목록(PATH·HOME·로캘·임시 폴더 등)만 넘깁니다. 사내 인증서·프록시가 있어야 커널에서 `pip install` 이 되는 망이면
  `--pass-env` 로 직접 고르세요(여러 번 가능, 이름만 — 값은 이 PC 환경에서 읽음):

  ```bash
  uvx --python ">=3.11,<3.15" "axlab[client]==<서버버전>" join <서버주소> --pass-env SSL_CERT_FILE --pass-env REQUESTS_CA_BUNDLE --pass-env HTTPS_PROXY
  ```

  넘긴 값은 그 사람의 코드(커널·터미널)가 읽을 수 있으니 비밀(API 키·비밀번호)은 넘기지 마세요.
  `<서버버전>` 은 서버 배너·`/api/version` 의 버전입니다. 직접 실행하는 `uvx` 줄은 client 버전만 고정합니다 — 의존성 전체 고정 목록은 `/join` 한 줄만 씁니다.

## 문제 해결

| 보이는 것 | 할 일 |
|---|---|
| `서버에 연결하지 못했어요(…)` | 주소·포트를 확인하세요(강사 화면 그대로, `http://` 포함). 같은 Wi-Fi 인지, 강사 PC 방화벽이 AXLAB 서버 프로그램을 허용했는지 강사에게 확인하세요. |
| `…터널 규약…이 달라 연결할 수 없어요` / `…최저 버전…보다 낮아 연결할 수 없어요` (종료 코드 2) | 메시지에 나온 강사 화면의 한 줄(`curl -fsSL <서버>/join \| sh`, Windows `irm <서버>/join.ps1 \| iex`)을 다시 실행하세요 — 서버 버전의 client 가 설치됩니다. `버전이 달라요 — 동작은 하지만…` 은 경고일 뿐입니다. |
| `이 자리가 폐기됐어요` (종료 코드 3 — 터널 닫힘 4001) | 강사가 자리를 지웠거나 `client leave` 를 했습니다. 저장된 자리 정보는 지워졌으니 `join` 을 다시 실행하면 새 자리로 등록됩니다. |
| `다른 PC 가 이 자리의 토큰으로 연결하고 있어요` / `다른 PC 가 이 자리로 연결하고 있어 멈췄어요` | 같은 자리 정보(`~/.axlab/client.json`)로 다른 PC 가 붙어 있습니다. 그 PC 의 client 를 끄거나, 이 PC 에서 `client leave` 뒤 `join` 하세요. |
| `Jupyter 가 이 환경에 없어요` | `"axlab[client]"` (따옴표 포함)로 실행했는지 확인하세요 — 따옴표가 없으면 셸이 `[client]` 를 다르게 읽습니다. |
| `` VS Code 의 `code` 명령을 찾지 못했어요 `` | VS Code 를 설치하거나, 명령 팔레트에서 "Shell Command: Install 'code' command in PATH"(Windows 는 설치할 때 "PATH 에 추가")를 켜세요. |
| `code-server 를 찾지 못했어요` / `…TCP 포트를 열었어요` | code-server 를 설치하거나 `--ide vscode` 를 쓰세요. TCP 포트 오류면 `~/.config/code-server/config.yaml` 의 설정을 확인하세요. |
| 실습 칸에 "실습 화면을 열 수 없어요" | 실습 칸이 자동으로 한 번 다시 엽니다. 그래도 남으면 실습 칸의 **다시 열기**를 누르세요(로그아웃했거나 다른 자리에 앉았으면 그 자리에서 다시 앉기). |

자세한 로그: `uvx --python ">=3.11,<3.15" "axlab[client]==<서버버전>" -v join <서버주소>`. 로그는 `~/axlab/.logs/client.log` 에도 남습니다
(2MB × 3개 회전). 로그에 키·토큰은 가려서 남아요 — 아주 짧은 값은 가리지 못할 수 있어요.

## 공용 PC 주의

자리 정보는 `~/.axlab/client.json`(본인만 읽기)에 저장됩니다(`AXLAB_HOME` 으로 폴더를 바꿀 수 있음).

여러 교육생이 **같은 OS 계정**을 쓰면 사람 사이에 보안 경계가 없습니다. 사람별 폴더는 다음 사람 화면에 앞사람 파일이 보이지 않게 할 뿐, 한 사람이
앞사람 폴더를 읽거나, 다음 사람 세션에서 돌 코드를 심거나(`%pip install`·셸 시작 파일·VS Code 확장 등 공유 위치), `~/.axlab/client.json` 의 자리
토큰을 가져가 다른 PC 에서 이 자리를 사칭하는 것을 막지 못합니다. 교육생마다 OS 계정을 나누는 것(또는 수업마다 초기화되는 PC)이 유일한 진짜 경계입니다.

## 강사 PC (서버)

```bash
uvx --python ">=3.11,<3.15" "axlab[server]==<버전>"          # = axlab server — 데이터 ~/axlab-data, 0.0.0.0:3000
uvx --python ">=3.11,<3.15" "axlab[server]==<버전>" server --port 3100 --data-dir ~/class-a
```

uv 설치·Windows 줄은 레포 README 의 "한 줄 설치". server extra 는 Node 런타임(`nodejs-wheel-binaries`)과 서버 번들(`axlab-server`, OS·아키텍처별 wheel)을 고정 버전으로 설치합니다.

## 개발

```bash
uv run --extra client pytest
```

수강생 스크립트를 로컬 wheel 로 시험(개발 전용): `AXLAB_CLIENT_SPEC='axlab[client] @ file:///…/axlab-<버전>-py3-none-any.whl' sh -c 'curl -fsSL http://127.0.0.1:3000/join | sh'`.
