"""Jupyter 어댑터 — client extra 로 설치된 jupyterlab 을 같은 인터프리터로 띄운다.

보안(로컬 웹 페이지·DNS 리바인딩도 127.0.0.1 에 닿는다):
- POSIX: HTTP 서버는 TCP 포트 없이 0700 비밀 폴더 안 Unix 소켓(ServerApp.sock, 0600) — 브라우저가 닿을 수 없고 빈 포트 경합도 없다.
  (커널은 여전히 127.0.0.1 ZMQ 포트 — 연결 파일의 HMAC 키로 서명된 메시지만 받는다.)
  Windows: 127.0.0.1 TCP(ide_base 가 그 포트를 듣는 프로세스가 이 IDE 트리인지 확인한다).
- 어느 쪽이든 토큰 필수(IdentityProvider.token, 시작마다 새로). 토큰은 0600 설정 파일로만 넘긴다(명령줄은 `ps` 로 보인다).
- 브라우저는 토큰을 모른다: 로컬 프록시가 `Authorization: token …` 를 붙이고, JupyterLab 이 HTML(page_config)에 넣는 토큰은
  page_config_hook 으로 비운다.
- Host 머리글은 브라우저 것 그대로라(실습 출처) allow_remote_access 가 필요하다 — 위 두 조건과 함께일 때만 켠다.
- 설정 폴더(JUPYTER_CONFIG_DIR)는 시작마다 만든 비밀 폴더 — 사용자의 ~/.jupyter 설정이 토큰·바인드를 덮지 못한다.
- JupyterLab 설정·작업 공간(열린 탭 목록)은 사람 폴더 안(.axlab/lab) — 다음 사람에게 앞사람의 파일 이름이 보이지 않게.
- 커널 목록: 데이터 폴더(JUPYTER_DATA_DIR)를 사람 폴더 안(.axlab/jupyter)으로, 커널을 찾는 곳은 그 폴더의 kernels 하나로
  (KernelSpecManager.kernel_dirs) — PC 주인의 전역 커널(~/Library/Jupyter·~/.local/share/jupyter·/usr/local/share/jupyter)은
  보이지 않고, 함께 설치된 python3(이 client 의 인터프리터) + 그 사람이 `ipykernel install --user` 로 만든 커널만 보인다.
- 과정 커널 `axlab-course`("과정 환경"): course 프레임마다 SeatIde 가 그 사람 데이터 폴더에 다시 쓴다(write_course_kernel —
  0600·원자적 쓰기). python 은 준비된 과정 venv(아니면 client 의 Python), `env` 에 과정 환경 변수 — 떠 있는 Jupyter 도 새로 띄우거나
  다시 시작한 커널부터 지금 값을 받는다(IDE 를 다시 띄우지 않는다). 시작할 때 그 커널이 있으면 기본 커널로 정한다.
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

from .course_apply import _atomic_write
from .ide_base import ProcessIde, free_port, new_token, write_secret
from .localproxy import LOOPBACK, IdeTarget

_CONFIG = """\
# axlab client 가 만든 설정(이 IDE 가 끝나면 지워진다)
def _hide_token(handler, page_config):
    page_config = dict(page_config)
    page_config["token"] = ""
    return page_config

