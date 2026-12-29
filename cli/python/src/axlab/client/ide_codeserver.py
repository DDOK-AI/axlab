"""code-server 어댑터(macOS·Linux) — PATH 의 `code-server`.

`--auth none` 을 127.0.0.1 포트에 열면 이 PC 브라우저의 아무 웹 페이지(DNS 리바인딩 포함)나 IDE 를 쓸 수 있다.
그래서 TCP 포트를 열지 않고 **Unix 소켓**(`--socket`, 0700 비밀 폴더 안)에만 붙인다 — 브라우저는 Unix 소켓에 닿을 수
없고, 같은 OS 사용자 프로세스만 연다(로컬 프록시가 그 소켓으로 중계한다). Windows 는 code-server 를 지원하지 않는다.

- code-server 는 기준 경로 옵션이 없다(상대 경로로 동작) → 로컬 프록시가 `/lab/<id>/` 를 떼고 넘긴다.
- code-server 의 Origin 검사(Origin 호스트 = Host)를 위해 Host 를 cfg 의 labOrigin 호스트로 보낸다(server 가 Origin 을 그
  표준 출처로 바꿔 넘긴다 — LAN 에서 브라우저가 다른 IP 로 열어도 맞게).
- `--config <비밀 폴더>/config.yaml`(빈 설정 `{}` — 주석만 있으면 code-server 4.151 이 "input is empty" 로 끝난다) — 사용자의 ~/.config/code-server/config.yaml 이 bind-addr·auth·cert 를 더하지 못한다.
  그래도 뜬 뒤 IDE 트리에 TCP 수신 소켓이 있으면 끄고 멈춘다(ide_base, 실패 시 닫힘).
- 설정·최근 폴더·확장은 사람 폴더 안(.axlab/code-server) — 다음 사람에게 앞사람 기록·확장이 보이지 않게.
- 이 PC 에서 실제 code-server 로는 시험하지 못했다(가짜 서버로만) — 보고서 참고.
- 과정 venv 는 VS Code 와 같은 `.vscode/settings.json`(`python.defaultInterpreterPath`)으로 — ide_vscode.set_interpreter, SeatIde 가 쓴다.
"""

from __future__ import annotations

import os
from collections.abc import Sequence
from pathlib import Path
from urllib.parse import urlsplit

from .ide_base import IdeUnavailable, ProcessIde, which, write_secret
from .localproxy import IdeTarget

UNAVAILABLE = "code-server 를 찾지 못했어요. code-server 를 설치하거나(https://coder.com/docs/code-server/install) `--ide vscode`(VS Code serve-web)로 실행하세요."
UNSUPPORTED_OS = "code-server 는 Windows 를 지원하지 않아요. `--ide vscode`(VS Code serve-web)로 실행하세요."


def codeserver_binary() -> str | None:
    return which("code-server")


def codeserver_command(binary: str, socket_path: Path, workdir: Path, config: Path) -> list[str]:
    state = workdir / ".axlab" / "code-server"
    return [
        binary,
        "--config",
        str(config),
        "--socket",
        str(socket_path),
        "--auth",
        "none",  # 소켓이 문(0700 폴더) — TCP 포트는 열지 않는다
        "--disable-telemetry",
        "--disable-update-check",
        "--user-data-dir",
        str(state / "data"),
        "--extensions-dir",
        str(state / "extensions"),
        str(workdir),
    ]


class CodeServerIde(ProcessIde):
    name = "code-server"
    ready_status = (200, 302)

    def __init__(self, binary: str | None = None, *, pass_env: Sequence[str] = ()) -> None:
        super().__init__(pass_env=pass_env)
        self.binary = binary

    def prepare(self, workdir: Path, base_path: str, lab_origin: str, secret_dir: Path) -> tuple[Sequence[str], IdeTarget, dict[str, str]]:
        if os.name == "nt":
            raise IdeUnavailable(UNSUPPORTED_OS)
        binary = self.binary or codeserver_binary()
        if not binary:
            raise IdeUnavailable(UNAVAILABLE)
        sock = secret_dir / "ide.sock"
        target = IdeTarget(socket=str(sock), headers={"Host": urlsplit(lab_origin).netloc}, strip_prefix=base_path)
        config = write_secret(secret_dir / "config.yaml", "# axlab client 가 만든 빈 설정 — 옵션은 명령줄로만\n{}\n")
        return codeserver_command(binary, sock, workdir, config), target, {}

    def ready_path(self, base_path: str) -> str:
        return "/healthz"
