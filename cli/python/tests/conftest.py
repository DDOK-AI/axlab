"""가짜 server(/api/* + /tunnel)와 가짜 로컬 IDE — 실제 소켓으로 client 를 끝까지 돌린다."""

from __future__ import annotations

import asyncio
import gzip
import json
import secrets
from dataclasses import dataclass, field
from typing import Any, Optional

import aiohttp
import pytest
from aiohttp import web

from axlab.client import protocol as p


@dataclass
class Device:
    id: str
    token: str
    paired: bool = False
    revoked: bool = False


@dataclass
class Conn:
    """server 쪽에서 본 터널 연결 하나"""

    ws: web.WebSocketResponse
    device: Device
    request: web.Request
    inbox: asyncio.Queue = field(default_factory=asyncio.Queue)
    closed: asyncio.Event = field(default_factory=asyncio.Event)

    async def send(self, frame: dict[str, Any]) -> None:
        await self.ws.send_str(p.encode_control(frame))

    async def send_data(self, sid: int, payload: bytes) -> None:
        await self.ws.send_bytes(p.encode_data(sid, payload))

    async def recv(self, timeout: float = 5.0):
        """다음 프레임: 제어 프레임은 dict, 바이너리는 (id, bytes)"""
        return await asyncio.wait_for(self.inbox.get(), timeout)

    async def recv_until(self, pred, timeout: float = 5.0, keep=None):
        """pred(frame) 가 참인 프레임까지 읽는다. keep 목록에 그 사이 프레임을 모은다."""
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while True:
            f = await self.recv(max(0.01, end - loop.time()))
            if keep is not None:
                keep.append(f)
            if pred(f):
                return f

    def pending(self) -> list:
        out = []
        while not self.inbox.empty():
            out.append(self.inbox.get_nowait())
        return out


