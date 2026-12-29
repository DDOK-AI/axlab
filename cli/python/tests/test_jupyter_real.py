"""실제 JupyterLab(client extra)을 터널·로컬 프록시 끝까지 — 기준 경로 아래 화면·API·커널 WebSocket·출력, 토큰 비노출."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import sys
import uuid
from pathlib import Path

import aiohttp
import psutil
import pytest

from axlab.client.ide_base import tree_listeners
from axlab.client.ide_jupyter import JupyterIde, available

from .ide_helpers import alive, seat, until
from .test_ide_proxy import read_to_end, seated

pytestmark = pytest.mark.skipif(not available(), reason="jupyterlab 없음")

ORIGIN = "http://lab.test:3101"
BROWSER = {"host": "lab.test:3101"}


@pytest.fixture(autouse=True)
def workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("AXLAB_WORKSPACE", str(tmp_path / "ws"))


async def request(conn, sid, method, path, headers=None, body=b""):
    h = {**BROWSER, **(headers or {})}
    if body:
        h["content-length"] = str(len(body))
    await conn.send({"t": "req", "id": sid, "method": method, "path": path, "headers": h})
    if body:
        await conn.send_data(sid, body)
    await conn.send({"t": "end", "id": sid})
    res, data, last = await read_to_end(conn, sid)
    assert last == "end", (res, data)
    return res, data


async def ws_recv_json(conn, sid):
    while True:
        f = await conn.recv(30)
        if isinstance(f, tuple) and f[0] == sid:
            await conn.send({"t": "credit", "id": sid, "bytes": len(f[1])})
            return json.loads(f[1])
        if isinstance(f, dict) and f.get("t") == "ws-close":
            raise AssertionError(f)


def execute_msg(code: str) -> dict:
    mid = uuid.uuid4().hex
    return {
        "header": {"msg_id": mid, "username": "", "session": uuid.uuid4().hex, "msg_type": "execute_request", "version": "5.3"},
        "parent_header": {},
        "metadata": {},
        "content": {"code": code, "silent": False, "store_history": True, "user_expressions": {}, "allow_stdin": False, "stop_on_error": True},
        "channel": "shell",
        "buffers": [],
    }


async def test_real_jupyter_through_tunnel(server):
    async with seated(server, JupyterIde, origin=ORIGIN) as (conn, sid, base):
        t = sid.target()
        token = t.secrets[0]
        ide_pid = sid.running.adapter.proc.pid

        # 브라우저 화면: 기준 경로 아래 HTML, 토큰 없음(page_config 비움)
        res, html = await request(conn, 1, "GET", base + "lab")
        assert res["status"] == 200 and f'"baseUrl": "{base}"'.encode() in html
        assert token.encode() not in html and b'"token": ""' in html
        assert all(token not in str(v) for v in res["headers"].values())

        # POSIX: TCP 포트가 없다(Unix 소켓) — 로컬 웹 페이지·DNS 리바인딩이 닿을 길이 없다. 소켓으로 와도 토큰 없으면 403
        if os.name == "posix":
            assert t.socket and t.port == 0 and tree_listeners(ide_pid) == []
        connector = aiohttp.UnixConnector(path=t.socket) if t.socket else None
        async with aiohttp.ClientSession(connector=connector) as http:
            for host in ("127.0.0.1", "lab.test:3101", "evil.test"):
                async with http.get(f"http://127.0.0.1:{t.port or 80}{base}api/contents", headers={"Host": host}) as r:
                    assert r.status == 403, host
        res, body = await request(conn, 2, "GET", base + "api/contents")
        assert res["status"] == 200 and json.loads(body)["type"] == "directory"

        # 노트북 커널: 시작 → 채널 WebSocket → 실행 → 출력(stream·HTML)
        res, body = await request(conn, 3, "POST", base + "api/kernels", {"content-type": "application/json", "origin": ORIGIN}, b"{}")
        assert res["status"] == 201, body
        kid = json.loads(body)["id"]

        # 다른 출처의 WebSocket 은 막힌다. Jupyter 는 머리글 토큰 인증이면 Origin 검사를 건너뛰므로 client(IdeTarget.origin)가 막는다
        await conn.send({"t": "ws-open", "id": 4, "path": f"{base}api/kernels/{kid}/channels", "headers": {**BROWSER, "origin": "http://evil.test"}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 4)
        assert res["status"] == 403

        await conn.send({"t": "ws-open", "id": 5, "path": f"{base}api/kernels/{kid}/channels", "headers": {**BROWSER, "origin": ORIGIN}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 5, timeout=30)
        assert res["status"] == 101
        msg = execute_msg("print(6 * 7)\nfrom IPython.display import HTML, display\ndisplay(HTML('<b>hi</b>'))")
        await conn.send({"t": "ws-msg", "id": 5, "binary": False})
        await conn.send_data(5, json.dumps(msg).encode())
        seen_stream = seen_html = replied = False
        while not (seen_stream and seen_html and replied):
            m = await ws_recv_json(conn, 5)
            if m.get("parent_header", {}).get("msg_id") != msg["header"]["msg_id"]:
                continue
            kind = m["header"]["msg_type"]
            if kind == "stream":
                seen_stream = seen_stream or m["content"]["text"].strip() == "42"
            elif kind == "display_data":
                seen_html = seen_html or m["content"]["data"].get("text/html") == "<b>hi</b>"
            elif kind == "execute_reply":
                assert m["content"]["status"] == "ok"
                replied = True
        tree = [ide_pid] + [c.pid for c in psutil.Process(ide_pid).children(recursive=True)]
        assert len(tree) >= 3  # 경비 → jupyter → 커널
        await conn.send({"t": "ws-close", "id": 5, "code": 1000})

        # 작업 폴더가 루트: 다른 사람 폴더·바깥은 contents API 로 보이지 않는다
        res, body = await request(conn, 6, "GET", base + "api/contents/..")
        assert res["status"] in (403, 404)
        assert sid.running.workdir.name == seat("A")["userSlug"]
    assert not any(alive(p) for p in tree)  # close: 경비·jupyter·커널 모두 꺼졌다


@pytest.mark.skipif(os.name != "posix", reason="POSIX 신호")
@pytest.mark.parametrize("sig", ["SIGINT", "SIGTERM", "SIGHUP"])
async def test_join_process_signal_stops_real_jupyter(server, tmp_path, sig):
    # 실제 `axlab join` 프로세스: 앉으면 Jupyter 가 뜨고, Ctrl+C·TERM·창 닫기(HUP) 어느 쪽이든 Jupyter·커널이 남지 않는다.
    # 부하가 큰 CI 에서도 흔들리지 않게: Jupyter 프로세스가 보이는 것만이 아니라 client 가 "IDE 를 띄웠어요"(준비 끝)를
    # 로그에 남길 때까지 기다린 뒤 신호를 보낸다(띄우는 도중의 신호는 시작 시간 제한까지 기다릴 수 있다). 기한도 넉넉히.
    server.seat = seat("A")
    env = {**os.environ, "AXLAB_HOME": str(tmp_path / "home"), "AXLAB_WORKSPACE": str(tmp_path / "ws")}
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-c", "import sys; from axlab.cli import main; sys.exit(main())", "join", server.url, "--no-browser",
        env=env, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
    )
    log_lines: list[str] = []
    ready = asyncio.Event()

    async def drain() -> None:
        # stderr 를 끝까지 읽는다(파이프가 차서 client 가 멈추지 않게) — 준비 끝 로그를 보면 표시
        assert proc.stderr is not None
        async for raw in proc.stderr:
            line = raw.decode("utf-8", "replace")
            log_lines.append(line)
            if "IDE(jupyter)를" in line and "띄웠어요" in line:
                ready.set()

    drainer = asyncio.create_task(drain())

    def jupyters():
        try:
            kids = psutil.Process(proc.pid).children(recursive=True)
        except psutil.NoSuchProcess:
            return []
        out = []
        for c in kids:
            try:
                if "jupyterlab" in " ".join(c.cmdline()):
                    out.append(c)
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass  # 막 끝나는 자식 — macOS 는 끝나는 순간의 명령줄 읽기를 AccessDenied(EINVAL) 로 돌려준다
        return out

    try:
        await asyncio.wait_for(ready.wait(), 120)
        assert jupyters(), "".join(log_lines)
        tree = [c.pid for c in psutil.Process(proc.pid).children(recursive=True)]
        proc.send_signal(getattr(signal, sig))
        await asyncio.wait_for(proc.wait(), 60)
        await until(lambda: not any(alive(p) for p in tree), timeout=30)
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        await asyncio.wait_for(drainer, 10)


async def kernel_run(conn, base, sid_base, code):
    """새 커널에서 code 를 돌려 stdout 을 돌려준다(sid_base, sid_base+1 스트림 사용)"""
    res, body = await request(conn, sid_base, "POST", base + "api/kernels", {"content-type": "application/json", "origin": ORIGIN}, b"{}")
    assert res["status"] == 201, body
    kid = json.loads(body)["id"]
    ws = sid_base + 1
    await conn.send({"t": "ws-open", "id": ws, "path": f"{base}api/kernels/{kid}/channels", "headers": {**BROWSER, "origin": ORIGIN}})
    res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == ws, timeout=30)
    assert res["status"] == 101
    msg = execute_msg(code)
    await conn.send({"t": "ws-msg", "id": ws, "binary": False})
    await conn.send_data(ws, json.dumps(msg).encode())
    out = ""
    while True:
        m = await ws_recv_json(conn, ws)
        if m.get("parent_header", {}).get("msg_id") != msg["header"]["msg_id"]:
            continue
        if m["header"]["msg_type"] == "stream":
            out += m["content"]["text"]
        elif m["header"]["msg_type"] == "execute_reply":
            assert m["content"]["status"] == "ok", m["content"]
            break
    await conn.send({"t": "ws-close", "id": ws, "code": 1000})
    return out


async def test_next_person_cannot_see_previous_ipython_history(server, tmp_path, monkeypatch):
    # 공용 PC: A 가 커널에서 친 코드(IPython 기록)가 B 의 커널에 보이지 않는다(IPYTHONDIR 가 사람 폴더 안)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))  # 실패해도 진짜 ~/.ipython 을 더럽히지 않게
    (tmp_path / "home").mkdir()
    async with seated(server, JupyterIde, origin=ORIGIN) as (conn, sid, base):
        out = await kernel_run(conn, base, 10, "marker_A_secret_123 = 1\nget_ipython().history_manager.writeout_cache()\nprint('ok')")
        assert out.strip() == "ok"
        a_dir = sid.running.workdir
        await conn.send({"t": "seat", "seat": seat("B")})
        await until(lambda: sid.running is not None and sid.running.workdir != a_dir and sid.target() is not None, timeout=60)
        probe = "hits = list(get_ipython().history_manager.search('*' + 'marker_A_' + 'secret_123' + '*'))\nprint(len(hits))"
        out = await kernel_run(conn, base, 20, probe)
        assert out.strip() == "0", out
    assert (a_dir / ".axlab" / "ipython" / "profile_default" / "history.sqlite").exists()


def _kernel(root, name):
    d = root / "kernels" / name
    d.mkdir(parents=True)
    (d / "kernel.json").write_text(json.dumps({"argv": [sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"], "display_name": name, "language": "python"}), encoding="utf-8")


async def test_real_jupyter_hides_host_user_kernels(tmp_path, monkeypatch):
    # 교육생은 강사·PC 주인의 전역 커널(~/Library/Jupyter·~/.local/share/jupyter)을 보지 않는다. 내장 python3 와 사람 폴더 안 커널만
    home = tmp_path / "home"
    for data in (home / "Library" / "Jupyter", home / ".local" / "share" / "jupyter"):
        _kernel(data, "host-kernel")
    monkeypatch.setenv("HOME", str(home))
    wd = tmp_path / "w"
    wd.mkdir()
    _kernel(wd / ".axlab" / "jupyter", "my-kernel")  # 그 사람이 `ipykernel install --user` 로 만든 커널
    ide = JupyterIde()
    try:
        t = await ide.start(wd, "/lab/x/", ORIGIN)
        connector = aiohttp.UnixConnector(path=t.socket) if t.socket else None
        async with aiohttp.ClientSession(connector=connector) as http:
            async with http.get(f"http://127.0.0.1:{t.port or 80}/lab/x/api/kernelspecs", headers={**t.headers, "Host": "lab.test:3101"}) as r:
                specs = (await r.json())["kernelspecs"]
    finally:
        await ide.stop()
    assert "python3" in specs and "my-kernel" in specs
    assert "host-kernel" not in specs


async def test_real_jupyter_course_kernel_is_default_and_new_kernels_get_current_env(tmp_path):
    # 과정 커널(axlab-course)이 있으면 기본 커널. 떠 있는 Jupyter 를 다시 띄우지 않아도 spec 을 다시 쓰면 새 커널은 새 env 를 받는다.
    from axlab.client.ide_jupyter import COURSE_KERNEL, write_course_kernel

    wd = tmp_path / "w"
    wd.mkdir()
    write_course_kernel(wd, Path(sys.executable), {"COURSE_VALUE": "first-111"}, "과정 환경")
    ide = JupyterIde()
    try:
        t = await ide.start(wd, "/lab/x/", ORIGIN)
        connector = aiohttp.UnixConnector(path=t.socket) if t.socket else None
        base = f"http://127.0.0.1:{t.port or 80}/lab/x/api"
        hdr = {**t.headers, "Host": "lab.test:3101"}

        async def kernel_env(http) -> str | None:
            async with http.post(f"{base}/kernels", json={"name": COURSE_KERNEL}, headers=hdr) as r:
                assert r.status == 201, await r.text()
                kid = (await r.json())["id"]
            assert ide.proc is not None

            def find():
                for p in psutil.Process(ide.proc.pid).children(recursive=True):
                    try:
                        if any("ipykernel_launcher" in a for a in p.cmdline()) and kid in " ".join(p.cmdline()):
                            return p.environ().get("COURSE_VALUE") or "?"
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        pass
                return None

            return await until(find)

        async with aiohttp.ClientSession(connector=connector) as http:
            async with http.get(f"{base}/kernelspecs", headers=hdr) as r:
                specs = await r.json()
            assert specs["default"] == COURSE_KERNEL
            assert specs["kernelspecs"][COURSE_KERNEL]["spec"]["display_name"] == "과정 환경"
            assert await kernel_env(http) == "first-111"
            write_course_kernel(wd, Path(sys.executable), {"COURSE_VALUE": "second-222"}, "과정 환경")
            assert await kernel_env(http) == "second-222"
    finally:
        await ide.stop()


async def test_real_jupyter_course_venv_hides_default_python3(tmp_path):
    # 과정 venv 를 쓰는 과정이면 기본 python3(패키지 없는 client 환경)를 숨기고 '과정 환경'만 — 묶음 없음이면 그대로(QA 2026-11-02)
    from axlab.client.ide_jupyter import COURSE_KERNEL, write_course_kernel

    async def specs_for(course_venv: bool) -> dict:
        wd = tmp_path / ("venv" if course_venv else "none")
        wd.mkdir()
        write_course_kernel(wd, Path(sys.executable), {}, "과정 환경", course_venv=course_venv)
        ide = JupyterIde()
        try:
            t = await ide.start(wd, "/lab/x/", ORIGIN)
            connector = aiohttp.UnixConnector(path=t.socket) if t.socket else None
            async with aiohttp.ClientSession(connector=connector) as http:
                async with http.get(f"http://127.0.0.1:{t.port or 80}/lab/x/api/kernelspecs", headers={**t.headers, "Host": "lab.test:3101"}) as r:
                    return (await r.json())["kernelspecs"]
        finally:
            await ide.stop()

    assert set(await specs_for(True)) == {COURSE_KERNEL}
    assert {"python3", COURSE_KERNEL} <= set(await specs_for(False))
