"""VS Code 어댑터 — `code serve-web`(Windows·macOS·Linux, VS Code 의 `code` 명령 — PATH 에 없으면 기본 설치 위치).

- 토큰: `--connection-token-file`(0600, 0700 비밀 폴더 안) — 명령줄에 없다(같은 PC 의 다른 OS 사용자가 `ps` 로 못 본다).
  serve-web 은 토큰을 질의 `tkn` 또는 쿠키 `vscode-tkn` 으로 받는다 — 로컬 프록시가 요청마다 쿠키로 붙이고(브라우저가
  보낸 같은 이름은 버린다), serve-web 이 매 응답 다시 심는 `vscode-tkn` Set-Cookie 와 토큰이 든 머리글은 버린다.
  압축 안 된 바디에 토큰이 나오면 그 응답을 끊는다(proxy_headers.BodyGuard).
- POSIX: TCP 포트 없이 `--socket-path`(0700 비밀 폴더 안) — 브라우저가 닿을 수 없다. Windows: 127.0.0.1 TCP.
- 기준 경로 `--server-base-path`, 처음 여는 폴더 `--default-folder`(사람 폴더), 확장·설정 `--server-data-dir`(사람 폴더 안).
- 처음에는 serve-web 이 VS Code 서버를 내려받는다(약 600MB, ~/.vscode/cli 에 한 번 — 사람마다 다시 받지 않는다).
  그동안은 202 "downloading" 화면이고, 준비되면 200.
- VS Code 1.144 의 실제 `code serve-web` 으로 시험했다(test_vscode_real.py).
- 과정 venv: 사람 폴더 `.vscode/settings.json` 의 `python.defaultInterpreterPath` 를 그 venv 의 python 으로(set_interpreter —
  다른 키는 그대로, 고칠 수 없는 JSON(주석 등)이면 덮지 않고 경고). code-server 도 같은 파일을 읽는다. SeatIde 가 course 프레임마다 부른다.
"""

from __future__ import annotations

import json
import logging
import os
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path, PureWindowsPath
from typing import Optional

from .course_apply import _atomic_write
from .ide_base import IdeUnavailable, ProcessIde, free_port, new_token, which, write_secret
from .localproxy import LOOPBACK, IdeTarget

log = logging.getLogger("axlab.client")

INTERPRETER_KEY = "python.defaultInterpreterPath"

TOKEN_COOKIE = "vscode-tkn"
VSCODE_START_TIMEOUT = 300.0  # 처음에는 serve-web 이 VS Code 서버를 내려받는다

UNAVAILABLE = (
    "VS Code 의 `code` 명령을 찾지 못했어요. VS Code 를 설치하거나, 명령 팔레트에서 "
    "'Shell Command: Install code command in PATH'(Windows 는 설치 시 'PATH 에 추가')를 켠 뒤 다시 실행하세요."
)


def set_interpreter(workdir: Path, python: Path) -> Optional[bool]:
    """`.vscode/settings.json` 에 과정 venv 를 기본 인터프리터로 병합. 바꿨으면 True, 이미 같으면 False,
    읽을 수 없어(주석·깨진 JSON·읽기 실패) 그대로 뒀으면 None — 부르는 쪽이 자리 대시보드에 알린다."""
    path = workdir / ".vscode" / "settings.json"
    settings: dict = {}
    try:
        text = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        text = None
    except OSError as e:
        log.warning(".vscode/settings.json 을 읽지 못해 과정 인터프리터를 넣지 않았어요(%s)", type(e).__name__)
        return None
    if text is not None and text.strip():
        try:
            loaded = json.loads(text)
        except ValueError:
            loaded = None
        if not isinstance(loaded, dict):
            log.warning(".vscode/settings.json 을 읽을 수 없어(주석·깨진 JSON) 그대로 뒀어요 — 인터프리터는 직접 고르세요: %s", python)
            return None
        settings = loaded
    if settings.get(INTERPRETER_KEY) == str(python):
        return False
    settings[INTERPRETER_KEY] = str(python)
    path.parent.mkdir(exist_ok=True)
    _atomic_write(path, json.dumps(settings, ensure_ascii=False, indent=2) + "\n", private=False)
    return True


def _default_locations(platform: str | None = None, environ: Mapping[str, str] | None = None) -> list[str]:
    """`code` 셸 명령 없이 앱만 설치된 경우의 기본 위치"""
    platform = platform or sys.platform
    env = os.environ if environ is None else environ
    if platform == "darwin":
        rel = "Visual Studio Code.app/Contents/Resources/app/bin/code"
        return [f"/Applications/{rel}", str(Path.home() / "Applications" / rel)]
    if platform == "win32":
        out = []
        for var, sub in (("LOCALAPPDATA", "Programs/Microsoft VS Code"), ("PROGRAMFILES", "Microsoft VS Code"), ("PROGRAMFILES(X86)", "Microsoft VS Code")):
            base = env.get(var)
            if base:
                out.append(str(PureWindowsPath(base, sub, "bin", "code.cmd")))
        return out
    return ["/usr/share/code/bin/code", "/snap/bin/code"]


def code_binary() -> str | None:
    found = which("code")
    if found:
        return found
    for p in _default_locations():
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def vscode_command(code: str, base_path: str, token_file: Path, workdir: Path, *, sock: Path | None = None, port: int | None = None) -> list[str]:
    bind = ["--socket-path", str(sock)] if sock else ["--host", LOOPBACK, "--port", str(port)]
    return [
        code,
        "serve-web",
        *bind,
        "--server-base-path",
        base_path,
        "--connection-token-file",
        str(token_file),
        "--accept-server-license-terms",
        "--server-data-dir",
        str(workdir / ".axlab" / "vscode"),
        "--default-folder",
        str(workdir),
        "--disable-telemetry",
    ]


class VscodeIde(ProcessIde):
    name = "vscode"

    def __init__(self, code: str | None = None, *, pass_env: Sequence[str] = ()) -> None:
        super().__init__(pass_env=pass_env)
        self.code = code
        self.start_timeout = VSCODE_START_TIMEOUT

    def prepare(self, workdir: Path, base_path: str, lab_origin: str, secret_dir: Path) -> tuple[Sequence[str], IdeTarget, dict[str, str]]:
        code = self.code or code_binary()
        if not code:
            raise IdeUnavailable(UNAVAILABLE)
        token = new_token()
        token_file = write_secret(secret_dir / "connection-token", token)
        auth = {"cookies": {TOKEN_COOKIE: token}, "secrets": (token,)}
        if os.name == "nt":
            port = free_port()
            return vscode_command(code, base_path, token_file, workdir, port=port), IdeTarget(port, **auth), {}
        sock = secret_dir / "ide.sock"
        return vscode_command(code, base_path, token_file, workdir, sock=sock), IdeTarget(socket=str(sock), **auth), {}
