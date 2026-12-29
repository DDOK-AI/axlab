"""터널 연결 유지 — server 의 /tunnel 로 WebSocket 하나를 열고(바깥으로만) 끊기면 다시 붙는다. 다중화·흐름 제어는 mux.py.

- device 토큰은 업그레이드 요청의 `Authorization: Bearer` 에만 싣는다(URL·로그 금지). 리다이렉트는 따라가지 않는다
  (다른 호스트로 토큰이 가지 않게). 프록시는 쓰지 않는다(환경 변수·시스템 프록시 무시, 로컬 IDE 쪽과 같게 직접 연결).
- 끊기면 지수 백오프(1→30초, 흔들기 ±20%)로 다시 붙는다. 10초 이상 버틴 연결이 끝났을 때만 1초부터 다시 센다.
- 멈추는 경우: 4001(자리 폐기)·업그레이드 401. 단, 한 번도 앉은 적 없는 자리가 server 에서 지워졌으면(1시간 정리·미페어 총수 한도 —
  401, 또는 4001 'expired') 백오프 뒤 다시 등록한다 — 몇 번이든(강사가 PC 를 일찍 켜 둔 교실), 등록 요청이 실패해도(429·네트워크) 백오프 뒤 다시.
  4001 'revoked'(강사·교육생이 폐기)는 언제나 멈춘다.
- 4000(같은 자리의 다른 연결이 이김)은 다시 붙되 백오프를 리셋하지 않고, 사이에 다른 닫힘 없이 MAX_REPLACED_STREAK 번
  이어지면 멈춘다(다른 PC 가 같은 토큰으로 붙어 있다 — 서로 밀어내기 방지).
- 연결이 끊기면 IDE 어댑터에 on_config(None) — 지난 연결의 labOrigin 을 들고 있지 않게.
- WebSocket ping 20초(websockets keepalive), 자원 보고는 바뀌었을 때만·최대 30초마다 한 번.
"""

from __future__ import annotations

import asyncio
import logging
import random
import time
from collections.abc import Awaitable, Callable
from typing import Optional

import aiohttp
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus

from . import stats as stats_mod
from .config import ClientConfig, tunnel_url
from .localproxy import IdeProvider, LocalProxy
from .mux import FrameTooLarge, Link
from .protocol import CLOSE, MAX_FRAME_BYTES, PING_INTERVAL_MS, PROTOCOL_VERSION, REQUEST_IDLE_MS, STATS_MIN_INTERVAL_MS
from .register import ServerError

log = logging.getLogger("axlab.client")

BACKOFF_MIN = 1.0
BACKOFF_MAX = 30.0
BACKOFF_MAX_EXP = 32  # 2**32 이면 어떤 backoff_max 보다 크다 — 지수를 묶어 오래 실패해도 넘치지 않게
STABLE_SECS = 10.0
STATS_INTERVAL = 30.0
MAX_REPLACED_STREAK = 5


class _NoRedirectConnect(connect):
    """리다이렉트를 따라가지 않는다 — Authorization 머리글이 다른 호스트로 가지 않게"""

    def process_redirect(self, exc: Exception) -> Exception:
        return exc


