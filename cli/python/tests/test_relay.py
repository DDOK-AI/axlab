"""터널 + 로컬 프록시: HTTP·WS 중계, 흐름 제어, 닫힘 코드·재연결, cfg·seat, 자원 보고."""

from __future__ import annotations

import asyncio
import gzip
import logging
from contextlib import asynccontextmanager

import psutil
import pytest

from axlab.client import localproxy
from axlab.client import protocol as p
from axlab.client.config import ClientConfig
from axlab.client.localproxy import StaticIde
from axlab.client.tunnel import TunnelClient

from .conftest import BIG, register_device


SEAT = {"userId": "u1", "courseId": "c1", "userSlug": "u-0123456789abcdef", "courseSlug": "c-0123456789abcdef"}


def make_cfg(server, dev) -> ClientConfig:
    return ClientConfig(server=server.url, device_id=dev.id, lab_id=dev.id, token=dev.token, paired=dev.paired)


async def no_stats(_status: str) -> dict:
    return {"cpu": 1, "ide": _status}


@asynccontextmanager
async def running(client: TunnelClient):
    task = asyncio.create_task(client.run())
    try:
        yield task
    finally:
        client.stop()
        try:
            await asyncio.wait_for(task, 5)
        except Exception:
            task.cancel()


def client_for(server, ide=None, dev=None, **kw) -> tuple[TunnelClient, object]:
    dev = dev or register_device(server, paired=True)
    kw.setdefault("backoff_min", 0.01)
    kw.setdefault("backoff_max", 0.05)
    kw.setdefault("jitter", 0)
    kw.setdefault("sampler", no_stats)
    kw.setdefault("stats_interval", 60)
    provider = StaticIde(ide.port if ide else None, {"Authorization": "token ide-secret"})
    return TunnelClient(make_cfg(server, dev), provider, **kw), dev


async def http_get(conn, sid: int, path: str, headers=None, credit: bool = True):
    """req → (res, body). credit=True 면 받은 만큼 바로 credit."""
    await conn.send({"t": "req", "id": sid, "method": "GET", "path": path, "headers": headers or {}})
    await conn.send({"t": "end", "id": sid})
    res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == sid)
    body = b""
    while True:
        f = await conn.recv()
        if isinstance(f, tuple):
            assert f[0] == sid
            assert len(f[1]) <= p.CHUNK_BYTES
            body += f[1]
            if credit and f[1]:
                await conn.send({"t": "credit", "id": sid, "bytes": len(f[1])})
        elif f.get("t") == "end" and f["id"] == sid:
            return res, body
        elif f.get("t") in ("stats", "credit"):
            continue
        else:
            raise AssertionError(f)


# ── 연결·인증 ─────────────────────────────────────────────────────────────


async def test_token_only_in_authorization_header(server, ide):
    client, dev = client_for(server, ide)
    async with running(client):
        await server.next_conn()
        req = server.upgrades[-1]
        assert req.headers["Authorization"] == f"Bearer {dev.token}"
        assert dev.token not in str(req.rel_url)
        assert req.query_string == ""


