"""IDE 어댑터 공통 — 자식 프로세스 띄우기·끄기, 빈 포트, 비밀 폴더, 준비 확인.

- IDE 는 늘 경비(ide_guard) 밑에서 돈다: client 가 어떻게 죽든(SIGKILL 포함) 경비의 stdin 이 닫히고, 경비가 IDE 트리를 끈다.
- 끄기는 트리 단위(psutil): 끄기 직전에 자손(커널·터미널 포함)을 모두 모아 TERM → 기다림 → 남은 것 KILL.
  Jupyter 는 TERM 에 커널을 스스로 정리하므로 먼저 기회를 준다.
- 자식 환경 변수는 허용 목록만(PATH·HOME·로캘·임시 폴더 등) + `--pass-env` 로 교육생이 직접 고른 것 + 과정 .env 변수(course_env)
  + 어댑터가 정한 것 — client 의 다른 비밀이 IDE·커널로 가지 않게. 사내 인증서·프록시(SSL_CERT_FILE·HTTPS_PROXY 등)는 `--pass-env` 로만.
- 사람별 상태: IPYTHONDIR·HISTFILE 을 사람 폴더 안(.axlab)으로(macOS 의 /etc/zshrc 는 HISTFILE 을 다시 정할 수 있다).
- 준비 확인 뒤 IDE 트리의 수신 소켓을 본다: Unix 소켓 IDE 인데 TCP 로 듣고 있으면(사용자 설정이 덮음 등) 끄고 IdeUnavailable,
  TCP IDE(Windows)는 그 포트를 듣는 프로세스가 이 IDE 트리여야 한다(빈 포트를 남이 먼저 잡은 경우 거부).
- 비밀(토큰·설정 파일)은 시작마다 새로 만든 0700 폴더에 두고, 끄면 지운다(client 가 SIGKILL 로 죽어도 경비가 지운다).
  소켓 경로가 sun_path 한도(macOS 104·Linux 108 바이트)를 넘을 만큼 TMPDIR 이 길면 /tmp 아래 짧은 0700 폴더로.
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Optional, Protocol

import aiohttp
import psutil

from .ide_guard import STOP_GRACE, tree_kill
from .localproxy import LOOPBACK, IdeTarget

log = logging.getLogger("axlab.client")

_TOKEN_IN_LOG = re.compile(r"((?:token|tkn)=)[^&\s]+", re.IGNORECASE)
START_TIMEOUT = 90.0  # 첫 실행(빌드 캐시·서버 내려받기)은 오래 걸린다

# 자식에게 물려주는 환경 변수(허용 목록, 대문자 비교). Windows 는 프로그램이 돌기 위한 시스템 변수를 더한다.
_ENV_ALLOW = frozenset({"PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TMPDIR", "TEMP", "TMP", "TZ"})
_ENV_ALLOW_NT = frozenset(
    {
        "SYSTEMROOT", "COMSPEC", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMDRIVE", "WINDIR",
        "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "PROGRAMDATA", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432",
        "ALLUSERSPROFILE", "PUBLIC", "USERNAME", "HOMEDRIVE", "HOMEPATH", "COMPUTERNAME", "OS",
        "PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "NUMBER_OF_PROCESSORS",
    }
)  # fmt: skip
ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# 소켓 경로 상한(sun_path: macOS 104·Linux 108 바이트, 끝 NUL 포함) — 넉넉히 아래로
SOCKET_PATH_MAX = 100
SOCKET_NAME = "ide.sock"


class IdeUnavailable(Exception):
    """이 PC 에서 그 IDE 를 쓸 수 없다(설치 안 됨·지원 안 함) — 메시지는 교육생에게 그대로 보여 준다"""


class IdeStartError(Exception):
    """IDE 가 뜨지 않았다(곧 끝남·시간 초과)"""


class IdeAdapter(Protocol):
    name: str
    course_env: dict[str, str]  # 과정 .env 변수 — SeatIde 가 start 직전에 그 사람 것으로 정한다

    async def start(self, workdir: Path, base_path: str, lab_origin: str) -> IdeTarget:
        """workdir 에서 IDE 를 띄우고, 준비되면 중계할 곳(127.0.0.1 포트 또는 소켓 + 인증)을 돌려준다. 실패하면 이미 띄운 것은 끄고 예외."""

    async def stop(self) -> None:
        """IDE 트리를 끈다(여러 번 불러도 된다)"""

    def healthy(self) -> bool:
        """IDE 프로세스가 살아 있다"""


def child_env(
    extra: Optional[Mapping[str, str]] = None,
    *,
    pass_env: Sequence[str] = (),
    course_env: Optional[Mapping[str, str]] = None,
    windows: Optional[bool] = None,
) -> dict[str, str]:
    """허용 목록 + pass_env(교육생이 `--pass-env` 로 고른 이름, 있을 때만) + course_env(과정 .env 의 이름·값 — course 프레임,
    이름은 course_apply.usable_env 가 이미 거른 것) + extra(어댑터 — 가장 우선: 과정 변수가 IDE 설정 폴더 등을 덮지 못한다)"""
    windows = os.name == "nt" if windows is None else windows
    allow = _ENV_ALLOW | (_ENV_ALLOW_NT if windows else frozenset())
    env = {k: v for k, v in os.environ.items() if k.upper() in allow or k.upper().startswith("LC_")}
    env.update({k: os.environ[k] for k in pass_env if k in os.environ})
    env.update(course_env or {})
    env.update(extra or {})
    return env


def person_env(workdir: Path) -> dict[str, str]:
    """사람 폴더 안에 두는 IDE·셸 상태(커널·터미널이 물려받는다) — 다음 사람에게 앞사람 기록이 보이지 않게"""
    state = workdir / ".axlab"
    state.mkdir(mode=0o700, exist_ok=True)
    return {"IPYTHONDIR": str(state / "ipython"), "HISTFILE": str(state / "shell_history")}


ACCESS_RETRIES = 5


def tree_listeners(pid: int) -> list[tuple[int, str, int]]:
    """pid 와 그 자손이 듣고 있는 TCP 소켓 (pid, 주소, 포트). 볼 수 없는 프로세스가 있으면 PermissionError(못 믿음)."""
    try:
        root = psutil.Process(pid)
        procs = [root, *root.children(recursive=True)]
    except psutil.NoSuchProcess:
        return []
    out = []
    for p in procs:
        # 막 exec 중인 자식(커널·터미널 셸이 뜨는 순간)은 Linux 에서 잠깐 /proc/<pid>/fd 를 못 읽는다(AccessDenied) —
        # 짧게 몇 번 다시 보고, 그래도 안 되면 못 믿음(실측: Linux arm64 CI 에서 가끔)
        for attempt in range(ACCESS_RETRIES):
            try:
                conns = p.net_connections(kind="inet")
                break
            except psutil.NoSuchProcess:
                conns = []
                break
            except psutil.AccessDenied as e:
                if attempt == ACCESS_RETRIES - 1:
                    raise PermissionError(f"IDE 프로세스 {p.pid} 의 소켓을 볼 수 없어요") from e
                time.sleep(0.1)
        out += [(p.pid, c.laddr.ip, c.laddr.port) for c in conns if c.status == psutil.CONN_LISTEN]
    return out


def free_port() -> int:
    """127.0.0.1 의 빈 포트 하나(닫은 뒤 IDE 가 잡는다 — 사이에 뺏기면 IDE 가 곧 끝나고 다시 시도한다)"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((LOOPBACK, 0))
        return s.getsockname()[1]