class TunnelClient:
    """터널 연결 유지(재연결·폐기·다시 등록). run() 은 멈출 이유가 생기면 그 이유를 돌려준다."""

    def __init__(
        self,
        cfg: ClientConfig,
        ide: IdeProvider,
        *,
        reregister: Optional[Callable[[], Awaitable[ClientConfig]]] = None,
        on_paired: Optional[Callable[[ClientConfig], None]] = None,
        on_unseated: Optional[Callable[[], Awaitable[None]]] = None,
        backoff_min: float = BACKOFF_MIN,
        backoff_max: float = BACKOFF_MAX,
        jitter: float = 0.2,
        stable_secs: float = STABLE_SECS,
        stats_interval: float = STATS_INTERVAL,
        stats_min_interval: float = STATS_MIN_INTERVAL_MS / 1000,
        ping_interval: float = PING_INTERVAL_MS / 1000,
        sampler: Optional[Callable[[str], Awaitable[dict]]] = None,
        request_idle: float = REQUEST_IDLE_MS / 1000,
    ):
        self.cfg = cfg
        self.ide = ide
        self.proxy = LocalProxy(ide)
        self.reregister = reregister
        self.on_paired = on_paired
        self.on_unseated = on_unseated
        self.backoff_min = backoff_min
        self.backoff_max = backoff_max
        self.jitter = jitter
        self.stable_secs = stable_secs
        self.stats_interval = stats_interval
        self.stats_min_interval = stats_min_interval
        self.ping_interval = ping_interval
        self.sampler = sampler or stats_mod.sample
        self.request_idle = request_idle
        # 지금 연결에서 받은 마지막 cfg·seat(연결마다 새로 받는다 — 지난 연결 값을 쓰지 않는다)
        self.lab_config: Optional[dict] = None
        self.seat: Optional[dict] = None
        self.seated = asyncio.Event()  # 지금 연결에서 누가 앉아 있다(자원 보고는 앉은 동안만 — server 는 앉지 않은 자리의 stats 를 버린다)
        self.connected = asyncio.Event()
        self.connects = 0
        self._stop = asyncio.Event()
        # 실습 패키지·자료 상태가 바뀌면(SeatIde.report_listener) 다음 주기를 기다리지 않고 바로 보고 — 30초 안에 끝나는 설치도
        # 대시보드에 '설치 중'이 보이게(2026-11-02 QA)
        self._stats_wake = asyncio.Event()
        if hasattr(ide, "report_listener"):
            ide.report_listener = self.wake_stats  # type: ignore[attr-defined]

    def wake_stats(self) -> None:
        """과정 상태가 바뀌었다 — stats 를 곧(최소 간격 안에서) 다시 보낸다"""
        self._stats_wake.set()

    def stop(self) -> None:
        self._stop.set()

    def _delay(self, attempt: int) -> float:
        d = min(self.backoff_max, self.backoff_min * (2 ** min(attempt, BACKOFF_MAX_EXP)))
        return d * (1 + random.uniform(-self.jitter, self.jitter)) if self.jitter else d

    async def _sleep(self, secs: float) -> None:
        try:
            await asyncio.wait_for(self._stop.wait(), secs)
        except asyncio.TimeoutError:
            pass

    def _can_reregister(self) -> bool:
        return not self.cfg.paired and self.reregister is not None

    async def _reregister(self, attempt: int) -> bool:
        """한 번도 앉지 않은 자리가 server 에서 지워졌다 → 백오프 뒤 다시 등록. 등록 요청이 실패하면 False(백오프 뒤 다시)."""
        assert self.reregister is not None
        await self._sleep(self._delay(attempt))
        if self._stop.is_set():
            return False
        log.info("자리 등록이 만료돼 다시 등록해요")
        try:
            new = await self.reregister()
        except (ServerError, aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
            log.warning("다시 등록하지 못했어요(%s) — 잠시 뒤 다시 시도해요", e)
            return False
        self.cfg = new
        return True

    async def run(self) -> str:
        """'stopped'(stop 호출) · 'revoked'(폐기·인증 실패) · 'protocol'(server 와 터널 규약이 다름) · 'replaced'(다른 PC 가 같은 토큰)"""
        attempt = 0
        replaced = 0  # 사이에 다른 닫힘 없이 이어진 4000 수
        try:
            while not self._stop.is_set():
                started = time.monotonic()
                close_code: Optional[int] = None
                close_reason = ""
                try:
                    async with _NoRedirectConnect(
                        tunnel_url(self.cfg.server),
                        additional_headers={"Authorization": f"Bearer {self.cfg.token}"},
                        proxy=None,  # 직접 연결(환경·시스템 프록시 안 씀 — 로컬 프록시 세션과 같게)
                        compression=None,
                        max_size=MAX_FRAME_BYTES,
                        ping_interval=self.ping_interval,
                        ping_timeout=self.ping_interval,
                        open_timeout=10,
                        close_timeout=5,
                    ) as ws:
                        started = time.monotonic()
                        result = await self._serve(ws)
                        if result:
                            return result
                        close_code, close_reason = ws.close_code, ws.close_reason or ""
                except InvalidStatus as e:
                    status = e.response.status_code
                    if status == 401:
                        if not self._can_reregister():
                            return "revoked"
                        # 성공해도 백오프는 이어 센다(새 자리도 곧 지워지는 경우 등록을 쏟아붓지 않게) — 오래 버틴 연결이 끝날 때만 1초부터
                        await self._reregister(attempt)
                        attempt += 1
                        continue
                    log.warning("터널 연결 거절(HTTP %d) — 다시 시도해요", status)
                except (OSError, InvalidHandshake, asyncio.TimeoutError, ConnectionClosed) as e:
                    log.warning("터널 연결 실패(%s) — 다시 시도해요", type(e).__name__)
                finally:
                    self.connected.clear()
                    if self.lab_config is not None:
                        self.lab_config = None
                        await self._notify_config(None)
                if close_code == CLOSE.revoked:
                    if close_reason != "expired" or not self._can_reregister():
                        return "revoked"
                    await self._reregister(attempt)
                    attempt += 1
                    continue
                if close_code == CLOSE.replaced:
                    replaced += 1
                    if replaced >= MAX_REPLACED_STREAK:
                        log.error("다른 PC 가 이 자리의 토큰으로 연결하고 있어요(연속 %d번 밀려남). 그 PC 의 client 를 끄거나, 이 PC 에서 `axlab client leave` 뒤 다시 join 하세요.", replaced)
                        return "replaced"
                elif close_code is not None:
                    replaced = 0
                    if time.monotonic() - started >= self.stable_secs:
                        attempt = 0
                if self._stop.is_set():
                    break
                log.info("터널이 끊겼어요(코드 %s) — 다시 붙어요", close_code)
                await self._sleep(self._delay(attempt))
                attempt += 1
            return "stopped"
        finally:
            await self.proxy.close()

    async def _notify_config(self, cfg: Optional[dict]) -> None:
        try:
            await self.ide.on_config(cfg)
        except Exception:
            log.exception("on_config handler failed")

    async def _serve(self, ws: ClientConnection) -> Optional[str]:
        result: dict[str, str] = {}

        async def on_config(f: dict) -> None:
            if f["protocol"] != PROTOCOL_VERSION:
                log.error("server 터널 규약(%s)이 이 client(%s)와 달라요 — client 를 서버 버전에 맞춰 다시 설치하세요", f["protocol"], PROTOCOL_VERSION)
                result["stop"] = "protocol"
                await ws.close(1000, "protocol mismatch")
                return
            self.lab_config = {"labOrigin": f["labOrigin"], "ide": f["ide"], "protocol": f["protocol"]}
            await self.ide.on_config(self.lab_config)

        async def on_seat(seat: Optional[dict]) -> None:
            was = self.seat
            self.seat = seat
            if seat is not None:
                self.seated.set()
            else:
                self.seated.clear()
            if seat is not None and not self.cfg.paired:
                self.cfg.paired = True
                if self.on_paired:
                    self.on_paired(self.cfg)
            await self.ide.on_seat(seat)
            if was is not None and seat is None and self.on_unseated:
                await self.on_unseated()

        async def on_course(frame: dict) -> None:
            if self.seat is None:
                return  # 앉은 사람이 없으면 받을 사람도 없다(server 는 착석한 자리에만 보낸다)
            handler = getattr(self.ide, "on_course", None)
            if handler is not None:
                await handler(frame)

        link = Link(ws, self.proxy, on_config, on_seat, on_course=on_course, request_idle=self.request_idle)
        self.connects += 1
        self.connected.set()
        # 연결됐다는 한 줄(교육생 확인용 — CI 설치 시험도 이 줄로 연결을 확인한다: scripts/ci/install-e2e.mjs)
        log.info("강사 서버와 실습 연결이 됐어요.")
        stop_task = asyncio.ensure_future(self._stop.wait())
        serve_task = asyncio.ensure_future(link.serve([self._stats_loop(link)]))
        try:
            await asyncio.wait([stop_task, serve_task], return_when=asyncio.FIRST_COMPLETED)
            if self._stop.is_set() and not serve_task.done():
                await ws.close(1000, "client stop")
                await serve_task
                return "stopped"
            serve_task.result()
        except ConnectionClosed:
            pass
        finally:
            self.seat = None
            self.seated.clear()
            stop_task.cancel()
            serve_task.cancel()
            await asyncio.gather(stop_task, serve_task, return_exceptions=True)
        return result.get("stop")

    async def _stats_loop(self, link: Link) -> None:
        # 앉아 있는 동안만: 앉으면 첫 보고 1번, 이후 stats_interval 마다 보되 바뀌었을 때만·stats_min_interval 보다 자주는 안 보낸다.
        # 프레임이 server 한도(MAX_STATS_BYTES)를 넘으면 보내지 않는다.
        last: Optional[dict] = None
        sent_at = float("-inf")
        while True:
            if not self.seated.is_set():
                last = None
                await self.seated.wait()
            try:
                cur = await self.sampler(self.ide.status())
                report = getattr(self.ide, "course_report", None)
                if cur is not None and callable(report):
                    cur = {**cur, **report()}  # 실습 패키지 상태·자료 결과(SeatIde)
            except Exception:
                log.debug("stats sample failed", exc_info=True)
                cur = None
            if cur is not None and self.seated.is_set() and stats_mod.changed(last, cur) and time.monotonic() - sent_at >= self.stats_min_interval:
                try:
                    link.send({"t": "stats", **cur})
                    last, sent_at = cur, time.monotonic()
                except FrameTooLarge:
                    log.debug("stats frame too large — skipped")
            try:
                await asyncio.wait_for(self._stats_wake.wait(), self.stats_interval)
            except asyncio.TimeoutError:
                continue
            self._stats_wake.clear()
            # 깨웠어도 server 가 버리는 최소 간격보다 자주는 보내지 않는다 — 남은 만큼 기다렸다 보낸다
            wait = self.stats_min_interval - (time.monotonic() - sent_at)
            if wait > 0:
                await asyncio.sleep(wait)
