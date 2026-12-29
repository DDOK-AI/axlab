"""join·status·leave, 설정 파일(0600), 서버 주소, 버전 확인."""

from __future__ import annotations

import asyncio
import json
import os
import stat
import sys

import pytest

import axlab
from axlab.client import cli
from axlab.client import config as cfgmod
from axlab.client.config import ClientConfig, ConfigError, normalize_server, tunnel_url
from axlab.client.register import IncompatibleServer, check_version
from axlab.client.tunnel import TunnelClient



def fast_tunnel(*a, **kw):
    kw.update(backoff_min=0.01, backoff_max=0.05, jitter=0, stats_interval=60)

    async def sampler(_s):
        return {"cpu": 0}

    kw["sampler"] = sampler
    return TunnelClient(*a, **kw)


async def join_until_connected(server, **kw):
    """join 을 돌려 터널이 붙으면 멈춘다 → (종료 코드, 서버 쪽 연결)"""
    holder = {}

    def on_tunnel(t):
        holder["t"] = t

    task = asyncio.create_task(cli.join(server.url, open_browser=False, tunnel_factory=fast_tunnel, on_tunnel=on_tunnel, **kw))
    conn = await server.next_conn()
    holder["t"].stop()
    return await asyncio.wait_for(task, 5), conn


async def test_join_registers_saves_token_0600_and_prints_pair_url(server, axlab_home, capsys):
    code, conn = await join_until_connected(server, name="3번 자리")
    assert code == 0
    path = axlab_home / "client.json"
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["server"] == server.url and saved["name"] == "3번 자리"
    assert conn.device.token == saved["token"]
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert stat.S_IMODE(axlab_home.stat().st_mode) == 0o700
    out = capsys.readouterr()
    assert f"{server.url}/pair?code=ABCD2345" in out.out
    # 착석 고지: 강사·보조강사가 이 PC 의 실습 환경을 내 계정 권한으로 열 수 있다(페어 주소와 함께)
    assert cli.REMOTE_ACCESS_NOTICE in out.out
    assert saved["token"] not in out.out + out.err  # 토큰은 화면에 안 나온다
    assert server.registrations == 1


async def test_join_reuses_saved_seat_with_fresh_pair_code(server, axlab_home, capsys):
    await join_until_connected(server)
    capsys.readouterr()
    code, conn = await join_until_connected(server)
    assert code == 0 and server.registrations == 1 and server.pair_codes == 1
    assert "/pair?code=WXYZ6789" in capsys.readouterr().out


async def test_join_tells_server_the_ide_it_runs(server, axlab_home):
    # 다시 join 할 때 --ide 로 바꾸면 server 의 자리 IDE(대시보드·실습 칸 이름)도 바뀌게 알린다
    await join_until_connected(server, ide_port=1, ide="jupyter")
    await join_until_connected(server, ide_port=1, ide="vscode")
    assert server.pair_code_bodies == [{"ide": "vscode"}]


async def test_join_reregisters_when_saved_token_is_dead(server, axlab_home):
    await join_until_connected(server)
    old = cfgmod.load()
    server.devices[old.token].revoked = True
    code, conn = await join_until_connected(server)
    assert server.registrations == 2 and cfgmod.load().token != old.token


async def test_join_to_other_server_registers_new_seat(server, axlab_home):
    cfgmod.save(ClientConfig("http://10.0.0.9:3000", "d", "d", "tok"))
    await join_until_connected(server)
    assert cfgmod.load().server == server.url and server.registrations == 1


async def test_join_rejects_incompatible_server(server, axlab_home, capsys):
    # client(지금 1.x)보다 높은 minClient 를 요구하는 서버 — 버전을 올려도 시험이 깨지지 않게 아주 높은 번호
    server.version = {"version": "99.0.0", "protocol": 3, "minClient": "99.0.0"}
    assert await cli.join(server.url, open_browser=False) == cli.EXIT_INCOMPATIBLE
    assert f"curl -fsSL {server.url}/join | sh" in capsys.readouterr().out
    assert server.registrations == 0


async def test_join_unreachable_server(axlab_home):
    assert await cli.join("http://127.0.0.1:9", open_browser=False) == cli.EXIT_ERROR


async def test_join_revoked_removes_config(server, axlab_home):
    holder = {}
    task = asyncio.create_task(cli.join(server.url, open_browser=False, tunnel_factory=fast_tunnel, on_tunnel=lambda t: holder.setdefault("t", t)))
    conn = await server.next_conn()
    await conn.ws.close(code=4001, message=b"revoked")
    assert await asyncio.wait_for(task, 5) == cli.EXIT_REVOKED
    assert cfgmod.load() is None


