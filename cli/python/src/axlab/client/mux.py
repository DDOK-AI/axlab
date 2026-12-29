"""터널 연결 하나의 다중화·흐름 제어 — 스트림 표, 송신 대기열, 프레임 분배(연결 유지 정책은 tunnel.py).

흐름 제어(server connection.ts 와 짝)
- 보내기: 스트림마다 창 STREAM_WINDOW — 창이 0 보다 클 때만 다음 프레임. 연결 전체의 credit 안 받은 합계 ≤ MAX_CONN_INFLIGHT.
  창·연결 한도·송신 대기열이 막히면 로컬 IDE 를 더 읽지 않는다.
- 받기: 목적지(IDE)에 써진 만큼 credit 을 묶어서(창의 1/4) 돌려준다. server 가 창을 넘겨 보내면 1002 로 끊는다.
- 받는 루프는 기다리지 않는다(모든 송신은 한 대기열 → 한 writer, 순서 보존).
- 동시 스트림은 server 와 같은 상한(MAX_STREAMS, 그중 WS MAX_WS_STREAMS) — 넘는 req·ws-open 은 503.
"""

from __future__ import annotations

import asyncio
import collections
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any, Optional

from websockets.asyncio.client import ClientConnection

from .localproxy import LocalProxy, Stream, StreamGone
from .protocol import (
    CHUNK_BYTES,
    CLOSE,
    MAX_CONN_INFLIGHT,
    MAX_FRAME_BYTES,
    MAX_STREAMS,
    MAX_WS_MESSAGE_BYTES,
    MAX_WS_STREAMS,
    REQUEST_IDLE_MS,
    SERVER_FRAME_KINDS,
    STREAM_WINDOW,
    ProtocolError,
    UnknownFrame,
    control_limit,
    decode_control,
    decode_data,
    encode_control,
    encode_data,
    ws_parts,
)

log = logging.getLogger("axlab.client")

OUTBOX_HIGH_WATER = 1024 * 1024
IDLE_CHECK_SECS = 5.0


class FrameTooLarge(Exception):
    """보낼 제어 프레임이 server 한도(MAX_CONTROL_BYTES·MAX_STATS_BYTES)를 넘는다 — 보내면 server 가 터널을 1009 로 닫는다"""


class Outbox:
    """터널로 보낼 메시지 대기열 하나 + writer 하나(순서 보존). 제어 프레임은 바로 넣고, 바디는 대기 바이트가 많으면 기다린다."""

    def __init__(self, ws: ClientConnection, high_water: int = OUTBOX_HIGH_WATER):
        self.ws = ws
        self.high_water = high_water
        self.queue: collections.deque = collections.deque()
        self.queued_bytes = 0
        self.has_items = asyncio.Event()
        self.drained = asyncio.Event()
        self.drained.set()

    def put(self, msg: str | bytes) -> None:
        self.queue.append(msg)
        self.queued_bytes += len(msg)
        self.has_items.set()
        if self.queued_bytes > self.high_water:
            self.drained.clear()

    async def wait_room(self) -> None:
        while self.queued_bytes > self.high_water:
            await self.drained.wait()

    async def run(self) -> None:
        while True:
            while not self.queue:
                self.has_items.clear()
                await self.has_items.wait()
            msg = self.queue.popleft()
            await self.ws.send(msg)  # 소켓 버퍼가 차면 여기서 기다린다
            self.queued_bytes -= len(msg)
            if self.queued_bytes <= self.high_water:
                self.drained.set()