async def test_http_relay_with_ide_auth_injection_and_cache_headers(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        res, body = await http_get(conn, 1, "/lab/x/hello", {"authorization": "Bearer browser-should-not-win", "if-none-match": '"v0"'})
        assert res["status"] == 200 and body == b"hello"
        assert res["headers"]["etag"] == '"v1"'
        assert res["headers"]["cache-control"] == "public, max-age=600"
        assert "_xsrf=abc" in res["headers"]["set-cookie"]
        assert ide.seen_auth[-1] == "token ide-secret"  # IDE 토큰은 client 가 붙인다
        for k in res["headers"]:
            assert k not in ("connection", "keep-alive", "transfer-encoding")


async def test_redirects_not_followed_and_gzip_passed_through(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        res, body = await http_get(conn, 1, "/lab/x/redirect")
        assert res["status"] == 302 and res["headers"]["location"] == "/lab/x/hello"
        res, body = await http_get(conn, 3, "/lab/x/gz", {"accept-encoding": "gzip"})
        assert res["headers"]["content-encoding"] == "gzip"
        assert gzip.decompress(body) == b"z" * 1000  # 다시 풀거나 압축하지 않고 그대로


async def test_path_passed_verbatim(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        res, body = await http_get(conn, 1, "/lab/x/path/a%2Fb/../c?q=%20")
        assert b'"raw": "/lab/x/path/a%2Fb/../c?q=%20"' in body


async def test_ide_not_running_is_503(server):
    client, _ = client_for(server, None)
    async with running(client):
        conn = await server.next_conn()
        res, body = await http_get(conn, 1, "/lab/x/hello")
        assert res["status"] == 503
        # 실습 칸이 IDE 가 뜨기 전에 열려도 저절로 다시 열리게(3초 새로 고침)
        assert res["headers"]["retry-after"] == "3" and res["headers"]["content-type"].startswith("text/html")
        assert b'http-equiv="refresh" content="3"' in body
        await conn.send({"t": "ws-open", "id": 2, "path": "/lab/x/ws", "headers": {}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        assert res == {"t": "res", "id": 2, "status": 503, "headers": {}}


# ── 흐름 제어 ──────────────────────────────────────────────────────────────


async def test_response_respects_stream_window_and_backpressures_ide(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "req", "id": 1, "method": "GET", "path": "/lab/x/big", "headers": {}})
        await conn.send({"t": "end", "id": 1})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        got = 0
        while got < p.STREAM_WINDOW:
            f = await conn.recv()
            if isinstance(f, tuple):
                got += len(f[1])
        await asyncio.sleep(0.3)
        assert [f for f in conn.pending() if isinstance(f, tuple)] == []  # 창 0 → 멈춤
        assert got == p.STREAM_WINDOW
        await conn.send({"t": "credit", "id": 1, "bytes": 65536})
        f = await conn.recv_until(lambda f: isinstance(f, tuple))
        assert len(f[1]) == 65536
        await asyncio.sleep(0.2)
        assert [f for f in conn.pending() if isinstance(f, tuple)] == []
        # 나머지를 credit 하며 끝까지
        body = BIG[: p.STREAM_WINDOW + 65536]
        await conn.send({"t": "credit", "id": 1, "bytes": p.STREAM_WINDOW})
        while True:
            f = await conn.recv()
            if isinstance(f, tuple):
                body += f[1]
                await conn.send({"t": "credit", "id": 1, "bytes": len(f[1])})
            elif f.get("t") == "end":
                break
        assert body == BIG


async def test_slow_browser_backpressures_ide(server, ide):
    # credit 이 없으면 client 는 IDE 응답을 더 읽지 않는다 — 64MB 를 쓰려는 IDE 가 소켓 버퍼만큼만 앞서간다
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "req", "id": 1, "method": "GET", "path": "/lab/x/huge", "headers": {}})
        await conn.send({"t": "end", "id": 1})
        await conn.recv_until(lambda f: isinstance(f, tuple))  # IDE 가 보내기 시작한 뒤에 잰다
        await asyncio.sleep(0.5)
        progress = ide.stream_progress
        await asyncio.sleep(0.3)
        assert ide.stream_progress == progress < 16 * 1024 * 1024


async def test_connection_inflight_cap(server, ide, monkeypatch):
    # 연결 전체 한도를 작게 해서: 스트림 4개 × 창 256KB 라도 credit 없이 받는 합계는 한도 이하
    from axlab.client import mux

    monkeypatch.setattr(mux, "MAX_CONN_INFLIGHT", 300 * 1024)
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        for sid in (1, 3, 5, 7):
            await conn.send({"t": "req", "id": sid, "method": "GET", "path": "/lab/x/big", "headers": {}})
            await conn.send({"t": "end", "id": sid})
        first = await conn.recv_until(lambda f: isinstance(f, tuple))  # 느린 기기에서도 첫 데이터가 온 뒤에 잰다
        await asyncio.sleep(0.6)
        frames = [first, *conn.pending()]
        total = sum(len(f[1]) for f in frames if isinstance(f, tuple))
        assert 0 < total <= 300 * 1024
        assert client.connects == 1


async def test_upload_body_streams_to_ide_and_credits_back(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        body = BIG[:300_000]
        await conn.send({"t": "req", "id": 1, "method": "POST", "path": "/lab/x/echo", "headers": {"content-length": str(len(body)), "content-type": "application/octet-stream"}})
        window, credited = p.STREAM_WINDOW, 0
        off = 0
        frames = []
        while off < len(body):
            while window <= 0:
                f = await conn.recv()
                frames.append(f)
                if isinstance(f, dict) and f.get("t") == "credit":
                    window += f["bytes"]
                    credited += f["bytes"]
            chunk = body[off : off + p.CHUNK_BYTES]
            await conn.send_data(1, chunk)
            window -= len(chunk)
            off += len(chunk)
        await conn.send({"t": "end", "id": 1})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res", keep=frames)
        assert res["headers"]["x-len"] == str(len(body))
        assert credited > 0  # 창을 넘는 업로드는 credit 이 있어야 끝난다
        assert ide.seen_auth[-1] == "token ide-secret"


async def test_server_exceeding_window_closes_tunnel_1002_and_reconnects(server, ide, monkeypatch):
    # IDE 가 바디를 받아 가지 않는 상황을 앱 단에서 만든다(바디 생성기가 첫 조각에서 멈춤). 소켓으로 흉내 내면
    # 운영체제 루프백 버퍼(Linux 는 수 MB, Windows 도 수백 KB)가 삼켜 OS 마다 결과가 달라진다.
    async def stuck_body(self, link, s):
        await asyncio.Event().wait()
        yield b""

    monkeypatch.setattr(localproxy.LocalProxy, "_body", stuck_body)
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "req", "id": 1, "method": "POST", "path": "/lab/x/echo", "headers": {"content-length": "999999999"}})
        # credit 없이 창(256KB)+조각 을 넘게 보낸다 — client 가 1002 로 닫으면 멈춘다
        for _ in range(16):
            if conn.closed.is_set():
                break
            try:
                await conn.send_data(1, b"x" * p.CHUNK_BYTES)
            except Exception:  # 이미 닫힘
                break
            await asyncio.sleep(0.02)  # 가짜 server 가 client 의 닫기 프레임을 읽고 답할 틈(안 주면 닫기 인사가 close_timeout 까지 늘어진다)
        await asyncio.wait_for(conn.closed.wait(), 5)
        assert conn.ws.close_code == p.CLOSE.protocolError
        await server.next_conn()


async def test_malformed_frame_closes_1002(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.ws.send_str('{"t":"credit","id":1,"bytes":1.0}')
        await asyncio.wait_for(conn.closed.wait(), 5)
        assert conn.ws.close_code == p.CLOSE.protocolError
        await server.next_conn()


async def test_idle_http_stream_is_cleaned_up(server, ide):
    client, _ = client_for(server, ide, request_idle=0.2)
    async with running(client):
        conn = await server.next_conn()
        # 바디가 오지 않는 업로드 — 조용해지면 client 가 err timeout 으로 정리
        await conn.send({"t": "req", "id": 9, "method": "POST", "path": "/lab/x/echo", "headers": {"content-length": "10"}})
        f = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "err")
        assert f == {"t": "err", "id": 9, "msg": "timeout"}


async def test_server_err_cancels_stream(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "req", "id": 1, "method": "GET", "path": "/lab/x/big", "headers": {}})
        await conn.send({"t": "end", "id": 1})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        await conn.send({"t": "err", "id": 1, "msg": "aborted"})
        await asyncio.sleep(0.2)
        assert 1 not in client_links(client)