def new_token() -> str:
    return secrets.token_urlsafe(32)


def private_dir(prefix: str) -> Path:
    """0700 임시 폴더(토큰·설정·소켓). mkdtemp 가 이미 0700 으로 만든다.
    POSIX 에서 그 안의 소켓 경로(`ide.sock`)가 SOCKET_PATH_MAX 를 넘으면(긴 TMPDIR) /tmp 아래에 다시 만든다."""
    d = Path(tempfile.mkdtemp(prefix=prefix))
    if os.name == "posix" and len(str(d / SOCKET_NAME).encode()) > SOCKET_PATH_MAX and os.path.isdir("/tmp"):
        d.rmdir()
        d = Path(tempfile.mkdtemp(prefix=prefix, dir="/tmp"))
    return d


def write_secret(path: Path, text: str) -> Path:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    return path


class ProcessIde:
    """명령 하나를 경비 밑에서 띄우는 어댑터의 공통 부분. 하위 클래스가 command·target·ready_path 를 정한다."""

    name = "ide"
    ready_status = (200,)

    def __init__(self, *, pass_env: Sequence[str] = ()) -> None:
        self.proc: Optional[subprocess.Popen] = None
        self.secret_dir: Optional[Path] = None
        self.start_timeout = START_TIMEOUT
        self.pass_env = tuple(pass_env)
        # 과정 .env 변수(착석마다 SeatIde 가 start 직전에 정한다 — 그 사람 것만, 다음 사람의 새 어댑터는 빈 값에서 시작)
        self.course_env: dict[str, str] = {}

    # ── 하위 클래스가 채운다 ──

    def prepare(self, workdir: Path, base_path: str, lab_origin: str, secret_dir: Path) -> tuple[Sequence[str], IdeTarget, dict[str, str]]:
        """(명령, 중계 대상, 추가 환경 변수)"""
        raise NotImplementedError

    def ready_path(self, base_path: str) -> str:
        return base_path

    # ── 공통 ──

    def healthy(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    async def start(self, workdir: Path, base_path: str, lab_origin: str) -> IdeTarget:
        await self.stop()
        self.secret_dir = private_dir(f"axlab-{self.name}-")
        try:
            cmd, target, env = self.prepare(workdir, base_path, lab_origin, self.secret_dir)
            target = dataclasses.replace(target, origin=lab_origin)
            self.proc = spawn_guarded(
                cmd,
                cwd=workdir,
                env=child_env({**person_env(workdir), **env}, pass_env=self.pass_env, course_env=self.course_env),
                log_path=self.secret_dir / "ide.log",
                cleanup_dir=self.secret_dir,
            )
            await self._wait_ready(target, self.ready_path(base_path))
            self._verify_listeners(target)
            return target
        except BaseException:
            await self.stop()
            raise

    async def stop(self) -> None:
        proc, self.proc = self.proc, None
        try:
            if proc is not None:
                kill = asyncio.ensure_future(asyncio.to_thread(stop_guarded, proc))
                try:
                    await asyncio.shield(kill)
                except asyncio.CancelledError:
                    await kill  # 끄기는 끝까지 — 다음 IDE 가 뜨기 전에 앞 IDE 가 확실히 꺼지게. 취소는 그다음에
                    raise
        finally:
            d, self.secret_dir = self.secret_dir, None
            if d is not None:
                shutil.rmtree(d, ignore_errors=True)

    def _verify_listeners(self, target: IdeTarget) -> None:
        assert self.proc is not None
        try:
            listening = tree_listeners(self.proc.pid)
        except PermissionError as e:
            raise IdeUnavailable(f"{self.name} 의 수신 소켓을 확인하지 못해 멈췄어요: {e}") from e
        if target.socket:
            if listening:
                raise IdeUnavailable(
                    f"{self.name} 가 TCP 포트를 열었어요({', '.join(f'{ip}:{port}' for _p, ip, port in listening)}) — 이 PC 의 다른 웹 페이지가 닿을 수 있어 끄고 멈췄어요. "
                    "사용자 설정(예: ~/.config/code-server/config.yaml)을 확인하세요."
                )
            return
        if any(ip not in (LOOPBACK, "::1") for _p, ip, _port in listening):
            raise IdeUnavailable(f"{self.name} 가 127.0.0.1 밖의 주소로 듣고 있어 끄고 멈췄어요")
        if not any(port == target.port for _p, _ip, port in listening):
            raise IdeStartError(f"{self.name} 포트 {target.port} 를 이 IDE 가 아닌 다른 프로그램이 잡고 있어요 — 다시 시도해요")

    def log_tail(self, n: int = 20) -> str:
        try:
            assert self.secret_dir is not None
            lines = (self.secret_dir / "ide.log").read_text(encoding="utf-8", errors="replace").splitlines()
            return _TOKEN_IN_LOG.sub(r"\1***", "\n".join(lines[-n:]))  # Jupyter 가 찍는 `?token=…` 주소
        except Exception:
            return ""

    async def _wait_ready(self, target: IdeTarget, path: str) -> None:
        connector = aiohttp.UnixConnector(path=target.socket) if target.socket else aiohttp.TCPConnector()
        url = f"http://{LOOPBACK}:{target.port or 80}{path}"
        headers = dict(target.headers)
        if target.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in target.cookies.items())
        deadline = time.monotonic() + self.start_timeout
        async with aiohttp.ClientSession(connector=connector, cookie_jar=aiohttp.DummyCookieJar()) as http:
            while True:
                if not self.healthy():
                    raise IdeStartError(f"{self.name} 가 시작 중에 끝났어요\n{self.log_tail()}")
                try:
                    async with http.get(url, headers=headers, allow_redirects=False, timeout=aiohttp.ClientTimeout(total=5)) as r:
                        if r.status in self.ready_status:
                            return
                except (aiohttp.ClientError, asyncio.TimeoutError, OSError):
                    pass
                if time.monotonic() > deadline:
                    raise IdeStartError(f"{self.name} 가 {self.start_timeout:.0f}초 안에 준비되지 않았어요\n{self.log_tail()}")
                await asyncio.sleep(0.2)