async def test_join_unseated_opens_new_pair_url(server, axlab_home, capsys):
    task = asyncio.create_task(cli.join(server.url, open_browser=False, tunnel_factory=fast_tunnel, on_tunnel=lambda t: None))
    conn = await server.next_conn()
    await conn.send({"t": "seat", "seat": {"userId": "u", "courseId": "c", "userSlug": "u-1", "courseSlug": "c-1"}})
    await asyncio.sleep(0.1)
    assert cfgmod.load().paired is True  # 앉은 적 있는 자리로 저장(다음 401 은 폐기로 본다)
    await conn.send({"t": "seat", "seat": None})
    for _ in range(50):
        if server.pair_codes:
            break
        await asyncio.sleep(0.02)
    assert server.pair_codes == 1
    assert "/pair?code=WXYZ6789" in capsys.readouterr().out
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_leave_revokes_and_removes(server, axlab_home):
    await join_until_connected(server)
    tok = cfgmod.load().token
    assert await cli.leave() == 0
    assert server.devices[tok].revoked and cfgmod.load() is None
    assert await cli.leave() == 0  # 자리 없음


async def test_leave_keeps_config_when_server_unreachable(axlab_home):
    cfgmod.save(ClientConfig("http://127.0.0.1:9", "d", "d", "tok"))
    assert await cli.leave() == cli.EXIT_ERROR
    assert cfgmod.load() is not None


async def test_status_hides_token(server, axlab_home, capsys):
    await join_until_connected(server)
    capsys.readouterr()
    assert await cli.status() == 0
    out = capsys.readouterr().out
    assert cfgmod.load().lab_id in out and cfgmod.load().token not in out


def test_config_repr_hides_token():
    assert "secret-token" not in repr(ClientConfig("http://x", "d", "d", "secret-token"))


@pytest.mark.parametrize(
    "raw,want",
    [
        ("http://192.168.0.10:3000", "http://192.168.0.10:3000"),
        ("192.168.0.10:3000", "http://192.168.0.10:3000"),
        ("https://Lab.Example.org/", "https://lab.example.org"),
        (" http://[fe80::1]:3000 ", "http://[fe80::1]:3000"),
    ],
)
def test_normalize_server(raw, want):
    assert normalize_server(raw) == want


@pytest.mark.parametrize("raw", ["ftp://x", "http://", "http://u:p@x", "http://x/path", "http://x?q=1", "http://x#f", "http://x:99999"])
def test_normalize_server_rejects(raw):
    with pytest.raises(ConfigError):
        normalize_server(raw)


def test_tunnel_url():
    assert tunnel_url("http://10.0.0.1:3000") == "ws://10.0.0.1:3000/tunnel"
    assert tunnel_url("https://lab.example.org") == "wss://lab.example.org/tunnel"


def test_check_version():
    assert check_version({"version": axlab.__version__, "protocol": 3, "minClient": "0.1.0"}) is None
    assert "버전이 달라요" in check_version({"version": "9.9.9", "protocol": 3, "minClient": "0.1.0"})
    with pytest.raises(IncompatibleServer):
        check_version({"version": "0.1.0", "protocol": True, "minClient": "0.1.0"})
    with pytest.raises(IncompatibleServer):
        check_version({"version": "9.0.0", "protocol": 3, "minClient": "9.0.0"})


def test_top_level_cli_routes_join(monkeypatch):
    from axlab import cli as top

    seen = {}
    monkeypatch.setattr(cli, "run", lambda args: seen.setdefault("args", args) and 0)
    top.main(["join", "http://10.0.0.1:3000", "--ide", "vscode", "--no-browser"])
    assert seen["args"].server == "http://10.0.0.1:3000" and seen["args"].ide == "vscode"
    seen.clear()
    top.main(["client", "status"])
    assert seen["args"].client_cmd == "status"


def test_cli_without_client_extra(monkeypatch, capsys):
    from axlab import cli as top

    monkeypatch.setattr(top, "_client_cli", lambda: None)
    assert top.main(["join", "http://x"]) == 1
    assert "axlab[client]" in capsys.readouterr().out


# ── IDE 고르기·join 이 IDE 를 띄우고 끄기 ─────────────────────────────────────


def test_choose_ide_prefers_flag_then_jupyter(monkeypatch):
    assert cli.choose_ide(None) == "jupyter"  # client extra 에 들어 있다
    monkeypatch.setattr(cli.ide_jupyter, "available", lambda: False)
    monkeypatch.setattr(cli.ide_vscode, "code_binary", lambda: "/usr/bin/code")
    assert cli.choose_ide(None) == "vscode"
    assert cli.choose_ide("vscode") == "vscode"


@pytest.mark.parametrize("flag,missing,expect", [("code-server", "codeserver_binary", "code-server 를 찾지 못했어요"), ("vscode", "code_binary", "`code` 명령을 찾지 못했어요")])
async def test_join_with_missing_ide_explains_in_korean(server, axlab_home, capsys, monkeypatch, flag, missing, expect):
    mod = cli.ide_codeserver if flag == "code-server" else cli.ide_vscode
    monkeypatch.setattr(mod, missing, lambda: None)
    code = await cli.join(server.url, ide=flag, open_browser=False)
    assert code == cli.EXIT_ERROR
    out = capsys.readouterr().out
    if flag == "code-server" and sys.platform == "win32":
        expect = cli.ide_codeserver.UNSUPPORTED_OS  # Windows 는 찾기 전에 지원하지 않는다고 알린다(choose_ide)
    assert expect in out and "vs code" in out.lower().replace("vscode", "vs code")
    assert server.registrations == 0  # 자리를 등록하기 전에 멈춘다