def client_links(client):
    # 테스트용: 지금 연결의 스트림 id
    for t in asyncio.all_tasks():
        coro = t.get_coro()
        if getattr(coro, "__qualname__", "").endswith("Link.serve"):
            return set(coro.cr_frame.f_locals["self"].streams)
    return set()


# ── WebSocket ─────────────────────────────────────────────────────────────


async def test_ws_relay_text_binary_and_policy_close_keeps_tunnel(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "ws-open", "id": 7, "path": "/lab/x/ws", "headers": {"sec-websocket-protocol": "v1.kernel.websocket.jupyter.org"}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        assert res == {"t": "res", "id": 7, "status": 101, "headers": {"sec-websocket-protocol": "v1.kernel.websocket.jupyter.org"}}
        assert ide.seen_auth[-1] == "token ide-secret"
        # 텍스트: ws-msg binary:false + 바이너리 프레임
        await conn.send({"t": "ws-msg", "id": 7, "binary": False})
        await conn.send_data(7, "안녕".encode())
        f1 = await conn.recv_until(lambda f: not (isinstance(f, dict) and f.get("t") in ("stats", "credit")))
        f2 = await conn.recv()
        assert f1 == {"t": "ws-msg", "id": 7, "binary": False}
        assert f2 == (7, "echo:안녕".encode())
        # 바이너리
        await conn.send_data(7, b"\x01\x02")
        f = await conn.recv_until(lambda f: isinstance(f, tuple))
        assert f == (7, b"echo:\x01\x02")
        # 1008: 그 브라우저 스트림만 닫힌다 — 터널은 그대로
        await conn.send({"t": "ws-close", "id": 7, "code": p.CLOSE.policy})
        for _ in range(50):
            if ide.ws_closed_codes:
                break
            await asyncio.sleep(0.02)
        assert ide.ws_closed_codes == [p.CLOSE.policy]
        res, body = await http_get(conn, 9, "/lab/x/hello")
        assert body == b"hello"
        assert client.connects == 1 and not conn.closed.is_set()


async def test_ws_message_larger_than_frame_is_split_and_joined(server, ide):
    # 1MB 넘는 노트북 출력·VS Code 확장 호스트 시작 메시지 — 예전에는 1009 로 끊겼다(현장 시험 2026-12-29)
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "ws-open", "id": 7, "path": "/lab/x/ws", "headers": {}})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        text = "a" + "가나다" * 300_000
        parts = p.ws_parts(text.encode(), True)
        assert len(parts) > 1 and all(x.decode() for x in parts)
        window = p.STREAM_WINDOW
        for i, part in enumerate(parts):
            while window <= 0:
                window += (await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "credit"))["bytes"]
            await conn.send({"t": "ws-msg", "id": 7, "binary": False, **({"more": True} if i < len(parts) - 1 else {})})
            await conn.send_data(7, part)
            window -= len(part)
        got, more = b"", True
        while more:
            head = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "ws-msg")
            assert head["binary"] is False
            more = head.get("more", False)
            sid, body = await conn.recv_until(lambda f: isinstance(f, tuple))
            body.decode()  # 조각마다 올바른 UTF-8
            got += body
            await conn.send({"t": "credit", "id": sid, "bytes": len(body)})
        assert got.decode() == "echo:" + text
        assert client.connects == 1 and not conn.closed.is_set()