class Link:
    """연결 하나의 스트림 표·흐름 제어·프레임 분배"""

    def __init__(
        self,
        ws: ClientConnection,
        proxy: LocalProxy,
        on_config: Callable[[dict], Awaitable[None]],
        on_seat: Callable[[Optional[dict]], Awaitable[None]],
        *,
        on_course: Optional[Callable[[dict], Awaitable[None]]] = None,
        request_idle: float = REQUEST_IDLE_MS / 1000,
    ):
        self.ws = ws
        self.proxy = proxy
        self._unknown_kinds: set[str] = set()
        self.outbox = Outbox(ws)
        self.streams: dict[int, Stream] = {}
        self.inflight = 0  # 연결 전체: 보냈지만 credit 받지 못한 바이트
        self.inflight_changed = asyncio.Event()
        self.on_config = on_config
        self.on_seat = on_seat
        self.on_course = on_course
        self.request_idle = request_idle
        self.closed = False
        self._events: asyncio.Queue = asyncio.Queue()  # cfg·seat·course 를 받은 순서대로 처리(course 는 늘 그 사람의 seat 다음)

    # ── 보내기 ──

    def send(self, frame: dict[str, Any]) -> None:
        """제어 프레임 하나. server 한도를 넘으면 보내지 않고 FrameTooLarge(스트림 처리기가 502·err 로 바꾼다)."""
        if self.closed:
            return
        text = encode_control(frame)
        if len(text) * 4 > control_limit(frame) and len(text.encode("utf-8")) > control_limit(frame):
            raise FrameTooLarge(f"{frame.get('t')} frame over {control_limit(frame)} bytes")
        self.outbox.put(text)

    def _room(self, s: Stream, n: int) -> bool:
        return s.send_window > 0 and self.inflight + n <= MAX_CONN_INFLIGHT

    async def wait_window(self, s: Stream, n: int) -> None:
        """스트림 창이 열리고 연결 in-flight 에 n 바이트 자리가 날 때까지(로컬을 읽기 전에 부른다)"""
        while not self._room(s, n):
            if self.closed or self.streams.get(s.id) is not s:
                raise StreamGone
            s.window_changed.clear()
            self.inflight_changed.clear()
            waits = [asyncio.ensure_future(s.window_changed.wait()), asyncio.ensure_future(self.inflight_changed.wait())]
            try:
                await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for w in waits:
                    w.cancel()
        await self.outbox.wait_room()

    async def send_message(self, s: Stream, payload: bytes, text: bool) -> None:
        """WS 메시지 하나 — 프레임보다 크면 조각으로 나눠 보낸다"""
        parts = ws_parts(payload, text)
        for i, part in enumerate(parts):
            await self.send_body(s, part, text=text, more=i < len(parts) - 1)

    async def send_body(self, s: Stream, payload: bytes, text: bool = False, more: bool = False) -> None:
        """바디 조각 하나(HTTP 는 CHUNK_BYTES 이하, WS 는 메시지 하나 또는 그 조각). 창·연결 한도를 기다린 뒤 보낸다."""
        n = len(payload)
        await self.wait_window(s, n)
        if self.closed or self.streams.get(s.id) is not s:
            raise StreamGone
        if text or more:
            self.send({"t": "ws-msg", "id": s.id, "binary": not text, **({"more": True} if more else {})})
        self.outbox.put(encode_data(s.id, payload))
        s.send_window -= n
        s.unacked += n
        self.inflight += n
        s.last_active = time.monotonic()

    def consumed(self, s: Stream, n: int) -> None:
        """받은 바디 n 바이트가 IDE 에 써졌다 — credit 을 모아서 돌려준다"""
        s.unconsumed -= n
        s.last_active = time.monotonic()
        if self.streams.get(s.id) is not s:
            return
        s.pending_credit += n
        if s.pending_credit >= STREAM_WINDOW // 4:
            self.send({"t": "credit", "id": s.id, "bytes": s.pending_credit})
            s.pending_credit = 0

    # ── 스트림 수명 ──

    def _start(self, frame: dict[str, Any]) -> None:
        old = self.streams.get(frame["id"])
        if old is not None:
            self._forget(old, cancel=True)
        kind = "http" if frame["t"] == "req" else "ws"
        ws_count = sum(1 for x in self.streams.values() if x.kind == "ws")
        if len(self.streams) >= MAX_STREAMS or (kind == "ws" and ws_count >= MAX_WS_STREAMS):
            # server 상한을 넘는 스트림은 열지 않는다(로컬 연결·태스크를 무한히 만들지 않게) — 브라우저에 503
            self.send({"t": "res", "id": frame["id"], "status": 503, "headers": {} if kind == "ws" else {"content-length": "0", "cache-control": "no-store"}})
            if kind == "http":
                self.send({"t": "end", "id": frame["id"]})
            return
        s = Stream(frame["id"], kind)
        s.send_window = STREAM_WINDOW
        self.streams[s.id] = s
        runner = self.proxy.http if s.kind == "http" else self.proxy.ws
        s.task = asyncio.create_task(self._run_stream(s, runner(self, s, frame)))

    async def _run_stream(self, s: Stream, coro: Awaitable[None]) -> None:
        try:
            await coro
        except (asyncio.CancelledError, StreamGone):
            pass
        except Exception:
            log.exception("stream %d failed", s.id)
            if self.streams.get(s.id) is s and not s.remote_closed:
                self.send({"t": "err", "id": s.id, "msg": "client error"})
        finally:
            self._forget(s, cancel=False)

    def _forget(self, s: Stream, cancel: bool) -> None:
        if self.streams.get(s.id) is s:
            del self.streams[s.id]
            self.inflight -= s.unacked
            s.unacked = 0
            self.inflight_changed.set()
            s.window_changed.set()
        if cancel and s.task is not None and s.task is not asyncio.current_task():
            s.task.cancel()

    # ── 받기 ──

    def on_binary(self, buf: bytes) -> None:
        sid, payload = decode_data(buf)
        s = self.streams.get(sid)
        if s is None or (s.kind == "ws" and not s.accepted):
            return  # 이미 끝낸 스트림(server 도 곧 지운다)
        n = len(payload)
        if s.kind == "http" and n > CHUNK_BYTES:
            raise ProtocolError("http frame too large")
        s.unconsumed += n
        if s.unconsumed > STREAM_WINDOW + (CHUNK_BYTES if s.kind == "http" else MAX_FRAME_BYTES):
            raise ProtocolError("window exceeded")
        text = s.next_text
        more = s.next_more
        s.next_text = s.next_more = False
        s.last_active = time.monotonic()
        if s.kind == "ws" and (more or s.parts):
            # 큰 메시지의 조각 — 모아서 메시지 하나로 IDE 에 준다. 모은 만큼 바로 credit(그래야 창보다 큰 메시지가 끝까지 온다)
            if s.parts and s.parts_text != text:
                raise ProtocolError("mixed ws parts")
            s.parts.append(bytes(payload))
            s.parts_text = text
            s.parts_bytes += n
            if s.parts_bytes > MAX_WS_MESSAGE_BYTES:
                raise ProtocolError("ws message too large")
            self.consumed(s, n)
            if more:
                return
            s.inbox.put_nowait((b"".join(s.parts), text, 0))
            s.parts, s.parts_bytes = [], 0
            return
        s.inbox.put_nowait((bytes(payload), text, n) if s.kind == "ws" else (bytes(payload), text))

    def on_text(self, text: str) -> None:
        try:
            f = decode_control(text)
        except UnknownFrame as e:
            # 더 새 server 가 더한 종류 — 끊지 않고 버린다(규약 2). 로그는 연결마다 종류당 한 번
            if e.kind not in self._unknown_kinds and len(self._unknown_kinds) < 32:
                self._unknown_kinds.add(e.kind)
                log.info("ignoring unknown server frame kind %r (server is newer than this client)", e.kind)
            return
        t = f["t"]
        if t not in SERVER_FRAME_KINDS:
            raise ProtocolError("wrong direction")
        if t in ("req", "ws-open"):
            return self._start(f)
        if t == "ping":
            return
        if t == "course":
            # 내용엔 비밀값이 있어 로그엔 크기만. 적용(.env·실습 자료)은 IDE 쪽(SeatIde.on_course) — seat 와 같은 줄에서 순서대로
            log.debug("course frame received (%d bytes)", len(text.encode("utf-8")))
        if t in ("cfg", "seat", "course"):
            self._events.put_nowait(f)
            return
        s = self.streams.get(f["id"])
        if s is None:
            return
        s.last_active = time.monotonic()
        if t == "credit":
            s.send_window += f["bytes"]
            if s.send_window > STREAM_WINDOW:
                raise ProtocolError("credit overflow")
            s.unacked -= f["bytes"]
            self.inflight -= f["bytes"]
            s.window_changed.set()
            self.inflight_changed.set()
        elif t == "end":
            if s.kind == "http":
                s.inbox.put_nowait(None)
        elif t == "err":
            s.remote_closed = True
            self._forget(s, cancel=True)
        elif t == "ws-msg":
            s.next_text = not f["binary"]
            s.next_more = f.get("more", False)
        elif t == "ws-close":
            # 로컬 WS 를 그 코드로 닫는다(1008 = 그 브라우저의 실습 권한 끝 — 스트림만 닫고 터널은 유지)
            s.remote_closed = True
            s.remote_close_code = f["code"]
            if s.kind == "ws" and s.accepted:
                s.inbox.put_nowait(f["code"])
            self._forget(s, cancel=not s.accepted)

    async def _event_loop(self) -> None:
        while True:
            f = await self._events.get()
            try:
                if f["t"] == "cfg":
                    await self.on_config(f)
                elif f["t"] == "seat":
                    await self.on_seat(f["seat"])
                elif self.on_course is not None:
                    await self.on_course(f)
            except Exception:
                log.exception("%s handler failed", f["t"])

    async def _idle_loop(self) -> None:
        # HTTP 스트림이 오래 조용하면 정리(server 도 같은 시간에 끊는다). 열린 WS 는 유휴 제한 없음.
        while True:
            await asyncio.sleep(min(IDLE_CHECK_SECS, self.request_idle))
            now = time.monotonic()
            for s in list(self.streams.values()):
                if s.kind == "http" and now - s.last_active > self.request_idle:
                    self.send({"t": "err", "id": s.id, "msg": "timeout"})
                    self._forget(s, cancel=True)

    async def serve(self, extra: list[Awaitable[None]] = ()) -> None:
        """받기 루프. 연결이 닫히면 ConnectionClosed, 형식 위반이면 1002 로 닫고 돌아온다."""
        helpers = [asyncio.create_task(c) for c in (self.outbox.run(), self._event_loop(), self._idle_loop(), *extra)]
        try:
            async for msg in self.ws:
                try:
                    if isinstance(msg, bytes):
                        self.on_binary(msg)
                    else:
                        self.on_text(msg)
                except ProtocolError as e:
                    log.warning("tunnel protocol error: %s", e)
                    await self.ws.close(CLOSE.protocolError, "protocol error")
                    break
        finally:
            self.closed = True
            for s in list(self.streams.values()):
                self._forget(s, cancel=True)
            for h in helpers:
                h.cancel()
            await asyncio.gather(*helpers, return_exceptions=True)
