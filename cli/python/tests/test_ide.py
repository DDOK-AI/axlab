"""IDE 어댑터·경비·사람별 작업 폴더·착석 전환 — 실제 자식 프로세스(가짜 IDE)로."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import signal
import stat
import subprocess
import sys
import uuid
from pathlib import Path

import aiohttp
import psutil
import pytest

from axlab.client import ide_base
from axlab.client.ide_base import IdeUnavailable, child_env
from axlab.client.ide_jupyter import JupyterIde, jupyter_command
from axlab.client.seat import SeatIde
from axlab.client.workspace import WorkspaceError, workspace_for

from .ide_helpers import FakeIde, alive, seat, tagged, until

posix_only = pytest.mark.skipif(os.name != "posix", reason="POSIX 프로세스·신호")
ORIGIN = "http://127.0.0.1:3001"


async def get_json(target, path: str, auth: bool = True):
    async with aiohttp.ClientSession() as s:
        async with s.get(f"http://127.0.0.1:{target.port}{path}", headers=dict(target.headers) if auth else {}) as r:
            return r.status, (await r.json() if r.status == 200 else None)


def make_seat_ide(tmp_path, tag, **kw):
    env = kw.pop("env", None)
    kw.setdefault("settle", 0.01)
    kw.setdefault("check_interval", 0.1)
    return SeatIde(lambda: FakeIde(tag, env), "lab1", root=tmp_path / "ws", **kw)


# ── 작업 폴더 ──────────────────────────────────────────────────────────────


def test_workspace_per_person_0700(tmp_path):
    a = workspace_for(seat("A"), tmp_path)
    b = workspace_for(seat("B"), tmp_path)
    assert a != b and a.parent == b.parent  # 같은 과정, 다른 사람
    assert a.relative_to(tmp_path.resolve()).parts == (seat("A")["courseSlug"], seat("A")["userSlug"])
    if os.name == "posix":
        assert stat.S_IMODE(a.stat().st_mode) == 0o700
    assert workspace_for(seat("A"), tmp_path) == a  # 다시 앉아도 같은 폴더


@pytest.mark.parametrize("bad", ["../x", "u-../../etc", "u-ABCDEF0123456789", "u-0123", "c-0123456789abcdef", "", "u-0123456789abcdef/.."])
def test_workspace_rejects_bad_slugs(tmp_path, bad):
    s = seat("A") | {"userSlug": bad}
    with pytest.raises(WorkspaceError):
        workspace_for(s, tmp_path)


@posix_only
def test_workspace_rejects_symlinked_person_or_course_dir(tmp_path):
    a = workspace_for(seat("A"), tmp_path)
    b_path = a.parent / seat("B")["userSlug"]
    b_path.symlink_to(a)  # B 의 폴더가 A 폴더로 이어지면 안 된다
    with pytest.raises(WorkspaceError):
        workspace_for(seat("B"), tmp_path)
    other = tmp_path / "elsewhere"
    other.mkdir()
    (tmp_path / seat("A", "course2")["courseSlug"]).symlink_to(other)
    with pytest.raises(WorkspaceError):
        workspace_for(seat("A", "course2"), tmp_path)


# ── 어댑터 공통 ─────────────────────────────────────────────────────────────


def test_child_env_is_an_allowlist(monkeypatch):
    for k in ("AXLAB_HOME", "JUPYTER_TOKEN", "VSCODE_CLI_TOKEN", "PASSWORD", "OPENAI_API_KEY", "AWS_SECRET_ACCESS_KEY", "MY_VAR"):
        monkeypatch.setenv(k, "secret")
    monkeypatch.setenv("LANG", "ko_KR.UTF-8")
    monkeypatch.setenv("LC_ALL", "ko_KR.UTF-8")
    env = child_env({"EXTRA": "1"})
    assert env["EXTRA"] == "1" and env["LANG"] == "ko_KR.UTF-8" and env["LC_ALL"] == "ko_KR.UTF-8"
    assert "PATH" in env and "HOME" in env
    assert not {"AXLAB_HOME", "JUPYTER_TOKEN", "VSCODE_CLI_TOKEN", "PASSWORD", "OPENAI_API_KEY", "AWS_SECRET_ACCESS_KEY", "MY_VAR"} & set(env)


async def test_secret_looking_env_does_not_reach_ide_and_state_is_per_person(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-leak")
    wd = tmp_path / "w"
    wd.mkdir()
    ide = FakeIde(uuid.uuid4().hex)
    try:
        t = await ide.start(wd, "/lab/x/", ORIGIN)
        _, env = await get_json(t, "/lab/x/env")
    finally:
        await ide.stop()
    assert "OPENAI_API_KEY" not in env["keys"]
    assert env["IPYTHONDIR"] == str(wd / ".axlab" / "ipython")  # 커널이 물려받는 IPython 기록·시작 스크립트는 사람 폴더 안
    assert env["HISTFILE"] == str(wd / ".axlab" / "shell_history")


async def test_process_ide_start_requires_token_and_stop_kills_tree(tmp_path):
    tag = uuid.uuid4().hex
    ide = FakeIde(tag, {"FAKE_IDE_KERNEL": "1"})
    wd = tmp_path / "w"
    wd.mkdir()
    t = await ide.start(wd, "/lab/x/", ORIGIN)
    assert (await get_json(t, "/lab/x/files", auth=False))[0] == 403
    status, info = await get_json(t, "/lab/x/pid")
    assert status == 200 and alive(info["kernel"])  # 새 세션으로 떨어진 '커널'
    secret_dir = ide.secret_dir
    assert secret_dir is not None and secret_dir.exists()
    if os.name == "posix":
        assert stat.S_IMODE(secret_dir.stat().st_mode) == 0o700
    await ide.stop()
    assert not alive(info["pid"]) and not alive(info["kernel"])
    assert not secret_dir.exists()
    assert not ide.healthy()
    await ide.stop()  # 두 번 불러도 된다


async def test_process_ide_start_fails_cleanly_when_ide_exits(tmp_path):
    tag = uuid.uuid4().hex
    ide = FakeIde(tag, {"FAKE_IDE_EXIT_AFTER": "0"})
    ide.ready_path = lambda base: base + "nope"  # 준비되지 않은 채로 끝난다
    with pytest.raises(ide_base.IdeStartError):
        await ide.start(tmp_path, "/lab/x/", ORIGIN)
    assert ide.proc is None and ide.secret_dir is None
    assert tagged(tag) == []


@posix_only
async def test_guard_kills_ide_when_client_is_killed(tmp_path):
    # client 가 SIGKILL 로 죽어도(정리 코드 없이) 경비가 stdin 닫힘을 보고 IDE 트리를 끈다
    tag = uuid.uuid4().hex
    script = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "from axlab.client.ide_base import spawn_guarded\n"
        f"p = spawn_guarded([sys.executable, '-c', 'import time; time.sleep(600)', '{tag}'], cwd=Path('.'), env={{}}, log_path=Path('g.log'))\n"
        "print(p.pid, flush=True)\n"
        "time.sleep(600)\n"
    )
    env = dict(os.environ)
    parent = subprocess.Popen([sys.executable, "-c", script], cwd=tmp_path, stdout=subprocess.PIPE, env=env)
    guard_pid = int(parent.stdout.readline())
    await until(lambda: tagged(tag))
    ide_pid = tagged(tag)[0].pid
    parent.send_signal(signal.SIGKILL)
    parent.wait()
    parent.stdout.close()
    await until(lambda: not alive(ide_pid) and not alive(guard_pid), timeout=10)


# ── Jupyter 어댑터 설정 ─────────────────────────────────────────────────────


def test_jupyter_command_binds_loopback_and_never_carries_token(tmp_path):
    cmd = jupyter_command("/lab/abc/", "http://lab.example:3001", tmp_path, port=4321)  # Windows
    assert "--ServerApp.ip=127.0.0.1" in cmd
    assert "--ServerApp.base_url=/lab/abc/" in cmd and "--ServerApp.allow_origin=http://lab.example:3001" in cmd
    assert "--ServerApp.port=4321" in cmd and "--ServerApp.port_retries=0" in cmd
    assert not any("token" in a.lower() for a in cmd)  # 토큰은 명령줄(ps)에 없다
    cmd = jupyter_command("/lab/abc/", "http://lab.example:3001", tmp_path, sock=tmp_path / "s.sock")  # POSIX
    assert f"--ServerApp.sock={tmp_path / 's.sock'}" in cmd and not any(a.startswith(("--ServerApp.ip", "--ServerApp.port")) for a in cmd)


def test_jupyter_remote_access_only_with_mandatory_token(tmp_path):
    # allow_remote_access(브라우저 Host 그대로) 는 127.0.0.1 + 토큰 필수일 때만
    wd = tmp_path / "w"
    wd.mkdir()
    secret = tmp_path / "s"
    secret.mkdir(mode=0o700)
    cmd, target, env = JupyterIde().prepare(wd, "/lab/abc/", ORIGIN, secret)
    if os.name == "posix":  # TCP 포트 없이 비밀 폴더 안 Unix 소켓
        assert target.socket == str(secret / "ide.sock") and target.port == 0
        assert f"--ServerApp.sock={secret / 'ide.sock'}" in cmd
    else:
        assert "--ServerApp.ip=127.0.0.1" in cmd
    assert "--ServerApp.allow_remote_access=True" in cmd
    token = target.secrets[0]
    assert len(token) >= 32 and target.headers == {"Authorization": f"token {token}"}
    conf = secret / "config" / "jupyter_server_config.py"
    text = conf.read_text(encoding="utf-8")
    assert f"c.IdentityProvider.token = {token!r}" in text
    assert "page_config_hook" in text  # HTML 의 page_config 토큰을 비운다
    if os.name == "posix":
        assert stat.S_IMODE(conf.stat().st_mode) == 0o600
    assert env["JUPYTER_CONFIG_DIR"] == str(secret / "config")  # 사용자 ~/.jupyter 설정이 덮지 못한다
    assert env["JUPYTERLAB_WORKSPACES_DIR"].startswith(str(wd))  # 열린 탭 목록은 사람 폴더 안
    assert all(token not in a for a in cmd)


# ── 착석 전환 ──────────────────────────────────────────────────────────────


async def test_seat_switch_changes_folder_and_hides_previous_person(tmp_path):
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag)
    try:
        await sid.on_config({"labOrigin": ORIGIN, "ide": None, "protocol": 3})
        assert sid.target() is None  # 아직 아무도 안 앉음
        await sid.on_seat(seat("A"))
        ta = await until(sid.target)
        _, a = await get_json(ta, "/lab/lab1/files")
        assert a["cwd"].endswith(seat("A")["userSlug"])
        (tmp_path / "ws" / seat("A")["courseSlug"] / seat("A")["userSlug"] / "a-secret.txt").write_text("A", encoding="utf-8")
        _, a = await get_json(ta, "/lab/lab1/files")
        assert "a-secret.txt" in a["files"]
        a_pid = (await get_json(ta, "/lab/lab1/pid"))[1]["pid"]

        await sid.on_seat(seat("B"))
        assert sid.target() is None  # 바뀐 즉시: A 의 IDE 로는 보내지 않는다
        tb = await until(sid.target)
        assert tb.port != ta.port and tb.headers != ta.headers
        _, b = await get_json(tb, "/lab/lab1/files")
        assert b["cwd"].endswith(seat("B")["userSlug"]) and "a-secret.txt" not in b["files"]
        assert not alive(a_pid)  # A 의 IDE 는 꺼졌다
        assert len(tagged(tag)) == 1
    finally:
        await sid.close()
    assert tagged(tag) == []


async def test_seat_end_stops_ide(tmp_path):
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await until(sid.target)
        assert sid.status() == "running"
        await sid.on_seat(None)
        assert sid.target() is None
        await until(lambda: tagged(tag) == [])
        assert sid.status() == "stopped"
    finally:
        await sid.close()


async def test_waits_for_lab_origin_and_keeps_ide_on_tunnel_drop(tmp_path):
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag)
    try:
        await sid.on_seat(seat("A"))  # LAN: seat 가 cfg(labOrigin) 보다 먼저 온다
        await asyncio.sleep(0.3)
        assert tagged(tag) == [] and sid.target() is None
        await sid.on_config({"labOrigin": ORIGIN})
        t = await until(sid.target)
        pid = (await get_json(t, "/lab/lab1/pid"))[1]["pid"]
        await sid.on_config(None)  # 터널 끊김 — IDE(커널)는 그대로
        await asyncio.sleep(0.3)
        assert sid.target() == t and alive(pid)
        await sid.on_config({"labOrigin": ORIGIN})  # 재연결: 같은 상태 → 다시 띄우지 않는다
        await asyncio.sleep(0.3)
        assert sid.target() == t and alive(pid)
    finally:
        await sid.close()


async def test_seat_events_during_slow_start_never_run_two_ides(tmp_path):
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag, env={"FAKE_IDE_SLOW": "0.6"})
    peak = 0
    stop = asyncio.Event()

    async def sample():
        nonlocal peak
        while not stop.is_set():
            peak = max(peak, len(tagged(tag)))
            await asyncio.sleep(0.02)

    sampler = asyncio.create_task(sample())
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await asyncio.sleep(0.3)  # A 가 뜨는 중
        await sid.on_seat(seat("B"))
        await asyncio.sleep(0.2)
        await sid.on_seat(seat("C"))  # B 도 뜨는 중에 또 바뀜
        t = await until(sid.target)
        _, c = await get_json(t, "/lab/lab1/files")
        assert c["cwd"].endswith(seat("C")["userSlug"])
        await asyncio.sleep(0.3)
        assert len(tagged(tag)) == 1
    finally:
        stop.set()
        await sampler
        await sid.close()
    assert peak <= 1, peak
    assert tagged(tag) == []


async def test_close_during_start_leaves_nothing(tmp_path):
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag, env={"FAKE_IDE_SLOW": "0.5"})
    await sid.on_config({"labOrigin": ORIGIN})
    await sid.on_seat(seat("A"))
    await until(lambda: tagged(tag))
    await sid.close()
    assert tagged(tag) == []
    await sid.on_seat(seat("B"))  # 닫은 뒤에는 아무것도 띄우지 않는다
    await asyncio.sleep(0.2)
    assert tagged(tag) == []


async def test_close_right_after_start_finishes_stops_that_ide(tmp_path):
    # IDE 가 다 뜬 바로 그 순간(running 으로 넘기기 전)에 일꾼이 취소돼도(close·Ctrl+C) 그 IDE 가 고아로 남지 않는다
    tag = uuid.uuid4().hex
    holder: dict = {}

    class CancelOnReady(FakeIde):
        async def start(self, workdir, base_path, lab_origin):
            target = await super().start(workdir, base_path, lab_origin)
            holder["sid"]._worker.cancel()  # 시작 작업은 성공으로 끝나고, 일꾼은 그 결과를 받기 전에 취소된다
            return target

    sid = SeatIde(lambda: CancelOnReady(tag), "lab1", root=tmp_path / "ws", settle=0.01, check_interval=0.1)
    holder["sid"] = sid
    await sid.on_config({"labOrigin": ORIGIN})
    await sid.on_seat(seat("A"))
    await until(lambda: sid._worker is not None and sid._worker.done())
    await sid.close()
    assert sid.running is None and tagged(tag) == []


async def test_crashed_ide_is_restarted(tmp_path):
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        t = await until(sid.target)
        pid = (await get_json(t, "/lab/lab1/pid"))[1]["pid"]
        psutil.Process(pid).kill()
        await until(lambda: sid.target() is None)
        t2 = await until(lambda: sid.target() if sid.target() not in (None, t) else None)
        assert (await get_json(t2, "/lab/lab1/files"))[1]["cwd"].endswith(seat("A")["userSlug"])
    finally:
        await sid.close()


async def test_unavailable_ide_reports_error_without_retry_loop(tmp_path):
    calls = 0

    class Missing(FakeIde):
        async def start(self, *a):
            nonlocal calls
            calls += 1
            raise IdeUnavailable("설치 안 됨")

    sid = SeatIde(lambda: Missing("x"), "lab1", root=tmp_path, settle=0.01, check_interval=0.05)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await until(lambda: sid.status() == "error")
        await asyncio.sleep(0.3)
        assert calls == 1 and sid.error == "설치 안 됨"
        await sid.on_seat(seat("B"))  # 상태가 바뀌면 다시 해 본다
        await until(lambda: calls == 2)
    finally:
        await sid.close()


async def test_course_applied_in_person_folder_before_ide_start(tmp_path):
    """IDE 시작 전에 그 사람의 course 프레임을 사람 폴더에 적용하고, IDE 환경에 .env 변수를 넣는다"""
    tag = uuid.uuid4().hex
    seen = []

    class Sync:
        async def apply(self, s, workdir, frame):
            seen.append((s["userId"], workdir))
            (workdir / "README.txt").write_text("자료", encoding="utf-8")

    sid = make_seat_ide(tmp_path, tag, course=Sync(), course_wait=5)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course({"t": "course", "env": {"COURSE_VAR": "abc123"}, "materials": None, "practice": None})
        t = await until(sid.target)
        assert seen and seen[0][0] == "A" and seen[0][1].name == seat("A")["userSlug"]
        assert "README.txt" in (await get_json(t, "/lab/lab1/files"))[1]["files"]
        assert "COURSE_VAR" in (await get_json(t, "/lab/lab1/env"))[1]["keys"]  # 실제 IDE 프로세스 환경
    finally:
        await sid.close()


def test_seat_ide_status_json_safe():
    sid = SeatIde(lambda: FakeIde("x"), "lab1")
    assert json.dumps(sid.status()) == '"stopped"'


async def test_rapid_seat_flips_never_run_two_ides(tmp_path):
    # 끄는 도중에 또 바뀌어도(두 번째 취소) 앞 IDE 가 다 꺼진 뒤에만 다음 IDE 가 뜬다
    tag = uuid.uuid4().hex
    sid = make_seat_ide(tmp_path, tag, env={"FAKE_IDE_SLOW": "0.3"})
    peak = 0
    done = asyncio.Event()

    async def sample():
        nonlocal peak
        while not done.is_set():
            peak = max(peak, len(tagged(tag)))
            await asyncio.sleep(0.01)

    sampler = asyncio.create_task(sample())
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        for who in "ABCDEFG":
            await sid.on_seat(seat(who))
            await asyncio.sleep(0.12)
        t = await until(sid.target)
        assert (await get_json(t, "/lab/lab1/files"))[1]["cwd"].endswith(seat("G")["userSlug"])
    finally:
        done.set()
        await sampler
        await sid.close()
    assert peak <= 1, peak
    assert tagged(tag) == []


def test_log_tail_redacts_tokens(tmp_path):
    ide = FakeIde("x")
    ide.secret_dir = tmp_path
    (tmp_path / "ide.log").write_text("Jupyter at http://127.0.0.1:1/lab/x/lab?token=abcdef123&x=1\nserve-web ?tkn=zzz\n", encoding="utf-8")
    tail = ide.log_tail()
    assert "abcdef123" not in tail and "zzz" not in tail and "token=***" in tail


# ── 리뷰 1차 ───────────────────────────────────────────────────────────────


@posix_only
async def test_guard_kills_kernel_when_ide_dies_abruptly(tmp_path):
    # IDE(Jupyter) 가 갑자기 죽으면 새 세션의 커널이 고아가 된다 → 경비가 적어 둔 자손을 끈다
    ide = FakeIde(uuid.uuid4().hex, {"FAKE_IDE_KERNEL": "1"})
    wd = tmp_path / "w"
    wd.mkdir()
    try:
        t = await ide.start(wd, "/lab/x/", ORIGIN)
        info = (await get_json(t, "/lab/x/pid"))[1]
        await asyncio.sleep(1.5)  # 경비가 자손을 한 번 이상 적는다
        os.kill(info["pid"], signal.SIGKILL)
        await until(lambda: not alive(info["kernel"]), timeout=10)
    finally:
        await ide.stop()


async def test_tcp_readiness_requires_listener_in_ide_tree(tmp_path):
    # 빈 포트를 남이 먼저 잡아 준비 확인에 대답해도(IDE 가 아닌 프로그램) 믿지 않는다
    from aiohttp import web

    async def anything(req):
        return web.json_response({"cwd": "/", "files": []})

    app = web.Application()
    app.router.add_get("/{tail:.*}", anything)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    squatter = site._server.sockets[0].getsockname()[1]

    class Hijacked(FakeIde):
        def prepare(self, *a):
            cmd, target, env = super().prepare(*a)
            return cmd, dataclasses.replace(target, port=squatter), env

    ide = Hijacked(uuid.uuid4().hex)
    ide.start_timeout = 5
    wd = tmp_path / "w"
    wd.mkdir()
    try:
        with pytest.raises(ide_base.IdeStartError):
            await ide.start(wd, "/lab/x/", ORIGIN)
        assert ide.proc is None and tagged(ide.tag) == []
    finally:
        await runner.cleanup()


async def test_seat_change_never_uses_previous_lab_origin(tmp_path):
    # LAN: A 가 나가면 server 가 포트를 반납(labOrigin null cfg), B 가 앉은 뒤 새 포트 cfg — B 를 A 의 출처로 띄우지 않는다
    starts: list[tuple[str, str]] = []

    class Recording(FakeIde):
        async def start(self, workdir, base_path, lab_origin):
            starts.append((workdir.name, lab_origin))
            return await super().start(workdir, base_path, lab_origin)

    sid = SeatIde(lambda: Recording(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", settle=0.01, check_interval=0.05)
    try:
        await sid.on_config({"labOrigin": "http://10.0.0.1:3101"})
        await sid.on_seat(seat("A"))
        await until(sid.target)
        await sid.on_seat(None)
        await sid.on_config({"labOrigin": None})
        await sid.on_seat(seat("B"))
        await asyncio.sleep(0.4)
        assert sid.target() is None and [o for _w, o in starts] == ["http://10.0.0.1:3101"]
        await sid.on_config({"labOrigin": "http://10.0.0.1:3155"})
        t = await until(sid.target)
        assert t.origin == "http://10.0.0.1:3155"
        assert starts[-1] == (seat("B")["userSlug"], "http://10.0.0.1:3155") and len(starts) == 2
    finally:
        await sid.close()


# ── 다듬기(Task 8) ─────────────────────────────────────────────────────────


@posix_only
def test_private_dir_falls_back_to_short_tmp_when_socket_path_too_long(tmp_path, monkeypatch):
    # macOS sun_path 104·Linux 108 바이트 — 긴 TMPDIR 이면 소켓 경로가 넘쳐 IDE 가 못 뜬다 → /tmp 아래 짧은 0700 폴더
    long_tmp = tmp_path / ("t" * 90)
    long_tmp.mkdir()
    monkeypatch.setattr(ide_base.tempfile, "tempdir", str(long_tmp))
    d = ide_base.private_dir("axlab-jupyter-")
    try:
        assert len(str(d / "ide.sock").encode()) <= ide_base.SOCKET_PATH_MAX
        assert str(d).startswith("/tmp/") and d.name.startswith("axlab-jupyter-")
        assert d.stat().st_mode & 0o777 == 0o700  # setgid 는 /tmp 에서 물려받을 수 있다
        assert list(long_tmp.iterdir()) == []  # 긴 쪽에 만든 것은 지웠다
    finally:
        d.rmdir()
    import tempfile

    base = Path(tempfile.mkdtemp(dir="/tmp"))  # 짧은 TMPDIR 이면 그대로 거기에
    monkeypatch.setattr(ide_base.tempfile, "tempdir", str(base))
    short = ide_base.private_dir("axlab-x-")
    assert short.parent == base
    short.rmdir()
    base.rmdir()


def test_child_env_windows_system_vars(monkeypatch):
    names = ("PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "NUMBER_OF_PROCESSORS", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "ALLUSERSPROFILE", "PUBLIC", "COMPUTERNAME", "OS")
    for k in names:
        monkeypatch.setenv(k, "v")
    env = child_env(windows=True)
    # Windows 의 os.environ 은 이름을 대문자로 돌려준다(환경 변수 이름은 대소문자 무관) — 이름은 대소문자 없이 비교
    assert {n.upper() for n in names} <= {k.upper() for k in env}
    assert not set(names) & set(child_env(windows=False))


def test_child_env_pass_env_is_explicit_opt_in(monkeypatch):
    monkeypatch.setenv("SSL_CERT_FILE", "/etc/ca.pem")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy:3128")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-x")
    env = child_env({"JUPYTER_CONFIG_DIR": "/s"}, pass_env=("SSL_CERT_FILE", "HTTPS_PROXY", "NOT_SET_ANYWHERE"))
    assert env["SSL_CERT_FILE"] == "/etc/ca.pem" and env["HTTPS_PROXY"] == "http://proxy:3128"
    assert "OPENAI_API_KEY" not in env and "NOT_SET_ANYWHERE" not in env
    # 어댑터가 정한 값은 넘긴 변수가 덮지 못한다
    monkeypatch.setenv("JUPYTER_CONFIG_DIR", "/home/x/.jupyter")
    assert child_env({"JUPYTER_CONFIG_DIR": "/s"}, pass_env=("JUPYTER_CONFIG_DIR",))["JUPYTER_CONFIG_DIR"] == "/s"


async def test_pass_env_reaches_ide(tmp_path, monkeypatch):
    monkeypatch.setenv("REQUESTS_CA_BUNDLE", "/etc/corp-ca.pem")
    wd = tmp_path / "w"
    wd.mkdir()
    ide = FakeIde(uuid.uuid4().hex)
    ide.pass_env = ("REQUESTS_CA_BUNDLE",)
    try:
        t = await ide.start(wd, "/lab/x/", ORIGIN)
        _, env = await get_json(t, "/lab/x/env")
    finally:
        await ide.stop()
    assert "REQUESTS_CA_BUNDLE" in env["keys"]


@posix_only
async def test_guard_removes_secret_dir_when_client_is_killed(tmp_path):
    # client 가 SIGKILL 로 죽으면 client 의 정리 코드(rmtree)는 돌지 않는다 → 경비가 비밀 폴더(토큰)를 지운다
    tag = uuid.uuid4().hex
    secret = ide_base.private_dir("axlab-test-guard-")
    (secret / "token").write_text("t", encoding="utf-8")
    script = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "from axlab.client.ide_base import spawn_guarded\n"
        f"p = spawn_guarded([sys.executable, '-c', 'import time; time.sleep(600)', '{tag}'], cwd=Path('.'), env={{}}, log_path=Path({str(secret / 'ide.log')!r}), cleanup_dir=Path({str(secret)!r}))\n"
        "print(p.pid, flush=True)\n"
        "time.sleep(600)\n"
    )
    parent = subprocess.Popen([sys.executable, "-c", script], cwd=tmp_path, stdout=subprocess.PIPE, env=dict(os.environ))
    try:
        guard_pid = int(parent.stdout.readline())
        await until(lambda: tagged(tag))
        parent.send_signal(signal.SIGKILL)
        parent.wait()
        await until(lambda: not alive(guard_pid) and not secret.exists(), timeout=10)
    finally:
        parent.stdout.close()
        import shutil

        shutil.rmtree(secret, ignore_errors=True)


def test_guard_cleanup_only_removes_axlab_dirs(tmp_path):
    from axlab.client import ide_guard

    other = tmp_path / "precious"
    other.mkdir()
    ide_guard.remove_secret_dir(str(other))
    assert other.exists()
    mine = tmp_path / "axlab-jupyter-abc"
    (mine / "config").mkdir(parents=True)
    ide_guard.remove_secret_dir(str(mine))
    assert not mine.exists()


@posix_only
def test_reap_zombies_reaps_adopted_children_but_not_the_ide(tmp_path):
    # subreaper(Linux)로 경비 밑에 온 고아가 끝나면 좀비로 남는다 → 경비가 거둔다(IDE 자식 자신은 Popen.wait 가 거둔다)
    script = (
        "import os, sys, time, psutil\n"
        "from axlab.client.ide_guard import reap_zombies\n"
        "keep = os.posix_spawn(sys.executable, [sys.executable, '-c', 'pass'], os.environ)\n"
        "orphan = os.posix_spawn(sys.executable, [sys.executable, '-c', 'pass'], os.environ)\n"
        "me = psutil.Process()\n"
        "deadline = time.time() + 10\n"
        "while time.time() < deadline and any(psutil.Process(p).status() != psutil.STATUS_ZOMBIE for p in (keep, orphan)):\n"
        "    time.sleep(0.05)\n"
        "reap_zombies(me, exclude={keep})\n"
        "print(psutil.pid_exists(orphan) and psutil.Process(orphan).status() == psutil.STATUS_ZOMBIE, psutil.Process(keep).status() == psutil.STATUS_ZOMBIE)\n"
    )
    out = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
    assert out.stdout.split() == ["False", "True"], out.stderr
