"""로컬 프록시 — 터널로 온 HTTP·WebSocket 스트림을 이 PC 의 IDE(127.0.0.1)로 중계한다.

- IDE 는 127.0.0.1 에만 붙는다(이 모듈은 아무 포트도 열지 않는다 — 바깥으로 나가는 연결만).
- keep-alive 커넥션 풀 하나(aiohttp ClientSession)를 재연결 사이에도 쓴다. 리다이렉트·쿠키 저장·자동 압축 해제 없음
  (응답 바디는 압축된 그대로 넘긴다 — Content-Encoding·Cache-Control·ETag 가 브라우저까지 그대로 간다).
- 어느 IDE 로 보낼지·어떤 인증(머리글·쿠키)을 붙일지는 IdeProvider(seat.SeatIde)가 정한다. IDE 는 127.0.0.1 포트 또는
  0700 폴더 안의 Unix 소켓(code-server — 브라우저가 닿을 수 없다)에 있다. Origin 이 실습 출처와 다르면 IDE 로 넘기지 않는다.
- IDE 비밀(토큰)은 브라우저로 가지 않는다: 응답 머리글에 비밀이 들어 있으면 그 줄을 버리고, 주입한 쿠키 이름의 Set-Cookie 도
  버린다. 압축 안 된 바디에 비밀이 나오면 스트림을 끊는다(비밀 길이만큼 늦게 보내 조각도 새지 않게).
- 흐름 제어(창·연결 in-flight)는 Link(mux.py)가 한다: 로컬 응답을 읽기 전에 창을 기다리므로 IDE 쪽 읽기가 멈춘다.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Optional, Protocol

import aiohttp
from yarl import URL

from .protocol import CHUNK_BYTES, MAX_STREAMS, MAX_WS_MESSAGE_BYTES, FrameHeaders
from .proxy_headers import BodyGuard, SecretInBody, frame_headers_to_request, merge_cookies, response_headers  # noqa: F401 — 다시 내보냄
from .proxy_headers import HOP_BY_HOP, WS_HANDSHAKE  # noqa: F401

if TYPE_CHECKING:
    from .mux import Link

NOT_READY_PAGE = (
    '<!doctype html><html lang="ko"><meta charset="utf-8"><meta http-equiv="refresh" content="3">'
    '<title>503</title><body style="font-family:system-ui,sans-serif;margin:2rem;color:#333">'
    '<h1 style="font-size:1.1rem">실습 환경을 준비하는 중이에요</h1><p>IDE is not running yet — 잠시 뒤 저절로 다시 열려요.</p></body></html>\n'
).encode()
LOOPBACK = "127.0.0.1"
log = logging.getLogger("axlab.client")

NO_BODY_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "DELETE", "TRACE"})


# ── IDE 어댑터 자리(Task 6) ──────────────────────────────────────────────────


@dataclass(frozen=True)
class IdeTarget:
    """지금 중계할 IDE: 127.0.0.1 의 포트(또는 Unix 소켓 경로)와, 요청마다 붙일 인증(브라우저는 모른다).

    headers: 같은 이름의 브라우저 머리글을 덮는다. cookies: 브라우저 Cookie 에 합친다(같은 이름은 브라우저 것을 뺀다).
    secrets: 응답으로 나가면 안 되는 값(토큰). socket 이 있으면 port 대신 그 Unix 소켓으로 붙는다.
    strip_prefix: IDE 가 기준 경로를 모를 때(code-server) 요청 경로에서 뗄 접두(`/lab/<id>/` → `/`).
    origin: 이 실습의 출처(cfg labOrigin). Origin 머리글이 있는데 이와 다르면 IDE 로 넘기지 않고 403 — 토큰을 머리글로 받은
    Jupyter 는 Origin·XSRF 검사를 건너뛰므로(token 인증 = 비브라우저로 본다) client 에서 한 번 더 막는다."""

    port: int = 0
    headers: Mapping[str, str] = field(default_factory=dict)
    cookies: Mapping[str, str] = field(default_factory=dict)
    secrets: tuple[str, ...] = ()
    socket: Optional[str] = None
    strip_prefix: Optional[str] = None
    origin: Optional[str] = None

    def origin_ok(self, h: FrameHeaders) -> bool:
        o = h.get("origin")
        if self.origin is None or o is None:
            return True
        return isinstance(o, str) and o.lower() == self.origin.lower()

    def local_path(self, path: str) -> Optional[str]:
        """브라우저 경로 → IDE 경로. 접두를 떼야 하는데 접두 밖이면 None(404)."""
        if not self.strip_prefix:
            return path
        if not path.startswith(self.strip_prefix):
            return None
        return "/" + path[len(self.strip_prefix) :]


class IdeProvider(Protocol):
    def target(self) -> Optional[IdeTarget]:
        """중계할 IDE. None 이면 IDE 가 떠 있지 않다(브라우저에 503)."""

    def status(self) -> str:
        """자원 보고용 IDE 상태(예: running·stopped·starting)"""

    async def on_config(self, cfg: Optional[dict[str, Any]]) -> None:
        """cfg 프레임(마지막 것이 유효). labOrigin 은 None 일 수 있다(착석 끝·포트 없음). 연결이 끊기면 cfg=None."""

    async def on_seat(self, seat: Optional[dict[str, str]]) -> None:
        """착석 바뀜. None 이면 아무도 앉아 있지 않다."""

    async def on_course(self, frame: dict[str, Any]) -> None:
        """course 프레임(지금 앉은 사람 몫 — 늘 seat 다음에 온다). env 에 비밀값이 있다."""


class StaticIde:
    """이미 떠 있는 로컬 서버 하나로 보내는 최소 어댑터(`--ide-port`, 테스트). Task 6 의 IDE 어댑터가 이 자리를 대신한다."""

    def __init__(self, port: Optional[int] = None, headers: Optional[Mapping[str, str]] = None):
        self.port = port
        self.headers = dict(headers or {})
        self.config: Optional[dict[str, Any]] = None
        self.seat: Optional[dict[str, str]] = None

    def target(self) -> Optional[IdeTarget]:
        return IdeTarget(self.port, self.headers) if self.port else None

    def status(self) -> str:
        return "running" if self.port else "stopped"

    async def on_config(self, cfg: Optional[dict[str, Any]]) -> None:
        self.config = cfg

    async def on_seat(self, seat: Optional[dict[str, str]]) -> None:
        self.seat = seat

    async def on_course(self, frame: dict[str, Any]) -> None:
        pass  # 이미 떠 있는 IDE 로만 보낸다 — 사람 폴더·.env 없음


# ── 스트림 ─────────────────────────────────────────────────────────────────


class StreamGone(Exception):
    """스트림이 이미 끝났다(server 가 err·ws-close 로 끝냈거나 터널이 닫힘) — 조용히 멈춘다"""


class Stream:
    """터널 스트림 하나(server 가 연 id). 받은 바디는 inbox 로(창 때문에 크기가 묶인다), 보낼 바디는 Link.send_body 로."""

    def __init__(self, sid: int, kind: str):
        self.id = sid
        self.kind = kind  # 'http' | 'ws'
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.send_window = 0  # Link 가 채운다
        self.unacked = 0  # 보냈지만 credit 받지 못한 바이트
        self.unconsumed = 0  # 받았지만 목적지에 아직 안 쓴 바이트(창 위반 검사)
        self.pending_credit = 0  # 목적지에 썼지만 아직 credit 으로 안 돌려준 바이트
        self.next_text = False
        self.next_more = False  # ws: 다음 프레임 뒤에 같은 메시지의 조각이 더 온다
        self.parts: list[bytes] = []  # ws: 받는 중인 조각 메시지
        self.parts_text = False
        self.parts_bytes = 0
        self.accepted = False  # ws: 로컬 연결 수락(res 101)을 보냈다
        self.remote_closed = False  # server 가 err·ws-close 로 끝냈다(되돌려 보내지 않는다)
        self.remote_close_code: Optional[int] = None
        self.task: Optional[asyncio.Task] = None
        self.last_active = time.monotonic()
        self.window_changed = asyncio.Event()


_END = None  # inbox: HTTP 요청 바디 끝


def sendable_close(code: Optional[int]) -> int:
    """WS 닫힘 코드 중 보낼 수 있는 것만(1005·1006·1015 같은 예약 코드·범위 밖은 1000/1011)"""
    if code is None or code in (1005, 1006):
        return 1000
    if code in (1004, 1015) or not 1000 <= code <= 4999 or 1016 <= code <= 2999:
        return 1011
    return code


class LocalProxy:
    def __init__(self, ide: IdeProvider):
        self.ide = ide
        self._session: Optional[aiohttp.ClientSession] = None
        self._unix: Optional[tuple[str, aiohttp.ClientSession]] = None  # (소켓 경로, 세션) — 지금 IDE 것 하나만

    def session(self, target: Optional[IdeTarget] = None) -> aiohttp.ClientSession:
        if target is not None and target.socket:
            return self._unix_session(target.socket)
        if self._session is None or self._session.closed:
            self._session = self._new_session(aiohttp.TCPConnector(limit=MAX_STREAMS, keepalive_timeout=30))
        return self._session

    def _unix_session(self, path: str) -> aiohttp.ClientSession:
        if self._unix is not None and self._unix[0] == path and not self._unix[1].closed:
            return self._unix[1]
        old = self._unix
        self._unix = (path, self._new_session(aiohttp.UnixConnector(path=path, limit=MAX_STREAMS, keepalive_timeout=30)))
        if old is not None and not old[1].closed:
            asyncio.ensure_future(old[1].close())  # 이전 IDE(이미 꺼짐)의 소켓 풀
        return self._unix[1]

    @staticmethod
    def _new_session(connector: aiohttp.BaseConnector) -> aiohttp.ClientSession:
        return aiohttp.ClientSession(
            connector=connector,
            cookie_jar=aiohttp.DummyCookieJar(),  # IDE 쿠키를 client 에 쌓지 않는다(브라우저가 갖는다)
            auto_decompress=False,
            timeout=aiohttp.ClientTimeout(total=None, connect=10),
            # 브라우저가 보낸 Accept·Accept-Encoding 만 — aiohttp 가 지어내면(압축 해제 안 하므로) 브라우저가 못 읽는 인코딩이 올 수 있다
            skip_auto_headers=("User-Agent", "Accept", "Accept-Encoding"),
        )

    async def close(self) -> None:
        if self._session is not None:
            await self._session.close()
            self._session = None
        if self._unix is not None:
            await self._unix[1].close()
            self._unix = None

    def _url(self, port: int, path: str) -> URL:
        return URL(f"http://{LOOPBACK}:{port}{path}", encoded=True)

    # ── HTTP ──

    async def http(self, link: "Link", s: Stream, frame: dict[str, Any]) -> None:
        target = self.ide.target()
        if target is None:
            return await self._not_ready(link, s)
        method = frame["method"]  # 메서드 이름은 대소문자를 가린다 — 그대로 넘긴다
        path = target.local_path(frame["path"])
        if path is None:
            return await self._plain(link, s, 404, b"not found\n")
        if not target.origin_ok(frame["headers"]):
            return await self._plain(link, s, 403, b"origin not allowed\n")
        headers = frame_headers_to_request(frame["headers"], target.headers, cookies=target.cookies)
        cl = headers.get("content-length")
        body = None if (cl == "0" or (cl is None and method.upper() in NO_BODY_METHODS)) else self._body(link, s)
        responded = False
        try:
            async with self.session(target).request(method, self._url(target.port or 80, path), headers=headers, data=body, allow_redirects=False) as resp:
                link.send({"t": "res", "id": s.id, "status": resp.status, "headers": response_headers(resp.headers, secrets=target.secrets, injected_cookies=target.cookies)})
                responded = True
                guard = BodyGuard(target.secrets, resp.headers.get("content-encoding"))
                while True:
                    # 창이 없으면 여기서 기다린다 → IDE 응답을 더 읽지 않는다(무한 버퍼 없음)
                    await link.wait_window(s, CHUNK_BYTES)
                    # 창 안에서만 읽는다(창을 넘겨 보내지 않음 — 프레임은 CHUNK_BYTES 이하, 늦게 보내는 몫 포함)
                    room = min(CHUNK_BYTES, s.send_window) - len(guard.pending)
                    chunk = await resp.content.read(max(1, room))
                    if not chunk:
                        break
                    out = guard.feed(chunk)
                    if out:
                        await link.send_body(s, out)
                rest = guard.finish()
                while rest:
                    await link.wait_window(s, len(rest))
                    piece, rest = rest[: s.send_window], rest[s.send_window :]
                    await link.send_body(s, piece)
                link.send({"t": "end", "id": s.id})
        except (asyncio.CancelledError, StreamGone):
            raise
        except SecretInBody:
            log.warning("IDE 응답 바디에 IDE 토큰이 들어 있어 그 응답을 끊었어요(%s)", frame["path"].split("?", 1)[0])
            link.send({"t": "err", "id": s.id, "msg": "blocked"})
        except Exception:
            if not responded:
                await self._plain(link, s, 502, b"IDE request failed\n")
                return
            link.send({"t": "err", "id": s.id, "msg": "local error"})

    async def _body(self, link: "Link", s: Stream):
        while True:
            item = await s.inbox.get()
            if item is _END:
                return
            payload, _text = item
            yield payload
            # yield 에서 돌아왔다 = aiohttp 가 IDE 로 썼다 → credit
            link.consumed(s, len(payload))

    async def _not_ready(self, link: "Link", s: Stream) -> None:
        # IDE 가 아직 안 떴다(착석 직후 시작 중·다시 띄우는 중) — 실습 칸이 저절로 다시 열리게 3초 뒤 새로 고침
        body = NOT_READY_PAGE
        link.send({"t": "res", "id": s.id, "status": 503, "headers": {"content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "3", "content-length": str(len(body))}})
        await link.send_body(s, body)
        link.send({"t": "end", "id": s.id})

    async def _plain(self, link: "Link", s: Stream, status: int, body: bytes) -> None:
        link.send({"t": "res", "id": s.id, "status": status, "headers": {"content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-length": str(len(body))}})
        await link.send_body(s, body)
        link.send({"t": "end", "id": s.id})

    # ── WebSocket ──

    async def ws(self, link: "Link", s: Stream, frame: dict[str, Any]) -> None:
        target = self.ide.target()
        if target is None:
            return self._reject_ws(link, s, 503)
        h = frame["headers"]
        raw_proto = h.get("sec-websocket-protocol")
        protos = [p.strip() for v in ([raw_proto] if isinstance(raw_proto, str) else raw_proto or []) for p in v.split(",") if p.strip()]
        path = target.local_path(frame["path"])
        if path is None:
            return self._reject_ws(link, s, 404)
        if not target.origin_ok(frame["headers"]):
            return self._reject_ws(link, s, 403)
        headers = frame_headers_to_request(h, target.headers, WS_HANDSHAKE, cookies=target.cookies)
        try:
            local = await self.session(target).ws_connect(
                self._url(target.port or 80, path),
                headers=headers,
                protocols=protos,
                autoping=True,
                compress=0,  # 루프백에서 압축은 CPU 낭비
                max_msg_size=MAX_WS_MESSAGE_BYTES,  # 프레임보다 큰 메시지는 조각으로(Link.send_message)
                decode_text=False,
            )
        except aiohttp.WSServerHandshakeError as e:
            return self._reject_ws(link, s, e.status if e.status >= 200 else 502)
        except (asyncio.CancelledError, StreamGone):
            raise
        except Exception:
            return self._reject_ws(link, s, 502)
        try:
            accept: FrameHeaders = {"sec-websocket-protocol": local.protocol} if local.protocol else {}
            link.send({"t": "res", "id": s.id, "status": 101, "headers": accept})
            s.accepted = True
            down = asyncio.create_task(self._ws_to_local(link, s, local))
            try:
                await self._ws_to_tunnel(link, s, local)
            finally:
                down.cancel()
                await asyncio.gather(down, return_exceptions=True)
        finally:
            if not local.closed:
                await local.close(code=sendable_close(s.remote_close_code) if s.remote_close_code else 1000)

    def _reject_ws(self, link: "Link", s: Stream, status: int) -> None:
        link.send({"t": "res", "id": s.id, "status": status, "headers": {}})

    async def _ws_to_tunnel(self, link: "Link", s: Stream, local: aiohttp.ClientWebSocketResponse) -> None:
        code = None
        while True:
            await link.wait_window(s, 1)
            msg = await local.receive()
            if msg.type in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                await link.send_message(s, msg.data, text=msg.type == aiohttp.WSMsgType.TEXT)
                continue
            if msg.type == aiohttp.WSMsgType.ERROR:
                code = 1009 if isinstance(msg.data, aiohttp.WebSocketError) and msg.data.code == 1009 else 1011
            else:
                code = local.close_code
            break
        if not s.remote_closed:
            link.send({"t": "ws-close", "id": s.id, "code": sendable_close(code)})

    async def _ws_to_local(self, link: "Link", s: Stream, local: aiohttp.ClientWebSocketResponse) -> None:
        while True:
            item = await s.inbox.get()
            if item is _END:
                continue
            if isinstance(item, int):  # server 의 ws-close
                await local.close(code=sendable_close(item))
                return
            payload, text, owed = item  # owed: 아직 credit 으로 안 돌려준 바이트(조각으로 온 메시지는 0)
            await local.send_frame(payload, aiohttp.WSMsgType.TEXT if text else aiohttp.WSMsgType.BINARY)
            if owed:
                link.consumed(s, owed)
