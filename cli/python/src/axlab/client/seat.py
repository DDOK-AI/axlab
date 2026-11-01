"""착석 → IDE — 터널의 IdeProvider 구현. 앉은 사람 폴더에서 IDE 하나를 띄우고, 사람이 바뀌면 바꾼다.

- 원하는 상태 = (과정 slug, 사람 slug, labOrigin). 착석이 없거나 labOrigin 을 모르면 IDE 없음.
  (LAN 은 착석이 끝나면 포트를 반납하며 labOrigin null cfg 를, 다음 착석 뒤 새 포트 cfg 를 보낸다 — seat 다음에 cfg 가 온다.)
- 전환은 일꾼 태스크 하나만 한다(직렬): 끄고 나서 켠다 → IDE 가 둘 뜨는 순간이 없다. 시작 중에 원하는 상태가 바뀌면
  그 시작을 취소(띄우던 프로세스는 끈다)하고 새 상태로 간다. 짧게(settle) 기다려 seat·cfg 연달아 오는 것을 한 번에 처리한다.
- target() 은 떠 있는 IDE 가 **지금** 원하는 상태의 것일 때만 돌려준다 — A→B 로 바뀐 직후, A 의 IDE 가 아직 꺼지는 중이어도
  B 의 요청은 A 의 IDE 로 가지 않는다(503).
- 터널이 끊겨 on_config(None) 이 오면 IDE 는 그대로 둔다(Wi-Fi 흔들림·절전에 커널을 잃지 않게). 재연결하면 server 가 cfg·seat 를
  다시 보내고 그때 맞춘다.
- IDE 가 스스로 죽으면 다시 띄운다(실패가 이어지면 1→30초 간격). 설치 안 됨(IdeUnavailable)은 상태가 바뀔 때까지 다시 하지 않는다.
- close(): 일꾼을 멈추고 IDE 트리를 끈다(Ctrl+C·leave·폐기 — cli.join 이 늘 부른다).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

from .ide_base import IdeAdapter, IdeUnavailable
from .localproxy import IdeTarget
from .workspace import WorkspaceError, workspace_for

log = logging.getLogger("axlab.client")

SETTLE = 0.3
CHECK_INTERVAL = 2.0
RETRY_MAX = 30.0


@dataclass(frozen=True)
class Want:
    course_slug: str
    user_slug: str
    lab_origin: str


@dataclass
class Running:
    want: Want
    adapter: IdeAdapter
    target: IdeTarget
    workdir: Path


Materials = Callable[[dict, Path], Awaitable[None]]


class SeatIde:
    def __init__(
        self,
        factory: Callable[[], IdeAdapter],
        lab_id: str,
        *,
        root: Optional[Path] = None,
        materials: Optional[Materials] = None,
        settle: float = SETTLE,
        check_interval: float = CHECK_INTERVAL,
        retry_max: float = RETRY_MAX,
    ):
        self.factory = factory
        self.base_path = f"/lab/{lab_id}/"
        self.root = root
        # 과정 자료·.env "없는 파일만" 풀기 자리 — server API 가 생기면 여기에 꽂는다(IDE 시작 전에 사람 폴더로 부른다)
        self.materials = materials
        self.settle = settle
        self.check_interval = check_interval
        self.retry_max = retry_max
        self.seat: Optional[dict[str, str]] = None
        self.lab_origin: Optional[str] = None
        self.running: Optional[Running] = None
        self.error: Optional[str] = None
        self._starting: Optional[tuple[Want, asyncio.Task]] = None
        self._stopping: Optional[asyncio.Task] = None
        self._wake = asyncio.Event()
        self._worker: Optional[asyncio.Task] = None
        self._closed = False
        self._failures = 0
        self._gave_up: Optional[Want] = None  # 설치 안 됨 — 이 상태로는 다시 하지 않는다
        self._last_want: Optional[Want] = None

    def set_lab_id(self, lab_id: str) -> None:
        """다시 등록해 자리 id 가 바뀌었다(한 번도 앉지 않은 자리만 — IDE 는 아직 없다)"""
        self.base_path = f"/lab/{lab_id}/"

    # ── IdeProvider ──

    def want(self) -> Optional[Want]:
        s = self.seat
        if s is None or not self.lab_origin:
            return None
        return Want(s.get("courseSlug", ""), s.get("userSlug", ""), self.lab_origin)

    def target(self) -> Optional[IdeTarget]:
        r = self.running
        if r is None or r.want != self.want() or not r.adapter.healthy():
            return None
        return r.target

    def status(self) -> str:
        if self.target() is not None:
            return "running"
        if self._starting is not None:
            return "starting"
        return "error" if self.error else "stopped"

    async def on_config(self, cfg: Optional[dict[str, Any]]) -> None:
        if cfg is None:
            return  # 터널 끊김 — IDE 는 그대로
        # null = 지금 실습 출처 없음(LAN: 착석이 끝나 포트를 반납). 지난 값을 들고 있으면 다음 사람(B)의 IDE 를 앞사람(A)의
        # 출처(다른 포트)로 띄우게 된다 — 지우고, B 의 착석 뒤 server 가 새 포트로 보내는 cfg 를 기다린다.
        self.lab_origin = cfg.get("labOrigin") or None
        self._changed()

    async def on_seat(self, seat: Optional[dict[str, str]]) -> None:
        self.seat = seat
        self._changed()

    # ── 수명 ──

    async def close(self) -> None:
        self._closed = True
        w, self._worker = self._worker, None
        if w is not None:
            w.cancel()
            await asyncio.gather(w, return_exceptions=True)
        await self._stop_running()
        if self._stopping is not None:
            await asyncio.gather(self._stopping, return_exceptions=True)

    def _changed(self) -> None:
        if self._closed:
            return
        want = self.want()
        if self._starting is not None and self._starting[0] != want and not self._starting[1].cancelling():
            # 시작 중인 IDE 는 이제 필요 없다 — 띄우던 것은 adapter.start 가 끝까지 끈다(취소는 한 번만: 끄는 중에 또 끊지 않게)
            self._starting[1].cancel()
        self._wake.set()
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._run())

    async def _run(self) -> None:
        while not self._closed:
            try:
                await asyncio.wait_for(self._wake.wait(), self.check_interval)
                await asyncio.sleep(self.settle)  # seat·cfg 가 연달아 오면 한 번에
            except asyncio.TimeoutError:
                pass
            self._wake.clear()
            try:
                await self._reconcile()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("IDE 전환 중 오류")

    async def _reconcile(self) -> None:
        want = self.want()
        if want != self._last_want:  # 다른 사람·출처 — 앞 상태의 실패 횟수·포기를 물려받지 않는다
            self._last_want, self._failures, self._gave_up = want, 0, None
        r = self.running
        if r is not None and r.want == want:
            if r.adapter.healthy():
                return
            log.warning("IDE(%s)가 멈췄어요 — 다시 띄워요", getattr(r.adapter, "name", "ide"))
            self._failures += 1
        if r is not None:
            await self._stop_running()
        if want is None:
            self.error = None
            return
        if want == self._gave_up:
            return
        if self._failures:
            delay = min(self.retry_max, 2 ** (min(self._failures, 6) - 1))
            try:
                await asyncio.wait_for(self._wake.wait(), delay)  # 그사이 상태가 바뀌면 바로
                return  # 다음 바퀴에서 새 상태로
            except asyncio.TimeoutError:
                pass
        await self._start(want)

    async def _start(self, want: Want) -> None:
        assert self.seat is not None
        seat = dict(self.seat)
        try:
            workdir = workspace_for(seat, self.root)
        except (WorkspaceError, OSError) as e:
            self.error = str(e)
            self._gave_up = want
            log.error("작업 폴더를 만들지 못했어요: %s", e)
            return
        adapter = self.factory()
        task = asyncio.create_task(self._start_adapter(adapter, seat, workdir, want))
        self._starting = (want, task)
        try:
            await asyncio.wait([task])
        except asyncio.CancelledError:
            # 일꾼이 멈춘다(close) — 띄우던 IDE 를 끝까지 끄고 나간다
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            raise
        finally:
            self._starting = None
        if task.cancelled():
            return  # 상태가 바뀌어 취소 — 다음 바퀴에서 새 상태로
        e = task.exception()
        if e is None:
            self.running = Running(want, adapter, task.result(), workdir)
            self.error = None
            self._failures = 0
            log.info("IDE(%s)를 %s 에서 띄웠어요", getattr(adapter, "name", "ide"), workdir)
            return
        self.error = str(e)
        if isinstance(e, IdeUnavailable):
            self._gave_up = want
            log.error("%s", e)
        else:
            self._failures += 1
            log.warning("IDE 를 띄우지 못했어요(%s) — 잠시 뒤 다시 시도해요", e)

    async def _start_adapter(self, adapter: IdeAdapter, seat: dict, workdir: Path, want: Want) -> IdeTarget:
        if self.materials is not None:
            try:
                await self.materials(seat, workdir)
            except Exception:
                log.warning("실습 자료를 받지 못했어요 — IDE 는 그대로 띄워요", exc_info=True)
        return await adapter.start(workdir, self.base_path, want.lab_origin)

    async def _stop_running(self) -> None:
        """떠 있는 IDE 를 끈다. 끄는 도중 일꾼이 취소돼도 끄기는 끝까지 간다(close 가 _stopping 을 기다린다)."""
        r, self.running = self.running, None
        if r is not None:
            self._stopping = asyncio.ensure_future(r.adapter.stop())
        if self._stopping is not None:
            await asyncio.shield(self._stopping)
            self._stopping = None