def spawn_guarded(cmd: Sequence[str], *, cwd: Path, env: Mapping[str, str], log_path: Path, cleanup_dir: Optional[Path] = None) -> subprocess.Popen:
    """경비(ide_guard)를 통해 cmd 를 띄운다. 경비의 stdin 파이프는 client 가 쥔다 — client 가 죽으면 닫혀 경비가 IDE 를 끈다.
    새 프로세스 그룹(POSIX 새 세션 · Windows CREATE_NEW_PROCESS_GROUP): 터미널 Ctrl+C 가 IDE 를 직접 죽이지 않고 client 가 정리한다.
    cleanup_dir: 경비가 IDE 트리를 끈 뒤 지울 비밀 폴더(client 가 SIGKILL 로 죽어 스스로 못 지울 때)."""
    guard = [sys.executable, "-I", "-m", "axlab.client.ide_guard", *(["--cleanup", str(cleanup_dir)] if cleanup_dir else []), "--", *cmd]
    kw: dict = {}
    if os.name == "nt":
        kw["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        kw["start_new_session"] = True
    # -I: 경비는 작업 폴더(cwd)에 놓인 파일을 모듈로 읽지 않는다(axlab 는 같은 인터프리터의 site-packages 에서)
    logf = open(log_path, "ab")
    try:
        return subprocess.Popen(guard, cwd=str(cwd), env=dict(env), stdin=subprocess.PIPE, stdout=logf, stderr=subprocess.STDOUT, close_fds=True, **kw)
    finally:
        logf.close()


def stop_guarded(proc: subprocess.Popen, grace: float = STOP_GRACE) -> None:
    """경비와 IDE 트리 전체를 끈다(직접 — 경비가 멈춰 있어도)"""
    try:
        if proc.stdin:
            proc.stdin.close()
    except OSError:
        pass
    tree_kill(proc.pid, grace)
    try:
        proc.wait(timeout=grace)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def which(name: str) -> Optional[str]:
    return shutil.which(name)