async def test_ws_local_close_sends_ws_close(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "ws-open", "id": 3, "path": "/lab/x/nope-ws", "headers": {}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        assert res["status"] == 404  # 로컬이 거절한 상태 그대로


async def test_ws_window_respected(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "ws-open", "id": 7, "path": "/lab/x/ws", "headers": {}})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        msg = b"m" * 100_000
        for _ in range(6):  # 에코 600KB — credit 없이 받는 양은 창 + 메시지 하나 이하
            await conn.send_data(7, msg)
        await asyncio.sleep(0.5)
        got = sum(len(f[1]) for f in conn.pending() if isinstance(f, tuple))
        assert p.STREAM_WINDOW <= got < p.STREAM_WINDOW + 110_000


# ── 닫힘 코드·재연결 ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("code", [1001, 1002, 1009, 1011, 4000])
async def test_reconnects_after_close(server, ide, code):
    client, _ = client_for(server, ide)
    async with running(client) as task:
        conn = await server.next_conn()
        await conn.ws.close(code=code, message=b"bye")
        conn2 = await server.next_conn()
        assert conn2 is not conn and not task.done()
        res, body = await http_get(conn2, 1, "/lab/x/hello")
        assert body == b"hello"


async def test_reconnects_after_server_restart(ide):
    # server 가 아예 사라졌다 다시 뜬다(같은 포트) — Wi-Fi 끊김·서버 재시작
    from aiohttp import web

    from .conftest import FakeServer

    s = FakeServer()
    runner = web.AppRunner(s.app(), handle_signals=False, shutdown_timeout=0.1)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    s.url = f"http://127.0.0.1:{port}"
    client, dev = client_for(s, ide)
    async with running(client):
        await s.next_conn()
        await runner.cleanup()
        await asyncio.sleep(0.2)
        runner = web.AppRunner(s.app(), handle_signals=False, shutdown_timeout=0.1)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", port).start()
        conn = await s.next_conn(timeout=5)
        res, body = await http_get(conn, 1, "/lab/x/hello")
        assert body == b"hello"
    await runner.cleanup()


