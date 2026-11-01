"""IDE 경비 — `python -I -m axlab.client.ide_guard [--cleanup <비밀 폴더>] -- <명령…>`.

명령을 자식으로 띄우고, 다음 중 하나가 일어나면 자식 트리 전체를 끄고 끝난다:
- stdin 이 닫힘(client 가 끝남 — 정상 종료든 SIGKILL·창 닫기든 OS 가 파이프를 닫는다)
- TERM·INT(·Windows CTRL_BREAK) 신호
- 자식이 스스로 끝남(갑자기 죽어도 — 자손을 SNAPSHOT_SECS 마다 적어 두고, 자식이 끝나면 남은 자손을 끈다.
  Linux 는 PR_SET_CHILD_SUBREAPER 로 고아가 경비 밑으로 온다)
그래서 client 나 IDE 가 어떻게 죽어도 IDE·커널이 고아로 남지 않는다.
끈 뒤 `--cleanup` 비밀 폴더(토큰·설정)를 지운다 — client 가 SIGKILL 로 죽어 스스로 못 지울 때도.
Linux subreaper 로 온 고아가 끝나면 좀비가 되므로, 자손을 적을 때마다 IDE 자식이 아닌 좀비를 거둔다.
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import sys
import threading
from collections.abc import Iterable

import psutil

STOP_GRACE = 5.0
SNAPSHOT_SECS = 1.0


def kill_procs(procs: Iterable[psutil.Process], grace: float = STOP_GRACE) -> None:
    """TERM → grace 초 기다림 → 남은 것(그사이 생긴 자손 포함) KILL. 이미 없는 것은 조용히.
    psutil.Process 는 만든 시각으로 PID 재사용을 가린다(그새 같은 PID 를 받은 남의 프로세스는 건드리지 않음)."""
    procs = [p for p in dict.fromkeys(procs) if p.is_running()]
    for p in procs:
        try:
            p.terminate()
        except psutil.NoSuchProcess:
            pass
    _gone, alive = psutil.wait_procs(procs, timeout=grace)
    for p in list(alive):
        try:
            alive += [c for c in p.children(recursive=True) if c not in alive]
        except psutil.NoSuchProcess:
            pass
    for p in alive:
        try:
            p.kill()
        except psutil.NoSuchProcess:
            pass
    psutil.wait_procs(alive, timeout=grace)


def descendants(pid: int) -> list[psutil.Process]:
    """pid 와 그 자손(새 세션으로 떨어져 나간 커널도 부모-자식 관계로 잡힌다). 없으면 []."""
    try:
        root = psutil.Process(pid)
        return [root, *root.children(recursive=True)]
    except psutil.NoSuchProcess:
        return []


def tree_kill(pid: int, grace: float = STOP_GRACE) -> None:
    """pid 와 그 자손 전부를 끈다(끄기 직전에 모은다)."""
    kill_procs(descendants(pid), grace)


def _become_subreaper() -> bool:
    """Linux: 고아가 된 손자(커널)가 init 이 아니라 경비 밑으로 오게(최선 시도). 됐으면 True(그러면 좀비를 거둬야 한다)"""
    if not sys.platform.startswith("linux"):
        return False
    try:
        import ctypes

        return ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0  # PR_SET_CHILD_SUBREAPER
    except Exception:
        return False


def remove_secret_dir(path: str | None) -> None:
    """IDE 비밀 폴더를 지운다 — 이름이 axlab- 로 시작하는 폴더만(잘못 넘긴 경로로 남의 폴더를 지우지 않게). 최선 시도."""
    if not path or not os.path.basename(os.path.normpath(path)).startswith("axlab-") or not os.path.isdir(path) or os.path.islink(path):
        return
    shutil.rmtree(path, ignore_errors=True)  # Windows: 경비 자신이 쥔 로그 파일은 남을 수 있다


def reap_zombies(me: psutil.Process, exclude: set[int]) -> None:
    """me 의 자식 중 끝난(좀비) 것을 거둔다. exclude(IDE 자식 — Popen.wait 가 거둔다)는 건드리지 않는다."""
    if os.name != "posix":
        return
    try:
        kids = me.children()
    except psutil.NoSuchProcess:
        return
    for p in kids:
        if p.pid in exclude:
            continue
        try:
            if p.status() == psutil.STATUS_ZOMBIE:
                os.waitpid(p.pid, os.WNOHANG)
        except (psutil.NoSuchProcess, ChildProcessError, OSError):
            pass


def main(argv: list[str]) -> int:
    if "--" not in argv or argv.index("--") == len(argv) - 1:
        print("usage: python -m axlab.client.ide_guard [--cleanup <dir>] -- <command...>", file=sys.stderr)
        return 2
    opts, cmd = argv[: argv.index("--")], argv[argv.index("--") + 1 :]
    cleanup = opts[opts.index("--cleanup") + 1] if "--cleanup" in opts and opts.index("--cleanup") + 1 < len(opts) else None
    subreaper = _become_subreaper()
    # IDE 를 띄우기 전에 끄기 신호를 받아 둔다: 띄운 직후·아래 처리기를 걸기 전에 TERM 이 오면 기본 동작으로 경비만 죽고
    # 막 뜬 IDE 는 고아로 남는다(client 가 착석이 빠르게 바뀌어 막 띄운 경비를 곧바로 끌 때 — 느린 PC 에서 IDE 가 둘 겹침)
    stop_signals = [s for s in (signal.SIGTERM, signal.SIGINT, getattr(signal, "SIGBREAK", None), getattr(signal, "SIGHUP", None)) if s is not None]
    stop_early = threading.Event()
    for sig in stop_signals:
        signal.signal(sig, lambda *_a: stop_early.set())
    try:
        child = subprocess.Popen(cmd, stdin=subprocess.DEVNULL)
    except OSError as e:
        print(f"IDE 를 실행하지 못했어요: {e}", file=sys.stderr)
        return 127
    done = threading.Event()
    finished = threading.Event()
    lock = threading.Lock()
    seen: dict[int, psutil.Process] = {}  # 지금까지 본 자손(자식이 갑자기 죽어도 끌 수 있게)
    me = psutil.Process()

    def snapshot() -> None:
        if subreaper:
            reap_zombies(me, {child.pid})
        found = descendants(child.pid)
        try:
            found += me.children(recursive=True)  # subreaper 로 온 고아
        except psutil.NoSuchProcess:
            pass
        with lock:
            for p in found:
                seen.setdefault(p.pid, p)
            for pid in [pid for pid, p in seen.items() if not p.is_running()]:
                del seen[pid]

    def watch_tree() -> None:
        while not done.wait(SNAPSHOT_SECS):
            snapshot()

    def shutdown(*_a: object, remove: bool = True) -> None:
        """remove: 비밀 폴더도 지운다 — client 가 끝났거나(stdin 닫힘) 끄라고 했을 때(신호).
        IDE 가 스스로 끝난 때는 남긴다(살아 있는 client 가 로그 끝부분을 읽어 보여 준 뒤 지운다)."""
        if done.is_set():
            return
        done.set()
        try:
            snapshot()
            with lock:
                known = list(seen.values())
            kill_procs([*descendants(child.pid), *known])
            if remove:
                remove_secret_dir(cleanup)
        finally:
            finished.set()

    def watch_stdin() -> None:
        try:
            while sys.stdin.buffer.read(4096):
                pass
        except (OSError, ValueError):
            pass
        shutdown()

    for sig in stop_signals:
        signal.signal(sig, shutdown)
    if stop_early.is_set():
        shutdown()
    threading.Thread(target=watch_stdin, daemon=True).start()
    threading.Thread(target=watch_tree, daemon=True).start()
    code = child.wait()
    shutdown(remove=False)
    finished.wait(STOP_GRACE * 3)  # 다른 스레드(stdin 닫힘)가 끄는 중이면 끝까지 — 남은 자손·비밀 폴더를 두고 나가지 않게
    return code if code >= 0 else 128 - code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