c.IdentityProvider.token = {token!r}
c.ServerApp.tornado_settings = {{"page_config_hook": _hide_token}}
c.KernelSpecManager.kernel_dirs = [{kernels!r}]
c.KernelSpecManager.ensure_native_kernel = True
"""
_DEFAULT_KERNEL = "c.MultiKernelManager.default_kernel_name = {name!r}\n"

COURSE_KERNEL = "axlab-course"


def person_jupyter_dir(workdir: Path) -> Path:
    """사람별 Jupyter 데이터 폴더(JUPYTER_DATA_DIR) — 커널 목록은 그 안 kernels 하나만 본다"""
    return workdir / ".axlab" / "jupyter"


def course_kernel_file(workdir: Path) -> Path:
    return person_jupyter_dir(workdir) / "kernels" / COURSE_KERNEL / "kernel.json"


def write_course_kernel(workdir: Path, python: Path, env: Mapping[str, str], display_name: str) -> Path:
    """과정 커널 spec 을 (다시) 쓴다. env 에 비밀값(학습자 키 등)이 있어 0600(POSIX), 같은 폴더 임시 파일 → 바꿔치기."""
    path = course_kernel_file(workdir)
    state = workdir / ".axlab"
    state.mkdir(mode=0o700, exist_ok=True)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    spec = {
        "argv": [str(python), "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        "display_name": display_name,
        "language": "python",
        "env": dict(env),
        "metadata": {"debugger": True},
    }
    _atomic_write(path, json.dumps(spec, ensure_ascii=False, indent=1) + "\n", private=True)
    return path


def jupyter_command(base_path: str, lab_origin: str, workdir: Path, *, sock: Path | None = None, port: int | None = None) -> list[str]:
    bind = [f"--ServerApp.sock={sock}", "--ServerApp.sock_mode=0600"] if sock else [f"--ServerApp.ip={LOOPBACK}", f"--ServerApp.port={port}", "--ServerApp.port_retries=0"]
    return [
        sys.executable,
        "-P",  # 작업 폴더(cwd)의 파일을 모듈로 먼저 읽지 않는다
        "-m",
        "jupyterlab",
        *bind,
        f"--ServerApp.base_url={base_path}",
        f"--ServerApp.allow_origin={lab_origin}",
        "--ServerApp.allow_remote_access=True",
        f"--ServerApp.root_dir={workdir}",
        "--ServerApp.open_browser=False",
        "--ServerApp.use_redirect_file=False",
        "--LabApp.news_url=",
        "--LabApp.check_for_updates_class=jupyterlab.NeverCheckForUpdate",
    ]


class JupyterIde(ProcessIde):
    name = "jupyter"

    def prepare(self, workdir: Path, base_path: str, lab_origin: str, secret_dir: Path) -> tuple[Sequence[str], IdeTarget, dict[str, str]]:
        token = new_token()
        config_dir = secret_dir / "config"
        config_dir.mkdir(mode=0o700)
        data_dir = person_jupyter_dir(workdir)
        config = _CONFIG.format(token=token, kernels=str(data_dir / "kernels"))
        if course_kernel_file(workdir).is_file():
            config += _DEFAULT_KERNEL.format(name=COURSE_KERNEL)
        write_secret(config_dir / "jupyter_server_config.py", config)
        lab_dir = workdir / ".axlab" / "lab"
        env = {
            "JUPYTER_DATA_DIR": str(data_dir),
            "JUPYTER_CONFIG_DIR": str(config_dir),
            "JUPYTER_RUNTIME_DIR": str(secret_dir / "runtime"),
            "JUPYTERLAB_SETTINGS_DIR": str(lab_dir / "user-settings"),
            "JUPYTERLAB_WORKSPACES_DIR": str(lab_dir / "workspaces"),
        }
        auth = {"Authorization": f"token {token}"}
        if os.name == "nt":
            port = free_port()
            return jupyter_command(base_path, lab_origin, workdir, port=port), IdeTarget(port, auth, secrets=(token,)), env
        sock = secret_dir / "ide.sock"
        return jupyter_command(base_path, lab_origin, workdir, sock=sock), IdeTarget(socket=str(sock), headers=auth, secrets=(token,)), env

    def ready_path(self, base_path: str) -> str:
        return base_path + "api/status"


def available() -> bool:
    try:
        import jupyterlab  # noqa: F401
    except ImportError:
        return False
    return True


UNAVAILABLE = "Jupyter 가 이 환경에 없어요. `uvx \"axlab[client]\" join <서버주소>` 로 다시 실행하세요."