async def test_revoked_4001_stops(server, ide):
    client, _ = client_for(server, ide)
    task = asyncio.create_task(client.run())
    conn = await server.next_conn()
    await conn.ws.close(code=p.CLOSE.revoked, message=b"revoked")
    assert await asyncio.wait_for(task, 5) == "revoked"
    assert server.conns.empty() and len(server.upgrades) == 1


async def test_401_on_upgrade_for_paired_device_stops(server, ide):
    dev = register_device(server, paired=True)
    dev.revoked = True
    client, _ = client_for(server, ide, dev=dev)
    assert await asyncio.wait_for(client.run(), 5) == "revoked"
    assert len(server.upgrades) == 1


async def test_401_for_never_paired_device_keeps_reregistering_with_backoff(server, ide):
    # 한 번도 앉지 않은 채 오래 둔 PC(강사가 일찍 켜 둠)·미페어 총수 한도로 여러 번 밀려남 — 멈추지 않고 백오프 뒤 다시 등록한다
    dev = register_device(server, paired=False)
    dev.revoked = True  # server 의 1시간 정리로 지워짐
    times = []
    loop = asyncio.get_running_loop()

    async def reregister():
        times.append(loop.time())
        return make_cfg(server, register_device(server, paired=False))

    client, _ = client_for(server, ide, dev=dev, reregister=reregister, backoff_min=0.1, backoff_max=1)
    async with running(client) as task:
        conn = await server.next_conn()
        assert conn.device.token == client.cfg.token != dev.token
        conn.device.revoked = True
        await conn.ws.close(code=1011)
        conn2 = await server.next_conn()
        assert conn2.device.token == client.cfg.token != conn.device.token
        assert not task.done() and len(times) == 2
        assert times[1] - times[0] >= 0.08  # 바로 다시 등록하지 않는다(백오프)


async def test_revoked_4001_for_never_paired_still_stops(server, ide):
    dev = register_device(server, paired=False)
    calls = []

    async def reregister():
        calls.append(1)
        return make_cfg(server, register_device(server))

    client, _ = client_for(server, ide, dev=dev, reregister=reregister)
    task = asyncio.create_task(client.run())
    conn = await server.next_conn()
    await conn.ws.close(code=p.CLOSE.revoked, message=b"revoked")
    assert await asyncio.wait_for(task, 5) == "revoked"
    assert calls == []


async def test_expired_4001_for_never_paired_reregisters(server, ide):
    dev = register_device(server, paired=False)
    new_cfgs = []

    async def reregister():
        new = register_device(server)
        new_cfgs.append(new)
        return make_cfg(server, new)

    client, _ = client_for(server, ide, dev=dev, reregister=reregister)
    async with running(client):
        conn = await server.next_conn()
        dev.revoked = True
        await conn.ws.close(code=p.CLOSE.revoked, message=b"expired")
        conn2 = await server.next_conn()
        assert conn2.device is new_cfgs[0]


async def test_backoff_grows_and_caps():
    c = TunnelClient(ClientConfig("http://x", "d", "d", "t"), StaticIde(), jitter=0)
    assert [c._delay(i) for i in range(7)] == [1, 2, 4, 8, 16, 30, 30]
    c2 = TunnelClient(ClientConfig("http://x", "d", "d", "t"), StaticIde(), jitter=0.2)
    for i in range(7):
        assert 0.8 * min(30, 2**i) <= c2._delay(i) <= 1.2 * min(30, 2**i)


async def test_replaced_streak_keeps_backing_off(server, ide):
    client, _ = client_for(server, ide, backoff_min=0.05, backoff_max=10, stable_secs=0)
    async with running(client):
        times = []
        loop = asyncio.get_running_loop()
        for _ in range(4):
            conn = await server.next_conn()
            times.append(loop.time())
            await conn.ws.close(code=p.CLOSE.replaced)
        gaps = [b - a for a, b in zip(times, times[1:], strict=False)]
        assert gaps[2] > gaps[0] * 2  # 4000 이 이어지면 간격이 커진다(1초부터 다시 세지 않음)


# ── cfg·seat ─────────────────────────────────────────────────────────────


