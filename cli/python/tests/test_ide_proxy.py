"""로컬 프록시의 IDE 인증 주입·비밀 차단, VS Code serve-web·code-server(Unix 소켓) 어댑터 — 터널 끝까지(가짜 IDE 실행 파일)."""

from __future__ import annotations

import gzip
import json
import os
import stat
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import psutil
import pytest

from axlab.client.ide_base import IdeUnavailable
from axlab.client.ide_codeserver import CodeServerIde
from axlab.client.ide_vscode import TOKEN_COOKIE, VscodeIde
from axlab.client.proxy_headers import BodyGuard, SecretInBody, merge_cookies, response_headers
from axlab.client.seat import SeatIde
from axlab.client.tunnel import TunnelClient

from .conftest import register_device
from .ide_helpers import FakeIde, seat, shim, tagged, until
from .test_relay import http_get, make_cfg, no_stats, running

posix_only = pytest.mark.skipif(os.name != "posix", reason="POSIX(가짜 실행 파일·Unix 소켓)")


@pytest.fixture(autouse=True)
def workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("AXLAB_WORKSPACE", str(tmp_path / "ws"))  # ~/axlab 를 건드리지 않는다


# ── 단위: 쿠키 합치기·머리글 거르기·바디 감시 ───────────────────────────────────


def test_merge_cookies_replaces_browser_value_of_injected_name():
    out = merge_cookies(["a=1; vscode-tkn=forged", "b=2"], {"vscode-tkn": "real"})
    assert out == "a=1; b=2; vscode-tkn=real"
    assert merge_cookies([], {"k": "v"}) == "k=v"


def test_response_headers_drop_secret_and_injected_cookie():
    raw = [
        ("Set-Cookie", "vscode-tkn=S3CRET; Path=/"),
        ("Set-Cookie", "vscode-tkn=other; Path=/"),  # 이름만 같아도 버린다
        ("Set-Cookie", "keep=1"),
        ("Location", "/lab/x/?tkn=S3CRET"),
        ("X-Debug", "t=S3CRET"),
        ("Content-Type", "text/html"),
    ]

    class H(list):
        def items(self):
            return list(self)

    out = response_headers(H(raw), secrets=("S3CRET",), injected_cookies={"vscode-tkn"})
    assert out == {"set-cookie": "keep=1", "content-type": "text/html"}


def test_body_guard_catches_secret_split_across_chunks_and_holds_back_pieces():
    g = BodyGuard(("abcdef",), None)
    sent = g.feed(b"hello abc")
    assert b"abc" not in sent  # 비밀의 앞 조각은 아직 내보내지 않는다
    with pytest.raises(SecretInBody):
        g.feed(b"def tail")
    g2 = BodyGuard(("abcdef",), "identity")
    assert g2.feed(b"12345678") + g2.finish() == b"12345678"
    g3 = BodyGuard(("abcdef",), "gzip")  # 압축 바디는 볼 수 없다 — 그대로
    z = gzip.compress(b"abcdef")
    assert g3.feed(z) == z


# ── 터널 끝까지 ──────────────────────────────────────────────────────────────


@asynccontextmanager
async def seated(server, factory, who="A", origin="http://127.0.0.1:3001", ready_timeout=15.0):
    dev = register_device(server, paired=True)
    server.cfg = {"labOrigin": origin, "ide": None}
    server.seat = seat(who) if who else None
    sid = SeatIde(factory, dev.id, settle=0.01, check_interval=0.1)
    client = TunnelClient(make_cfg(server, dev), sid, backoff_min=0.01, backoff_max=0.05, jitter=0, sampler=no_stats, stats_interval=60)
    try:
        async with running(client):
            conn = await server.next_conn()
            if who:
                await until(sid.target, timeout=ready_timeout)
            yield conn, sid, f"/lab/{dev.id}/"
    finally:
        await sid.close()


async def read_to_end(conn, sid_: int):
    res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == sid_)
    body = b""
    while True:
        f = await conn.recv()
        if isinstance(f, tuple):
            body += f[1]
            await conn.send({"t": "credit", "id": sid_, "bytes": len(f[1])})
        elif f.get("t") in ("end", "err") and f["id"] == sid_:
            return res, body, f["t"]


async def test_lab_requests_503_when_nobody_seated(server):
    async with seated(server, lambda: FakeIde("x"), who=None) as (conn, sid, base):
        res, _ = await http_get(conn, 1, base + "files")
        assert res["status"] == 503