class FakeServer:
    def __init__(self) -> None:
        self.devices: dict[str, Device] = {}
        self.version = {"version": "0.1.0", "protocol": p.PROTOCOL_VERSION, "minClient": "0.1.0"}
        self.cfg: Optional[dict] = {"labOrigin": "http://127.0.0.1:3001", "ide": None}
        self.seat: Optional[dict] = None
        self.send_seat = True
        self.conns: asyncio.Queue[Conn] = asyncio.Queue()
        self.upgrades: list[web.Request] = []
        self.registrations = 0
        self.pair_codes = 0
        self.pair_code_bodies: list = []
        self.url = ""
        self.redirect_tunnel_to: Optional[str] = None
        # 착석 직후 보내는 course 프레임(real hub 처럼). None 이면 안 보낸다
        self.course: Optional[dict] = {"env": {}, "materials": None, "practice": None, "eval": None}
        # GET /api/seat/materials — (bytes, sha256 머리글) 또는 None(404)
        self.materials: Optional[bytes] = None
        self.materials_status = 200
        self.materials_requests: list[web.Request] = []
        self.materials_gate: Optional[asyncio.Event] = None  # 있으면 앞 절반을 보낸 뒤 이 이벤트까지 멈춘다(받는 중 취소 시험)
        self.materials_fail: int = 0  # 이만큼 503 을 먼저 돌려준다(다시 해 보기 시험)

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/api/version", self.h_version)
        app.router.add_post("/api/devices/register", self.h_register)
        app.router.add_post("/api/devices/pair-code", self.h_pair_code)
        app.router.add_post("/api/devices/leave", self.h_leave)
        app.router.add_get("/tunnel", self.h_tunnel)
        app.router.add_get("/api/seat/materials", self.h_materials)
        return app

    async def h_materials(self, req: web.Request) -> web.StreamResponse:
        self.materials_requests.append(req)
        if not self._device(req):
            return web.json_response({"error": "Unauthorized"}, status=401)
        if self.materials is None:
            return web.json_response({"error": "none"}, status=404)
        if self.materials_status != 200:
            return web.json_response({"error": "x"}, status=self.materials_status)
        if self.materials_fail > 0:
            self.materials_fail -= 1
            return web.json_response({"error": "busy"}, status=503)
        if self.materials_gate is not None:
            r = web.StreamResponse(headers={"Content-Type": "application/gzip", "Content-Length": str(len(self.materials))})
            await r.prepare(req)
            half = len(self.materials) // 2
            await r.write(self.materials[:half])
            await self.materials_gate.wait()
            await r.write(self.materials[half:])
            await r.write_eof()
            return r
        return web.Response(body=self.materials, content_type="application/gzip")

    def _device(self, req: web.Request) -> Optional[Device]:
        h = req.headers.get("Authorization", "")
        if not h.startswith("Bearer "):
            return None
        d = self.devices.get(h[7:])
        return d if d and not d.revoked else None

    async def h_version(self, req: web.Request) -> web.Response:
        return web.json_response(self.version)

    async def h_register(self, req: web.Request) -> web.Response:
        body = await req.json()
        assert body["ide"] in ("jupyter", "code-server", "vscode")
        self.registrations += 1
        d = Device(id=f"dev{self.registrations:05d}abcdefghijk", token=secrets.token_urlsafe(32))
        self.devices[d.token] = d
        return web.json_response({"deviceId": d.id, "labId": d.id, "token": d.token, "pairCode": "ABCD2345", "pairPath": "/pair?code=ABCD2345"})

    async def h_pair_code(self, req: web.Request) -> web.Response:
        if not self._device(req):
            return web.json_response({"error": "Unauthorized"}, status=401)
        self.pair_codes += 1
        self.pair_code_bodies.append(await req.json() if req.can_read_body else None)
        return web.json_response({"pairCode": "WXYZ6789", "pairPath": "/pair?code=WXYZ6789"})

    async def h_leave(self, req: web.Request) -> web.Response:
        d = self._device(req)
        if not d:
            return web.json_response({"error": "Unauthorized"}, status=401)
        d.revoked = True
        return web.json_response({"ok": True})

    async def h_tunnel(self, req: web.Request) -> web.StreamResponse:
        self.upgrades.append(req)
        if self.redirect_tunnel_to:
            raise web.HTTPTemporaryRedirect(self.redirect_tunnel_to)
        d = self._device(req)
        if d is None:
            return web.Response(status=401)
        ws = web.WebSocketResponse(compress=False, max_msg_size=p.MAX_FRAME_BYTES, autoping=True)
        await ws.prepare(req)
        conn = Conn(ws, d, req)
        if self.cfg is not None:
            await conn.send({"t": "cfg", "labOrigin": self.cfg["labOrigin"], "ide": self.cfg["ide"], "protocol": p.PROTOCOL_VERSION})
        if self.send_seat:
            await conn.send({"t": "seat", "seat": self.seat})
            if self.seat is not None and self.course is not None:
                await conn.send({"t": "course", **self.course})
        await self.conns.put(conn)
        async for msg in ws:
            if msg.type == aiohttp.WSMsgType.TEXT:
                await conn.inbox.put(p.decode_control(msg.data))
            elif msg.type == aiohttp.WSMsgType.BINARY:
                sid, payload = p.decode_data(msg.data)
                await conn.inbox.put((sid, bytes(payload)))
        conn.closed.set()
        return ws

    async def next_conn(self, timeout: float = 5.0) -> Conn:
        return await asyncio.wait_for(self.conns.get(), timeout)


BIG = bytes(range(256)) * 4096  # 1MB
HUGE = 64 * 1024 * 1024