async def test_cfg_latest_wins_null_ok_and_reset_on_reconnect(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        for _ in range(50):
            if client.lab_config:
                break
            await asyncio.sleep(0.01)
        assert client.lab_config["labOrigin"] == "http://127.0.0.1:3001"
        await conn.send({"t": "cfg", "labOrigin": "http://127.0.0.1:3002", "ide": "jupyter", "protocol": 3})
        await conn.send({"t": "cfg", "labOrigin": None, "ide": None, "protocol": 3})
        await asyncio.sleep(0.1)
        assert client.lab_config == {"labOrigin": None, "ide": None, "protocol": 3}
        assert client.ide.config == client.lab_config
        res, body = await http_get(conn, 1, "/lab/x/hello")  # labOrigin 이 없어도 죽지 않는다
        assert body == b"hello"
        server.cfg = None  # 다음 연결은 cfg 를 늦게 보낸다
        await conn.ws.close(code=1011)
        conn2 = await server.next_conn()
        await asyncio.sleep(0.05)
        assert client.lab_config is None  # 지난 연결의 값을 쓰지 않는다
        await conn2.send({"t": "cfg", "labOrigin": "http://127.0.0.1:3005", "ide": None, "protocol": 3})
        await asyncio.sleep(0.05)
        assert client.lab_config["labOrigin"] == "http://127.0.0.1:3005"


async def test_course_frame_and_unknown_server_frames_do_not_drop_tunnel(server, ide, caplog):
    """규약 2: course 는 받고(적용은 Task 8), 모르는 server→client 종류는 끊지 않고 버린다(로그는 연결마다 종류당 한 번). 깨진 프레임은 여전히 1002."""
    caplog.set_level(logging.DEBUG, logger="axlab.client")
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await conn.send({"t": "course", "env": {"K": "v"}, "materials": None, "practice": {"preset": "base", "packages": ["ipykernel==7.4.0"]}})
        await conn.send({"t": "course", "env": None, "materials": None, "practice": None})
        for _ in range(3):
            await conn.send({"t": "from-the-future", "x": 1})
        await conn.ws.send_str('{"t":"another-new-kind"}')
        res, body = await http_get(conn, 1, "/lab/x/hello")
        assert body == b"hello"
        assert client.connects == 1
        unknown = [r.getMessage() for r in caplog.records if "unknown server frame" in r.getMessage()]
        assert len(unknown) == 2 and any("from-the-future" in m for m in unknown) and any("another-new-kind" in m for m in unknown)
        assert not any("'K'" in r.getMessage() or "'v'" in r.getMessage() for r in caplog.records)
        await conn.ws.send_str('{"t":"course","env":[]}')  # 아는 종류의 형식 위반은 끊는다
        await asyncio.wait_for(conn.closed.wait(), 5)
        assert conn.ws.close_code == p.CLOSE.protocolError


async def test_cfg_protocol_mismatch_stops(server, ide):
    client, _ = client_for(server, ide)
    task = asyncio.create_task(client.run())
    conn = await server.next_conn()
    await conn.send({"t": "cfg", "labOrigin": None, "ide": None, "protocol": p.PROTOCOL_VERSION + 1})
    assert await asyncio.wait_for(task, 5) == "protocol"


async def test_seat_marks_paired_and_unseat_triggers_new_pair(server, ide):
    dev = register_device(server, paired=False)
    paired, unseated = [], []

    async def on_unseated():
        unseated.append(1)

    client, _ = client_for(server, ide, dev=dev, on_paired=lambda c: paired.append(c.paired), on_unseated=on_unseated)
    async with running(client):
        conn = await server.next_conn()
        seat = {"userId": "u1", "courseId": "c1", "userSlug": "u-1", "courseSlug": "c-1"}
        await conn.send({"t": "seat", "seat": seat})
        await asyncio.sleep(0.1)
        assert client.cfg.paired and paired == [True] and client.ide.seat == seat
        await conn.send({"t": "seat", "seat": None})
        await asyncio.sleep(0.1)
        assert unseated == [1] and client.ide.seat is None


# ── 자원 보고 ─────────────────────────────────────────────────────────────


async def test_stats_only_on_change(server, ide):
    values = iter([{"cpu": 5, "ide": "running"}, {"cpu": 5, "ide": "running"}, {"cpu": 9, "ide": "running"}] + [{"cpu": 9, "ide": "running"}] * 100)

    async def sampler(_s):
        return next(values)

    server.seat = SEAT
    client, _ = client_for(server, ide, sampler=sampler, stats_interval=0.05, stats_min_interval=0)
    async with running(client):
        conn = await server.next_conn()
        await asyncio.sleep(0.4)
        stats = [f for f in conn.pending() if isinstance(f, dict) and f.get("t") == "stats"]
        assert stats == [{"t": "stats", "cpu": 5, "ide": "running"}, {"t": "stats", "cpu": 9, "ide": "running"}]


async def test_stats_only_while_seated(server, ide):
    # 앉지 않은 자리의 stats 는 server 가 버린다 — 보내지 않는다. 앉으면 바로 첫 보고.
    client, _ = client_for(server, ide, stats_interval=0.05, stats_min_interval=0)
    async with running(client):
        conn = await server.next_conn()
        await asyncio.sleep(0.2)
        assert not [f for f in conn.pending() if isinstance(f, dict) and f.get("t") == "stats"]
        await conn.send({"t": "seat", "seat": SEAT})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "stats")


