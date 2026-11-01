"""실제 VS Code `code serve-web` 을 터널·로컬 프록시 끝까지 — 토큰 파일·Unix 소켓·사람 폴더·토큰 비노출.

VS Code 가 없으면 건너뛴다. 처음에는 serve-web 이 VS Code 서버(약 600MB)를 ~/.vscode/cli 에 내려받는다.
"""

from __future__ import annotations

import os

import psutil
import pytest

from axlab.client.ide_base import tree_listeners
from axlab.client.ide_vscode import TOKEN_COOKIE, VscodeIde, code_binary

from .ide_helpers import alive, seat
from .test_ide_proxy import read_to_end, seated

CODE = code_binary()
pytestmark = pytest.mark.skipif(CODE is None or os.name != "posix", reason="VS Code 없음(또는 Windows)")

ORIGIN = "http://lab.test:3101"
BROWSER = {"host": "lab.test:3101"}


@pytest.fixture(autouse=True)
def workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("AXLAB_WORKSPACE", str(tmp_path / "ws"))


async def get(conn, sid, path, headers=None):
    await conn.send({"t": "req", "id": sid, "method": "GET", "path": path, "headers": {**BROWSER, **(headers or {})}})
    await conn.send({"t": "end", "id": sid})
    res, body, last = await read_to_end(conn, sid)
    assert last == "end", res
    return res, body


async def test_real_vscode_serve_web_through_tunnel(server):
    async with seated(server, lambda: VscodeIde(CODE), origin=ORIGIN, ready_timeout=300) as (conn, sid, base):
        t = sid.target()
        token = t.secrets[0]
        guard = sid.running.adapter.proc.pid
        workdir = sid.running.workdir
        tree = [guard] + [c.pid for c in psutil.Process(guard).children(recursive=True)]

        # TCP 수신 없음(Unix 소켓), 토큰은 어느 프로세스 명령줄에도 없음(파일로)
        assert t.socket and tree_listeners(guard) == []
        for pid in tree:
            try:
                assert token not in " ".join(psutil.Process(pid).cmdline())
            except psutil.NoSuchProcess:
                pass

        # 워크벤치: 기준 경로 아래, 지금 앉은 사람 폴더가 열림(--default-folder), 토큰은 브라우저로 안 감
        res, body = await get(conn, 1, base)
        assert res["status"] == 200, body[:300]
        assert str(workdir).encode() in body and b"/lab/" in body
        assert token.encode() not in body and all(token not in str(v) for v in res["headers"].values())
        cookies = res["headers"].get("set-cookie", [])
        cookies = [cookies] if isinstance(cookies, str) else cookies
        assert not any(c.startswith(TOKEN_COOKIE + "=") for c in cookies)
        assert any(c.startswith("vscode-cli-secret-half=") for c in cookies)  # serve-web 의 다른 쿠키는 그대로

        # 원격 연결 WebSocket(워크벤치가 여는 것)도 프록시를 지나 열린다
        await conn.send({"t": "ws-open", "id": 3, "path": base + "?reconnectionToken=axlab-test&reconnection=false&skipWebSocketFrames=false", "headers": {**BROWSER, "origin": ORIGIN}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 3, timeout=30)
        assert res["status"] == 101, res
        await conn.send({"t": "ws-close", "id": 3, "code": 1000})

        assert (workdir / ".axlab" / "vscode").is_dir()  # 확장·설정은 사람 폴더 안
        assert seat("A")["userSlug"] == workdir.name
    assert not any(alive(p) for p in tree)