async def test_join_starts_ide_on_seat_and_stops_it_on_exit(server, axlab_home, tmp_path):
    import uuid

    from .ide_helpers import FakeIde, seat, tagged, until

    tag = uuid.uuid4().hex
    server.seat = seat("A")
    holder = {}
    task = asyncio.create_task(
        cli.join(server.url, open_browser=False, tunnel_factory=fast_tunnel, on_tunnel=lambda t: holder.setdefault("t", t), ide_factory=lambda: FakeIde(tag), workspace_root=tmp_path / "ws")
    )
    await server.next_conn()
    await until(lambda: tagged(tag))
    assert holder["t"].ide.status() in ("starting", "running")
    holder["t"].stop()
    assert await asyncio.wait_for(task, 15) == 0
    assert tagged(tag) == []  # join 이 끝나면 IDE 도 꺼진다


async def test_join_ctrl_c_cancel_stops_ide(server, axlab_home, tmp_path):
    import uuid

    from .ide_helpers import FakeIde, seat, tagged, until

    tag = uuid.uuid4().hex
    server.seat = seat("A")
    task = asyncio.create_task(cli.join(server.url, open_browser=False, tunnel_factory=fast_tunnel, ide_factory=lambda: FakeIde(tag), workspace_root=tmp_path / "ws"))
    await until(lambda: tagged(tag))
    task.cancel()  # asyncio.run 이 Ctrl+C 에 하는 일
    with pytest.raises(asyncio.CancelledError):
        await task
    assert tagged(tag) == []


async def test_leave_revocation_stops_running_ide(server, axlab_home, tmp_path):
    # `axlab client leave`(다른 셸) → server 가 4001 로 끊는다 → 돌던 join 이 멈추며 IDE 도 끈다
    import uuid

    from .ide_helpers import FakeIde, seat, tagged, until

    tag = uuid.uuid4().hex
    server.seat = seat("A")
    task = asyncio.create_task(cli.join(server.url, open_browser=False, tunnel_factory=fast_tunnel, ide_factory=lambda: FakeIde(tag), workspace_root=tmp_path / "ws"))
    conn = await server.next_conn()
    await until(lambda: tagged(tag))
    await conn.ws.close(code=4001, message=b"revoked")
    assert await asyncio.wait_for(task, 15) == cli.EXIT_REVOKED
    assert tagged(tag) == []


def test_vscode_app_without_shell_command_is_detected(monkeypatch, tmp_path):
    # macOS 앱 번들·Windows 기본 설치 위치: `code` 셸 명령을 켜지 않았어도 찾는다
    app_code = tmp_path / "Visual Studio Code.app" / "Contents" / "Resources" / "app" / "bin" / "code"
    app_code.parent.mkdir(parents=True)
    app_code.write_text("#!/bin/sh\n", encoding="utf-8")
    app_code.chmod(0o755)
    monkeypatch.setattr(cli.ide_vscode, "which", lambda name: None)
    monkeypatch.setattr(cli.ide_vscode, "_default_locations", lambda: [str(tmp_path / "missing" / "code"), str(app_code)])
    assert cli.ide_vscode.code_binary() == str(app_code)
    monkeypatch.setattr(cli.ide_jupyter, "available", lambda: False)
    assert cli.choose_ide(None) == "vscode"


def test_default_vscode_locations_cover_mac_and_windows():
    from axlab.client import ide_vscode

    assert "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" in ide_vscode._default_locations("darwin")
    paths = ide_vscode._default_locations("win32", {"LOCALAPPDATA": "C:\\Users\\s\\AppData\\Local", "PROGRAMFILES": "C:\\Program Files"})
    assert "C:\\Users\\s\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd" in paths
    assert "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd" in paths


def test_pass_env_flag_is_repeatable_and_validated(monkeypatch, capsys):
    from axlab import cli as top

    seen = {}
    monkeypatch.setattr(cli, "run", lambda args: seen.setdefault("args", args) and 0)
    top.main(["join", "http://10.0.0.1:3000", "--pass-env", "SSL_CERT_FILE", "--pass-env", "HTTPS_PROXY"])
    assert seen["args"].pass_env == ["SSL_CERT_FILE", "HTTPS_PROXY"]
    with pytest.raises(SystemExit):
        top.main(["join", "http://10.0.0.1:3000", "--pass-env", "A=B"])
    assert cli.adapter_factory("jupyter", ("SSL_CERT_FILE",))().pass_env == ("SSL_CERT_FILE",)
    assert cli.adapter_factory("vscode", ("X",))().pass_env == ("X",)
    assert cli.adapter_factory("code-server")().pass_env == ()