async def test_stats_respect_min_interval(server, ide):
    n = 0

    async def sampler(_s):
        nonlocal n
        n += 1
        return {"cpu": n, "ide": "running"}

    server.seat = SEAT
    client, _ = client_for(server, ide, sampler=sampler, stats_interval=0.02)  # 기본 최소 간격(STATS_MIN_INTERVAL_MS)
    async with running(client):
        conn = await server.next_conn()
        await asyncio.sleep(0.3)
        assert len([f for f in conn.pending() if isinstance(f, dict) and f.get("t") == "stats"]) == 1


async def test_stats_sent_right_away_when_course_state_changes(server, ide):
    # 과정 상태(설치 중·준비됨)가 바뀌면 30초 주기를 기다리지 않고 바로 보고 — 짧은 설치도 대시보드에 '설치 중'(QA 2026-11-02)
    state = {"practice": {"state": "installing"}}

    async def sampler(_s):
        return {"cpu": 1, "ide": "running", **state}

    server.seat = SEAT
    provider = StaticIde(ide.port, {"Authorization": "token ide-secret"})
    provider.report_listener = None  # SeatIde 처럼 듣는 칸이 있는 IDE
    dev = register_device(server, paired=True)
    client = TunnelClient(make_cfg(server, dev), provider, backoff_min=0.01, backoff_max=0.05, jitter=0, sampler=sampler, stats_interval=60, stats_min_interval=0)
    assert provider.report_listener == client.wake_stats
    async with running(client):
        conn = await server.next_conn()
        first = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "stats")
        assert first["practice"] == {"state": "installing"}
        state["practice"] = {"state": "ready"}
        provider.report_listener()
        nxt = await asyncio.wait_for(conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "stats"), 2)
        assert nxt["practice"] == {"state": "ready"}


async def test_oversized_stats_not_sent(server, ide):
    async def sampler(_s):
        return {"cpu": 1, "ide": "running", "junk": "x" * p.MAX_STATS_BYTES}

    server.seat = SEAT
    client, _ = client_for(server, ide, sampler=sampler, stats_interval=0.05, stats_min_interval=0)
    async with running(client):
        conn = await server.next_conn()
        await asyncio.sleep(0.2)
        assert not [f for f in conn.pending() if isinstance(f, dict) and f.get("t") == "stats"]
        res, _ = await http_get(conn, 1, "/lab/x/hello")  # 터널은 그대로
        assert res["status"] == 200


async def test_oversized_response_headers_become_502(server, ide):
    # 머리글이 제어 프레임 한도(MAX_CONTROL_BYTES)를 넘으면 server 가 터널을 1009 로 닫는다 — 보내기 전에 502 로 바꾼다
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        res, body = await http_get(conn, 1, "/lab/x/fat")
        assert res["status"] == 502
        res, _ = await http_get(conn, 3, "/lab/x/hello")
        assert res["status"] == 200