class FakeIde:
    """127.0.0.1 에만 붙는 가짜 IDE"""

    def __init__(self) -> None:
        self.seen_auth: list[Optional[str]] = []
        self.ws_closed_codes: list[Optional[int]] = []
        self.stream_progress = 0
        self.port = 0

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/lab/x/hello", self.h_hello)
        app.router.add_get("/lab/x/big", self.h_big)
        app.router.add_get("/lab/x/huge", self.h_huge)
        app.router.add_get("/lab/x/hdrs", self.h_hdrs)
        app.router.add_get("/lab/x/fat", self.h_fat)
        app.router.add_post("/lab/x/echo", self.h_echo)
        app.router.add_get("/lab/x/redirect", self.h_redirect)
        app.router.add_get("/lab/x/gz", self.h_gz)
        app.router.add_get("/lab/x/ws", self.h_ws)
        app.router.add_get("/lab/x/path/{tail:.*}", self.h_path)
        return app

    async def h_hello(self, req: web.Request) -> web.Response:
        self.seen_auth.append(req.headers.get("Authorization"))
        r = web.Response(text="hello", headers={"ETag": '"v1"', "Cache-Control": "public, max-age=600", "X-Bad": "ok"})
        r.set_cookie("_xsrf", "abc", path="/lab/x/")
        return r

    async def h_big(self, req: web.Request) -> web.StreamResponse:
        r = web.StreamResponse(headers={"Content-Type": "application/octet-stream", "Content-Length": str(len(BIG))})
        await r.prepare(req)
        for off in range(0, len(BIG), 16384):
            await r.write(BIG[off : off + 16384])
            self.stream_progress = off + 16384
        await r.write_eof()
        return r

    async def h_huge(self, req: web.Request) -> web.StreamResponse:
        r = web.StreamResponse(headers={"Content-Type": "application/octet-stream"})
        await r.prepare(req)
        block = b"h" * 65536
        for _ in range(HUGE // len(block)):
            await r.write(block)
            self.stream_progress += len(block)
        await r.write_eof()
        return r

    async def h_fat(self, req: web.Request) -> web.Response:
        # 머리글만 합쳐 128KB 넘는 응답(server 의 제어 프레임 한도 밖)
        return web.Response(text="fat", headers={f"X-Fat-{i}": "f" * 7000 for i in range(20)})

    async def h_hdrs(self, req: web.Request) -> web.Response:
        return web.json_response({k.lower(): v for k, v in req.headers.items()})

    async def h_echo(self, req: web.Request) -> web.Response:
        self.seen_auth.append(req.headers.get("Authorization"))
        body = await req.read()
        return web.Response(body=body, headers={"X-Len": str(len(body))})

    async def h_redirect(self, req: web.Request) -> web.Response:
        return web.Response(status=302, headers={"Location": "/lab/x/hello"})

    async def h_gz(self, req: web.Request) -> web.Response:
        return web.Response(body=gzip.compress(b"z" * 1000), headers={"Content-Encoding": "gzip", "Content-Type": "text/plain"})

    async def h_path(self, req: web.Request) -> web.Response:
        return web.json_response({"raw": req.raw_path})

    async def h_ws(self, req: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(protocols=["v1.kernel.websocket.jupyter.org"], max_msg_size=p.MAX_FRAME_BYTES)
        await ws.prepare(req)
        self.seen_auth.append(req.headers.get("Authorization"))
        async for msg in ws:
            if msg.type == aiohttp.WSMsgType.TEXT:
                await ws.send_str("echo:" + msg.data)
            elif msg.type == aiohttp.WSMsgType.BINARY:
                await ws.send_bytes(b"echo:" + msg.data)
        self.ws_closed_codes.append(ws.close_code)
        return ws


async def _serve(app: web.Application) -> tuple[web.AppRunner, int]:
    runner = web.AppRunner(app, handle_signals=False, shutdown_timeout=0.1)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    return runner, port


@pytest.fixture
async def server():
    s = FakeServer()
    runner, port = await _serve(s.app())
    s.url = f"http://127.0.0.1:{port}"
    s.port = port
    yield s
    await runner.cleanup()


@pytest.fixture
async def ide():
    i = FakeIde()
    runner, port = await _serve(i.app())
    i.port = port
    yield i
    await runner.cleanup()


@pytest.fixture
def axlab_home(tmp_path, monkeypatch):
    monkeypatch.setenv("AXLAB_HOME", str(tmp_path / "axlab-home"))
    return tmp_path / "axlab-home"


def register_device(server: FakeServer, paired: bool = False) -> Device:
    d = Device(id=f"dev{len(server.devices):05d}manual00000", token=secrets.token_urlsafe(32), paired=paired)
    server.devices[d.token] = d
    return d


def dumps(o: Any) -> str:
    return json.dumps(o)
