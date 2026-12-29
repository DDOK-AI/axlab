"""과정 가상 환경 — `~/axlab/<과정>/.venv` 에 uv 로 실습 패키지를 설치한다(spec F5).

- 과정마다 하나(같은 PC·같은 과정의 사람들이 함께 쓴다). 사람 폴더와 별개. preset 'none'(패키지 목록이 빔)이면 만들지 않는다 —
  커널은 client 의 Python 그대로.
- Python 은 client 와 같은 판(major.minor): `uv venv --python <sys.executable>`(uvx 의 임시 환경이어도 uv 가 그 바탕 인터프리터로 만든다).
- 요구사항 해시(Python 판 + 패키지 목록)를 `.venv/.axlab-req` 에 적어 같으면 건너뛴다. 설치를 시작할 때 먼저 지운다 — 도중에 끊기면
  다음에 다시 설치한다. 목록이 바뀌면 같은 venv 에 다시 설치(Python 판이 다르면 venv 를 지우고 새로).
- 설치는 백그라운드 스레드(IDE 시작을 붙들지 않는다). 로그는 `~/axlab/<과정>/.venv-install.log`(설치마다 새로).
  설치 중에 다른 목록이 오면 지금 것을 끝낸 뒤 새 목록으로 한 번 더. 끝나면 on_change 로 알린다(부른 스레드가 아니라 설치 스레드에서).
- uv 의 환경 변수는 허용 목록만(PATH·HOME·로캘·프록시·UV_CACHE_DIR, Windows 시스템 변수) — 과정 env(학습자 키 등)는 넣지 않는다.
- 상태: installing | ready | failed | none + 실패 한 줄(인터넷 문제면 OFFLINE_ERROR). 자리 대시보드에 그대로 보인다 — 알려 둔 비밀값·
  주소 속 계정 정보는 가린다. 인터넷·시간 초과 실패만 transient(부르는 쪽 SeatIde 가 잠시 뒤 다시).
- 다른 client 프로세스와 같은 venv 를 동시에 고치지 않게 `<과정>/.venv.lock`(O_EXCL, 30분 넘은 잠금은 치움)을 쥐고 설치한다.
  기다린 뒤 이미 같은 목록이 설치돼 있으면 건너뛴다.
- Windows 의 uv 는 .exe 만(.cmd·.bat 은 cmd.exe 가 `>`·`<` 를 다시 읽는다), PATH 에서 지금 폴더는 보지 않는다.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Optional

from .log import redact

log = logging.getLogger("axlab.client")

VENV_DIR = ".venv"
REQ_FILE = ".axlab-req"
INSTALL_LOG = ".venv-install.log"
INSTALL_TIMEOUT = 30 * 60.0  # 큰 묶음(ml)도 이 안에 — 넘으면 멈추고 실패
ERROR_MAX = 200
LOCK_FILE = ".venv.lock"  # 다른 client 프로세스와 같은 venv 를 동시에 고치지 않게(O_EXCL)
LOCK_STALE = 30 * 60.0  # 이보다 오래된 잠금은 죽은 프로세스의 것으로 보고 치운다
LOCK_POLL = 1.0

OFFLINE_ERROR = "패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요"
INSTALL_ERROR = "패키지를 설치하지 못했어요"
NO_UV_ERROR = "패키지를 설치하지 못했어요 — uv 를 찾지 못했어요(axlab 을 /join 한 줄로 다시 실행해 주세요)"
TIMEOUT_ERROR = "패키지를 설치하지 못했어요 — 시간이 너무 오래 걸려 멈췄어요"
STOPPED_ERROR = "패키지 설치를 멈췄어요"

# uv 의 연결 실패 문구(실측 uv 0.11: "error sending request …", "tcp connect error", "dns error", "failed to lookup address information")
_OFFLINE_RE = re.compile(
    r"error sending request|tcp connect error|dns error|failed to lookup address|connection refused|network is unreachable|"
    r"no route to host|timed out|temporary failure in name resolution|name or service not known|no such host is known|client error \(connect\)",
    re.IGNORECASE,
)
_URL_CRED_RE = re.compile(r"(://)[^/\s:@]+:[^/\s@]+@")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_BOX_RE = re.compile(r"^[\s×╰─▶│├└┬┴┼|>]+")
_BAD_REQ_RE = re.compile(r"[\x00-\x1f\x7f]")
# 서버(src/lib/course/practice.ts validateRequirement)와 같은 문법: PEP 508 의 이름·extras·버전 지정자만.
# URL(`pkg @ https://…`, `git+…`)·로컬 경로·옵션 줄·환경 표식(`; …`)·압축/휠 파일 이름은 받지 않는다.
# 서버를 믿지 않는다 — 평문 LAN 에서 터널 프레임을 바꿔치기하는 쪽이 주소 형태 사양(`https://…/x.whl`)을 끼워 넣어도 설치하지 않게 client 가 한 번 더 막는다.
_REQ_NAME = r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?"
_REQ_EXTRAS = rf"\[\s*{_REQ_NAME}(?:\s*,\s*{_REQ_NAME})*\s*\]"
_REQ_SPEC = r"(?:~=|===|==|!=|<=|>=|<|>)\s*[A-Za-z0-9][A-Za-z0-9.*+!_-]*"
_REQ_RE = re.compile(rf"({_REQ_NAME})\s*({_REQ_EXTRAS})?\s*({_REQ_SPEC}(?:\s*,\s*{_REQ_SPEC})*)?")
_REQ_ARCHIVE_RE = re.compile(r"\.(whl|zip|tar|tgz|tbz2?|txz|tar\.(gz|bz2|xz))$", re.IGNORECASE)

# uv 에 물려주는 환경 변수(대문자 비교) — 과정 env 는 절대 넣지 않는다
_UV_ENV_ALLOW = frozenset({"PATH", "HOME", "LANG", "UV_CACHE_DIR", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"})
_UV_ENV_ALLOW_NT = frozenset({"USERPROFILE", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"})


@dataclasses.dataclass(frozen=True)
class PracticeState:
    state: str  # installing | ready | failed | none
    error: Optional[str] = None
    python: Optional[Path] = None  # ready 일 때 venv 의 python
    transient: bool = False  # 다시 해 보면 될 수 있는 실패(인터넷·시간 초과) — 부르는 쪽이 잠시 뒤 다시

    def report(self) -> dict[str, Any]:
        """stats 프레임의 practice 값"""
        out = {"state": self.state}
        if self.error:
            out["error"] = self.error
        return out


NONE = PracticeState("none")


# ── 찾기·경로 ──────────────────────────────────────────────────────────────


def venv_python(venv: Path, *, windows: Optional[bool] = None) -> Path:
    windows = os.name == "nt" if windows is None else windows
    return venv / "Scripts" / "python.exe" if windows else venv / "bin" / "python"


def _uv_ok(p: Path, windows: bool) -> bool:
    """쓸 수 있는 uv 실행 파일인가. Windows 는 .exe 만 — .cmd·.bat 은 cmd.exe 가 인자(`pandas>=2` 의 `>`)를 다시 읽는다."""
    if windows:
        return p.suffix.lower() == ".exe" and p.is_file()
    return p.is_file() and os.access(p, os.X_OK)


def _is_cwd(d: str) -> bool:
    if d in ("", "."):
        return True
    try:
        return os.path.samefile(d, os.getcwd())
    except OSError:
        return False


def find_uv(environ: Optional[Mapping[str, str]] = None, *, home: Optional[Path] = None, windows: Optional[bool] = None) -> Optional[Path]:
    """AXLAB_UV → PATH → /join 이 설치하는 곳(UV_INSTALL_DIR · XDG_BIN_HOME · ~/.local/bin).
    PATH 는 직접 훑는다 — 지금 폴더(빈 항목·`.`·cwd)는 보지 않는다(Windows shutil.which 는 cwd 를 먼저 본다). Windows 는 uv.exe 만."""
    env = os.environ if environ is None else environ
    windows = os.name == "nt" if windows is None else windows
    name = "uv.exe" if windows else "uv"
    forced = env.get("AXLAB_UV")
    if forced:
        p = Path(forced).expanduser()
        return p if _uv_ok(p, windows) else None
    for d in (env.get("PATH") or "").split(";" if windows else os.pathsep):
        d = d.strip().strip('"') if windows else d
        if _is_cwd(d):
            continue
        p = Path(d) / name
        if _uv_ok(p, windows):
            return p
    home = home or Path.home()
    for d in (env.get("UV_INSTALL_DIR"), env.get("XDG_BIN_HOME"), str(home / ".local" / "bin")):
        if not d:
            continue
        p = Path(d) / name
        if _uv_ok(p, windows):
            return p
    return None


def uv_env(environ: Optional[Mapping[str, str]] = None, *, windows: Optional[bool] = None) -> dict[str, str]:
    """uv 자식 환경: 허용 목록만(LC_* 포함, 프록시는 소문자 이름도)"""
    env = os.environ if environ is None else environ
    windows = os.name == "nt" if windows is None else windows
    allow = _UV_ENV_ALLOW | (_UV_ENV_ALLOW_NT if windows else frozenset())
    return {k: v for k, v in env.items() if k.upper() in allow or k.upper().startswith("LC_")}


def requirement_hash(packages: Sequence[str]) -> str:
    key = {"python": f"{sys.version_info[0]}.{sys.version_info[1]}", "packages": list(packages)}
    return hashlib.sha256(json.dumps(key, separators=(",", ":")).encode()).hexdigest()


def _venv_version(venv: Path) -> Optional[tuple[int, int]]:
    try:
        text = (venv / "pyvenv.cfg").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    m = re.search(r"^\s*version(?:_info)?\s*=\s*(\d+)\.(\d+)", text, re.MULTILINE)
    return (int(m.group(1)), int(m.group(2))) if m else None


def _venv_usable(venv: Path) -> bool:
    """이 client 와 같은 Python 판이고 ipykernel 이 들어 있는 venv — 다시 설치 중·실패 뒤에도 커널로 쓸 수 있다"""
    if not venv_python(venv).is_file() or _venv_version(venv) != tuple(sys.version_info[:2]):
        return False
    if os.name == "nt":
        site = venv / "Lib" / "site-packages"
    else:
        site = venv / "lib" / f"python{sys.version_info[0]}.{sys.version_info[1]}" / "site-packages"
    return (site / "ipykernel").is_dir()


def _ready(course_dir: Path, req: str) -> bool:
    venv = course_dir / VENV_DIR
    try:
        return (venv / REQ_FILE).read_text(encoding="utf-8").strip() == req and venv_python(venv).is_file()
    except OSError:
        return False


def summarize_failure(output: str) -> str:
    """uv 출력 → 대시보드 한 줄. 연결 문제면 OFFLINE_ERROR, 아니면 첫 오류 줄(+이어지는 설명) 200자까지, 비밀값 가림."""
    if _OFFLINE_RE.search(output):
        return OFFLINE_ERROR
    lines = [ln.rstrip() for ln in output.splitlines()]
    start = next((i for i, ln in enumerate(lines) if re.match(r"^\s*(error:|×)", ln)), None)
    if start is None:
        detail = next((ln for ln in reversed(lines) if ln.strip()), "")
    else:
        parts = []
        for ln in lines[start : start + 4]:
            s = _BOX_RE.sub("", re.sub(r"^\s*error:\s*", "", ln)).strip()
            if not s:
                break
            parts.append(s)
        detail = " ".join(parts)
    detail = _CONTROL_RE.sub(" ", redact(_URL_CRED_RE.sub(r"\1[가림]@", detail))).strip()
    msg = f"{INSTALL_ERROR} — {detail}" if detail else INSTALL_ERROR
    return msg if len(msg) <= ERROR_MAX else msg[: ERROR_MAX - 1] + "…"


# ── 설치(백그라운드) ───────────────────────────────────────────────────────


class _Failed(Exception):
    def __init__(self, msg: str, *, transient: bool = False):
        super().__init__(msg)
        self.transient = transient


@dataclasses.dataclass(eq=False)
class _Job:
    course_dir: Path
    packages: tuple[str, ...]
    req: str
    uv: Optional[Path]
    state: PracticeState
    pending: Optional[tuple[tuple[str, ...], str]] = None
    thread: Optional[threading.Thread] = None
    proc: Optional[subprocess.Popen] = None
    stopped: bool = False
    listeners: list[Callable[[PracticeState], None]] = dataclasses.field(default_factory=list)


_lock = threading.Lock()
_jobs: dict[str, _Job] = {}


def _key(course_dir: Path) -> str:
    return os.path.normcase(str(course_dir.absolute()))


def practice_state(course_dir: Path) -> Optional[PracticeState]:
    """이 과정 폴더의 마지막 상태(ensure_course_venv 를 부른 적이 없으면 None)"""
    with _lock:
        job = _jobs.get(_key(course_dir))
        return job.state if job else None


def _bad_requirement(packages: Sequence[str]) -> Optional[str]:
    """server 가 이미 거른다 — client 도 같은 문법으로 한 번 더(주소·경로·옵션·환경 표식·압축 파일 이름·제어 문자·너무 긴 줄). 걸리면 그 줄(앞 60자)"""
    for r in packages:
        if not isinstance(r, str) or not r.strip() or len(r) > 200 or _BAD_REQ_RE.search(r):
            return str(r)[:60]
        m = _REQ_RE.fullmatch(r.strip())
        if m is None or _REQ_ARCHIVE_RE.search(m.group(1)):
            return str(r)[:60]
    return None


def ensure_course_venv(
    course_dir: Path,
    packages: Sequence[str],
    uv: Optional[Path],
    *,
    on_change: Optional[Callable[[PracticeState], None]] = None,
) -> PracticeState:
    """과정 venv 를 이 목록에 맞춘다. 같은 목록으로 이미 설치돼 있으면 ready, 아니면 설치 스레드를 띄우고 installing.
    목록이 비면 none(venv 를 만들지 않는다). on_change: 설치가 끝나면(ready·failed·none) 설치 스레드에서 부른다."""
    pkgs = tuple(packages)
    req = requirement_hash(pkgs) if pkgs else ""
    key = _key(course_dir)
    with _lock:
        job = _jobs.get(key)
        if job is not None and on_change is not None and on_change not in job.listeners:
            job.listeners.append(on_change)
        if job is not None and job.thread is not None and job.thread.is_alive():
            # 설치 중 — 같은 목록이면 그대로, 다르면 끝난 뒤 새 목록으로(none 이면 끝난 뒤 멈춤)
            if req == job.req:
                job.pending = None  # 지금 설치하는 목록으로 돌아왔다 — 줄 세운 것을 버린다
            elif job.pending is None or job.pending[1] != req:
                job.pending = (pkgs, req)
                job.uv = uv or job.uv
            return job.state
        if job is None:
            job = _Job(course_dir, pkgs, req, uv, NONE, listeners=[on_change] if on_change else [])
            _jobs[key] = job
        job.packages, job.req, job.uv, job.pending, job.stopped = pkgs, req, uv, None, False
        if not pkgs:
            job.state = NONE
            return job.state
        if _ready(course_dir, req):
            job.state = PracticeState("ready", python=venv_python(course_dir / VENV_DIR))
            return job.state
        bad = _bad_requirement(pkgs)
        if bad is not None:
            job.state = PracticeState("failed", f"{INSTALL_ERROR} — 쓸 수 없는 요구사항: {bad}")
            return job.state
        if uv is None:
            job.state = PracticeState("failed", NO_UV_ERROR)
            return job.state
        job.state = PracticeState("installing")
        job.thread = threading.Thread(target=_run_job, args=(job,), name="axlab-venv", daemon=True)
        job.thread.start()
        return job.state


def _run_job(job: _Job) -> None:
    pkgs, req = job.packages, job.req
    while True:
        st = _install(job, pkgs, req)
        with _lock:
            if job.stopped:
                job.state = PracticeState("failed", STOPPED_ERROR)
                break
            if job.pending is not None:
                (pkgs, req), job.pending = job.pending, None
                job.packages, job.req = pkgs, req
                if not pkgs:
                    job.state = NONE
                    break
                continue
            job.state = st
            break
    with _lock:
        state, listeners = job.state, list(job.listeners)
    for cb in listeners:
        try:
            cb(state)
        except Exception:
            log.debug("practice listener failed", exc_info=True)


def _install(job: _Job, pkgs: tuple[str, ...], req: str) -> PracticeState:
    course_dir = job.course_dir
    venv = course_dir / VENV_DIR
    vpy = venv_python(venv)
    if job.uv is None:
        return PracticeState("failed", NO_UV_ERROR)
    uv = job.uv
    try:
        lock = _acquire_lock(job)
    except _Failed as e:
        return PracticeState("failed", str(e))
    except OSError as e:
        return PracticeState("failed", f"{INSTALL_ERROR} — 잠금 파일을 만들지 못했어요({type(e).__name__})")
    try:
        if _ready(course_dir, req):  # 잠금을 기다리는 동안 다른 client 프로세스가 같은 목록을 설치했다
            return PracticeState("ready", python=vpy)
        return _install_locked(job, pkgs, req, uv)
    finally:
        try:
            lock.unlink()
        except OSError:
            pass


def _acquire_lock(job: _Job) -> Path:
    """`<과정>/.venv.lock` 을 O_EXCL 로 만든다. 다른 프로세스가 쥐고 있으면 기다리고, LOCK_STALE 보다 오래된 잠금은 치운다."""
    lock = job.course_dir / LOCK_FILE
    while True:
        try:
            fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            try:
                age = time.time() - lock.stat().st_mtime
            except FileNotFoundError:
                continue
            if age > LOCK_STALE:
                log.warning("오래된 과정 venv 잠금을 치워요(%s)", lock)
                try:
                    lock.unlink()
                except FileNotFoundError:
                    pass
                continue
            if job.stopped:
                raise _Failed(STOPPED_ERROR)
            time.sleep(LOCK_POLL)
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(f"{os.getpid()}\n")
        return lock


def _install_locked(job: _Job, pkgs: tuple[str, ...], req: str, uv: Path) -> PracticeState:
    course_dir = job.course_dir
    venv = course_dir / VENV_DIR
    vpy = venv_python(venv)
    log.info("과정 실습 패키지를 설치해요(%d개) — 로그 %s", len(pkgs), course_dir / INSTALL_LOG)
    try:
        with open(course_dir / INSTALL_LOG, "w", encoding="utf-8", errors="replace") as lf:
            lf.write("# axlab 과정 가상 환경 설치 로그\n# 패키지: " + " ".join(pkgs) + "\n")
            lf.flush()
            try:
                (venv / REQ_FILE).unlink()
            except FileNotFoundError:
                pass
            if not vpy.is_file() or _venv_version(venv) != tuple(sys.version_info[:2]):
                if venv.exists() or venv.is_symlink():
                    if venv.is_symlink() or not venv.is_dir():
                        raise _Failed(f"{INSTALL_ERROR} — {VENV_DIR} 자리에 폴더가 아닌 것이 있어요")
                    shutil.rmtree(venv)
                _run(job, uv, ["venv", "--python", sys.executable, "--no-project", str(venv)], lf)
            _run(job, uv, ["pip", "install", "--python", str(vpy), "--", *pkgs], lf)
            tmp = venv / (REQ_FILE + ".tmp")
            tmp.write_text(req + "\n", encoding="utf-8")
            os.replace(tmp, venv / REQ_FILE)
            lf.write("# 완료\n")
    except _Failed as e:
        log.warning("%s", e)
        return PracticeState("failed", str(e), transient=e.transient)
    except OSError as e:
        msg = f"{INSTALL_ERROR} — {type(e).__name__}: {_CONTROL_RE.sub(' ', redact(str(e)))}"[:ERROR_MAX]
        log.warning("%s", msg)
        return PracticeState("failed", msg)
    log.info("과정 실습 패키지를 설치했어요")
    return PracticeState("ready", python=vpy)


def _run(job: _Job, uv: Path, args: list[str], lf) -> None:
    """uv 한 번. 출력은 로그 파일로, 마지막 몇십 줄은 실패 한 줄을 만들려고 들고 있는다."""
    cmd = [str(uv), "--color", "never", "--no-progress", *args]
    lf.write("$ uv " + " ".join(args) + "\n")
    lf.flush()
    kw: dict = {}
    if os.name == "nt":
        kw["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if job.stopped:
        raise _Failed(STOPPED_ERROR)
    # Popen 은 잠금 밖에서(느린 디스크·백신에서 다른 스레드를 붙들지 않게) — 그새 멈춤이 오면 바로 아래에서 끈다
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(job.course_dir),
            env=uv_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            **kw,
        )
    except OSError as e:
        raise _Failed(f"{NO_UV_ERROR if isinstance(e, FileNotFoundError) else INSTALL_ERROR + ' — uv 를 실행하지 못했어요'}") from e
    with _lock:
        job.proc = proc
        if job.stopped:
            _kill_tree(proc)
    timed_out = threading.Event()

    def _kill() -> None:
        timed_out.set()
        _kill_tree(proc)

    timer = threading.Timer(INSTALL_TIMEOUT, _kill)
    timer.daemon = True
    timer.start()
    tail: deque[str] = deque(maxlen=60)
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            lf.write(line)
            tail.append(line)
        rc = proc.wait()
    finally:
        timer.cancel()
        if proc.stdout is not None:
            proc.stdout.close()
        with _lock:
            job.proc = None
    lf.flush()
    if job.stopped:
        raise _Failed(STOPPED_ERROR)
    if timed_out.is_set():
        raise _Failed(TIMEOUT_ERROR, transient=True)
    if rc != 0:
        lf.write(f"# 종료 코드 {rc}\n")
        msg = summarize_failure("".join(tail))
        raise _Failed(msg, transient=msg == OFFLINE_ERROR)


def _kill_tree(proc: subprocess.Popen) -> None:
    """uv 와 그 자손을 모두 끈다. 자손(Windows 의 .cmd 래퍼 밑 실제 프로그램, uv 가 띄운 빌드 등)이 출력 파이프를 쥐고 있으면
    uv 만 꺼서는 읽기가 끝나지 않아 설치 스레드가 멈추지 않는다 — 자손을 먼저 모아 함께 KILL."""
    try:
        import psutil  # client extra 의존성(ide_base 와 같이)

        try:
            kids = psutil.Process(proc.pid).children(recursive=True)
        except psutil.Error:
            kids = []
        for p in kids:
            try:
                p.kill()
            except psutil.Error:
                pass
    except ImportError:
        pass
    try:
        proc.kill()
    except OSError:
        pass


def stop_installs(course_dirs: Optional[Sequence[Path]] = None, timeout: float = 10.0) -> None:
    """client 가 끝난다 — 돌고 있는 uv 를 끄고 설치 스레드를 잠시 기다린다(반쯤 된 venv 는 해시가 없어 다음에 다시 설치).
    course_dirs: 그 과정들만(없으면 전부)."""
    with _lock:
        keys = None if course_dirs is None else {_key(d) for d in course_dirs}
        jobs = [j for k, j in _jobs.items() if keys is None or k in keys]
        for job in jobs:
            job.stopped = True
            job.pending = None
            if job.proc is not None and job.proc.poll() is None:
                _kill_tree(job.proc)
    for job in jobs:
        t = job.thread
        if t is not None and t.is_alive():
            t.join(timeout)


def forget_all() -> None:
    """시험용: 기록을 비운다(돌고 있는 설치는 먼저 stop_installs)"""
    with _lock:
        _jobs.clear()


# ── IDE 연결에 쓰는 값 ─────────────────────────────────────────────────────

KERNEL_DISPLAY = "과정 환경"  # 늘 같은 이름 — 노트북 메타데이터에 상태가 남지 않게
VSCODE_SETTINGS_WARNING = "VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요"


def kernel_python(state: Optional[PracticeState], course_dir: Optional[Path]) -> Path:
    """과정 커널의 python. 준비됐거나, 다시 설치 중·실패여도 쓸 수 있는 venv(같은 Python 판 + ipykernel)가 있으면 그 venv —
    목록을 바꿔 다시 설치하는 동안 커널을 다시 시작해도 이미 있던 패키지를 잃지 않는다. 없으면 client 의 Python
    (ipykernel 이 함께 설치돼 있다 — 첫 설치 중·실패에도 커널은 뜬다). 상태는 커널 이름이 아니라 자리 대시보드로 보인다."""
    if state is not None and state.state == "ready" and state.python is not None:
        return state.python
    if state is not None and state.state in ("installing", "failed") and course_dir is not None and _venv_usable(course_dir / VENV_DIR):
        return venv_python(course_dir / VENV_DIR)
    return Path(sys.executable)