async def test_header_ide_token_never_reaches_browser(server):
    tag = uuid.uuid4().hex
    async with seated(server, lambda: FakeIde(tag)) as (conn, sid, base):
        token = sid.target().secrets[0]
        res, body = await http_get(conn, 1, base + "seen", {"authorization": "token forged"})
        assert res["status"] == 200  # 프록시가 위조 토큰을 진짜로 덮었다(아니면 403)
        # IDE 가 토큰을 바디로 되돌려 보내면(머리글 메아리) 그 응답은 끊긴다
        await conn.send({"t": "req", "id": 9, "method": "GET", "path": base + "headers", "headers": {}})
        await conn.send({"t": "end", "id": 9})
        _res, body, last = await read_to_end(conn, 9)
        assert last == "err" and token.encode() not in body
        res, _ = await http_get(conn, 8, base + "seen", {"origin": "http://evil.test"})
        assert res["status"] == 403  # 실습 출처가 아닌 Origin 은 IDE 로 넘기지 않는다
        res, _ = await http_get(conn, 10, base + "seen", {"origin": "http://127.0.0.1:3001"})
        assert res["status"] == 200
        res, body = await http_get(conn, 2, base + "leak-header")
        assert res["status"] == 200 and "x-debug" not in res["headers"] and "location" not in res["headers"]
        await conn.send({"t": "req", "id": 3, "method": "GET", "path": base + "leak-body", "headers": {}})
        await conn.send({"t": "end", "id": 3})
        res, body, last = await read_to_end(conn, 3)
        assert last == "err" and token[: len(token) // 2].encode() not in body  # 끊겼고 앞 조각도 안 나갔다


@posix_only
async def test_vscode_serve_web_cookie_token_and_person_folder(server, tmp_path):
    code = shim(tmp_path, "code", "vscode")
    async with seated(server, lambda: VscodeIde(str(code))) as (conn, sid, base):
        t = sid.target()
        token = t.secrets[0]
        assert t.cookies == {TOKEN_COOKIE: token} and not t.headers
        assert t.socket and t.port == 0  # POSIX: TCP 포트 없이 비밀 폴더 안 소켓
        procs = [p for p in psutil.process_iter(["cmdline"]) if t.socket in (p.info["cmdline"] or [])]
        assert procs and all(token not in " ".join(p.info["cmdline"]) for p in procs)  # 토큰은 명령줄(ps)에 없다
        # 처음 여는 폴더는 지금 앉은 사람 폴더(--default-folder)
        res, body = await http_get(conn, 2, base, {"cookie": "vscode-tkn=forged; mine=1"})
        assert res["status"] == 200 and body.decode().endswith(seat("A")["userSlug"])
        cookies = res["headers"].get("set-cookie")
        cookies = [cookies] if isinstance(cookies, str) else cookies
        assert any(c.startswith("vscode-secret-key-part=") for c in cookies)
        assert not any(c.startswith("vscode-tkn=") for c in cookies)  # serve-web 이 다시 심는 토큰 쿠키는 버린다
        assert token.encode() not in body and all(token not in str(v) for v in res["headers"].values())
        res, body = await http_get(conn, 3, base + "seen", {"cookie": "vscode-tkn=forged; mine=1"})
        assert res["status"] == 200 and json.loads(body)["cookies"] == ["mine", "vscode-tkn"]  # 위조 쿠키 대신 진짜 토큰, 브라우저 쿠키는 그대로
        # 질의 토큰 리다이렉트(serve-web 의 tkn → 쿠키)도 토큰을 내보내지 않는다
        res, _ = await http_get(conn, 4, base + "files?tkn=" + token)
        assert "set-cookie" not in res["headers"]


@posix_only
async def test_codeserver_on_unix_socket_only(server, tmp_path):
    binary = shim(tmp_path, "code-server", "codeserver")
    async with seated(server, lambda: CodeServerIde(str(binary)), origin="http://192.168.0.10:3101") as (conn, sid, base):
        t = sid.target()
        assert t.socket and t.port == 0 and t.strip_prefix == base
        # TCP 로 열린 포트가 없다 — 브라우저(로컬 웹 페이지)가 닿을 길이 없다
        fake = [p for p in psutil.process_iter(["cmdline"]) if t.socket in (p.info["cmdline"] or []) and "codeserver" in (p.info["cmdline"] or [])]
        assert fake
        for p in fake:
            assert [c for c in p.net_connections(kind="inet") if c.status == psutil.CONN_LISTEN] == []
        res, body = await http_get(conn, 1, base + "seen", {"host": "10.0.0.5:3101"})
        assert res["status"] == 200 and json.loads(body)["host"] == "192.168.0.10:3101"  # Origin 검사용 Host = labOrigin
        res, body = await http_get(conn, 2, base)  # 접두를 떼고 넘긴다
        assert b"path=/ " in body
        await conn.send({"t": "ws-open", "id": 3, "path": base + "ws", "headers": {}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 3)
        assert res["status"] == 101
        await conn.send({"t": "ws-msg", "id": 3, "binary": False})
        await conn.send_data(3, b"hi")
        f = await conn.recv_until(lambda f: isinstance(f, tuple))
        assert f == (3, b"echo:hi")
        await conn.send({"t": "ws-close", "id": 3, "code": 1000})
    assert tagged(t.socket) == []


@posix_only
async def test_codeserver_ignores_user_config_and_fails_closed_on_tcp(server, tmp_path):
    binary = shim(tmp_path, "code-server", "codeserver")
    wd = tmp_path / "w"
    wd.mkdir()
    secret = tmp_path / "s"
    secret.mkdir(mode=0o700)
    cmd, _t, _e = CodeServerIde(str(binary)).prepare(wd, "/lab/x/", "http://127.0.0.1:3001", secret)
    conf = cmd[cmd.index("--config") + 1]
    assert conf == str(secret / "config.yaml") and stat.S_IMODE(os.stat(conf).st_mode) == 0o600  # ~/.config/code-server 를 읽지 않는다
    # 빈 설정이라도 YAML 문서가 있어야 한다 — 주석만 있으면 code-server 4.151 이 "expected a document, but the input is empty" 로 끝난다
    assert [ln for ln in Path(conf).read_text(encoding="utf-8").splitlines() if not ln.startswith("#")] == ["{}"]
    assert cmd[cmd.index("--extensions-dir") + 1].startswith(str(wd))  # 확장은 사람 폴더 안

    class Leaky(CodeServerIde):  # 사용자 설정이 bind-addr 를 더한 꼴: Unix 소켓 + TCP
        def prepare(self, *a):
            cmd, target, env = super().prepare(*a)
            return cmd, target, {**env, "FAKE_IDE_EXTRA_TCP": "1"}

    ide = Leaky(str(binary))
    with pytest.raises(IdeUnavailable, match="TCP"):
        await ide.start(wd, "/lab/x/", "http://127.0.0.1:3001")
    assert ide.proc is None and ide.secret_dir is None