def test_sample_caps_gpu_list(monkeypatch):
    from axlab.client import stats

    async def many():
        return [{"util": 1, "memUsedMb": 1, "memTotalMb": 2}] * 64

    monkeypatch.setattr(stats, "gpu_stats", many)
    s = asyncio.run(stats.sample("running"))
    assert len(s["gpu"]) == stats.MAX_GPUS
    assert len(p.encode_control({"t": "stats", **s}).encode()) <= p.MAX_STATS_BYTES


# ── 루프백만 ──────────────────────────────────────────────────────────────


async def test_client_never_listens(server, ide):
    me = psutil.Process()
    before = {c.laddr.port for c in me.net_connections("inet") if c.status == psutil.CONN_LISTEN}
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await http_get(conn, 1, "/lab/x/hello")
        await conn.send({"t": "ws-open", "id": 3, "path": "/lab/x/ws", "headers": {}})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res")
        after = {c.laddr.port for c in me.net_connections("inet") if c.status == psutil.CONN_LISTEN}
        assert after == before  # 테스트용 가짜 server·IDE 말고는 새로 연 포트가 없다
        local = [c for c in me.net_connections("inet") if c.raddr and c.raddr.port == ide.port]
        assert local and all(c.raddr.ip == "127.0.0.1" for c in local)


async def test_token_never_logged(server, ide, caplog):
    from axlab.client.cli import setup_logging

    setup_logging(verbose=True)
    caplog.set_level(logging.DEBUG)
    client, dev = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        await http_get(conn, 1, "/lab/x/hello")
        await conn.ws.close(code=1011)
        await server.next_conn()
    assert dev.token not in caplog.text
    logging.getLogger().setLevel(logging.WARNING)


async def test_tunnel_redirect_not_followed(server, ide):
    # 다른 호스트로의 리다이렉트를 따라가면 Authorization 머리글(토큰)이 그리로 간다 — 따라가지 않는다
    from aiohttp import web

    from .conftest import FakeServer

    evil = FakeServer()
    runner = web.AppRunner(evil.app(), handle_signals=False, shutdown_timeout=0.1)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    evil_port = site._server.sockets[0].getsockname()[1]
    server.redirect_tunnel_to = f"ws://localhost:{evil_port}/tunnel"
    client, _ = client_for(server, ide)
    async with running(client) as task:
        for _ in range(100):
            if len(server.upgrades) >= 3:
                break
            await asyncio.sleep(0.02)
        assert evil.upgrades == []  # 리다이렉트 대상에는 가지 않는다
        assert len(server.upgrades) >= 3 and not task.done()  # 재시도는 계속
    await runner.cleanup()


def test_response_headers_filter():
    from multidict import CIMultiDict

    from axlab.client.localproxy import response_headers

    h = CIMultiDict([("Content-Type", "text/html"), ("Set-Cookie", "a=1"), ("Set-Cookie", "b=2"), ("Connection", "x-hop"), ("X-Hop", "1"), ("Transfer-Encoding", "chunked"), ("X-Evil", "a\x01b"), ("ETag", '"e"')])
    assert response_headers(h) == {"content-type": "text/html", "set-cookie": ["a=1", "b=2"], "etag": '"e"'}


@pytest.mark.parametrize("code,want", [(None, 1000), (1000, 1000), (1005, 1000), (1006, 1000), (1008, 1008), (1015, 1011), (2000, 1011), (4001, 4001), (5000, 1011)])
def test_sendable_close(code, want):
    from axlab.client.localproxy import sendable_close

    assert sendable_close(code) == want


def test_stats_helpers():
    from axlab.client import stats

    assert stats.parse_nvidia_smi("35, 1024, 8192\n0, 1, 2\n") == [{"util": 35, "memUsedMb": 1024, "memTotalMb": 8192}, {"util": 0, "memUsedMb": 1, "memTotalMb": 2}]
    assert stats.parse_nvidia_smi("garbage") is None
    s = stats.system_stats()
    assert {"cpu", "memPct", "diskPct", "memTotalMb"} <= s.keys()
    assert stats.changed(None, s)
    assert not stats.changed(s, {**s, "memUsedMb": s["memUsedMb"] + 3})  # 작은 출렁임 무시
    assert stats.changed(s, {**s, "cpu": s["cpu"] + 7})


async def test_stats_sample_includes_ide_status():
    from axlab.client import stats

    s = await stats.sample("running")
    assert s["ide"] == "running" and "cpu" in s
