"""리뷰 1차 — 백오프 넘침, 프록시, 줄바꿈 꼬리, 재등록 실패, 스트림 상한, 자동 머리글, cfg 비우기, 4000 반복."""

from __future__ import annotations

import asyncio
import json

import pytest

from axlab.client import protocol as p
from axlab.client import register
from axlab.client import tunnel as tunnel_mod
from axlab.client.config import ClientConfig
from axlab.client.localproxy import StaticIde
from axlab.client.tunnel import TunnelClient

from .conftest import register_device
from .test_relay import client_for, http_get, make_cfg, running


def test_backoff_exponent_capped():
    c = TunnelClient(ClientConfig("http://x", "d", "d", "t"), StaticIde(), jitter=0)
    assert c._delay(2000) == 30  # 밤새 실패해도 OverflowError 로 죽지 않는다
    assert c._delay(10**6) == 30


async def test_tunnel_connect_disables_proxy(server, ide, monkeypatch):
    seen = {}
    base = tunnel_mod._NoRedirectConnect

    class Spy(base):
        def __init__(self, *a, **kw):
            seen.update(kw)
            super().__init__(*a, **kw)

    monkeypatch.setattr(tunnel_mod, "_NoRedirectConnect", Spy)
    client, _ = client_for(server, ide)
    async with running(client):
        await server.next_conn()
    assert "proxy" in seen and seen["proxy"] is None


@pytest.mark.parametrize(
    "text",
    [
        '{"t":"req","id":1,"method":"GET","path":"/a\\n","headers":{}}',
        '{"t":"req","id":1,"method":"GET\\n","path":"/a","headers":{}}',
        '{"t":"res","id":1,"status":200,"headers":{"x\\n":"v"}}',
        '{"t":"res","id":1,"status":200,"headers":{"x":"v\\n"}}',
    ],
)
def test_trailing_newline_rejected(text):
    with pytest.raises(p.ProtocolError):
        p.decode_control(text)


def test_valid_header_and_pair_path_reject_trailing_newline():
    assert not p.valid_header("x\n", "v")
    assert not p.valid_header("x", "v\n")
    with pytest.raises(register.ServerError):
        register.pair_url("http://s", "/pair?code=ABCD2345\n")


async def test_reregister_failure_retries_instead_of_crashing(server, ide):
    dev = register_device(server, paired=False)
    dev.revoked = True
    calls = []

    async def reregister():
        calls.append(1)
        if len(calls) == 1:
            raise register.ServerError(429, "Too many registrations")
        return make_cfg(server, register_device(server))

    client, _ = client_for(server, ide, dev=dev, reregister=reregister)
    async with running(client) as task:
        conn = await server.next_conn()
        assert conn.device.token == client.cfg.token != dev.token
        assert not task.done() and calls == [1, 1]


async def test_stream_caps(server, ide, monkeypatch):
    from axlab.client import mux

    monkeypatch.setattr(mux, "MAX_STREAMS", 2)
    monkeypatch.setattr(mux, "MAX_WS_STREAMS", 1)
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        for sid in (1, 3):  # credit 없이 멈춰 있는 큰 응답 2개 = 상한
            await conn.send({"t": "req", "id": sid, "method": "GET", "path": "/lab/x/huge", "headers": {}})
            await conn.send({"t": "end", "id": sid})
        await asyncio.sleep(0.2)
        await conn.send({"t": "req", "id": 5, "method": "GET", "path": "/lab/x/hello", "headers": {}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 5)
        assert res["status"] == 503
        end = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "end" and f["id"] == 5)
        assert end == {"t": "end", "id": 5}
        await conn.send({"t": "err", "id": 3, "msg": "aborted"})
        await asyncio.sleep(0.1)
        await conn.send({"t": "ws-open", "id": 7, "path": "/lab/x/ws", "headers": {}})
        await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 7)
        await conn.send({"t": "ws-open", "id": 9, "path": "/lab/x/ws", "headers": {}})
        res = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "res" and f["id"] == 9)
        assert res == {"t": "res", "id": 9, "status": 503, "headers": {}}


async def test_no_invented_accept_headers(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        res, body = await http_get(conn, 1, "/lab/x/hdrs")
        seen = json.loads(body)
        assert "accept-encoding" not in seen and "accept" not in seen  # 브라우저가 안 보낸 인코딩을 지어내지 않는다
        res, body = await http_get(conn, 3, "/lab/x/hdrs", {"accept-encoding": "gzip", "accept": "text/html"})
        seen = json.loads(body)
        assert seen["accept-encoding"] == "gzip" and seen["accept"] == "text/html"


async def test_disconnect_clears_provider_config(server, ide):
    client, _ = client_for(server, ide)
    async with running(client):
        conn = await server.next_conn()
        for _ in range(50):
            if client.ide.config:
                break
            await asyncio.sleep(0.01)
        assert client.ide.config["labOrigin"]
        server.cfg = None
        await conn.ws.close(code=1011)
        await server.next_conn()
        await asyncio.sleep(0.05)
        assert client.ide.config is None  # 지난 연결의 labOrigin 을 들고 있지 않는다


async def test_repeated_replaced_stops(server, ide, caplog):
    client, _ = client_for(server, ide, stable_secs=0)
    task = asyncio.create_task(client.run())
    for _ in range(tunnel_mod.MAX_REPLACED_STREAK):
        conn = await server.next_conn()
        await conn.ws.close(code=p.CLOSE.replaced)
    assert await asyncio.wait_for(task, 5) == "replaced"
    assert "다른 PC" in caplog.text


async def test_replaced_streak_resets_after_other_close(server, ide):
    client, _ = client_for(server, ide, stable_secs=0)
    async with running(client) as task:
        for i in range(tunnel_mod.MAX_REPLACED_STREAK * 2):
            conn = await server.next_conn()
            await conn.ws.close(code=p.CLOSE.replaced if i % 3 else 1011)
        await server.next_conn()
        assert not task.done()
