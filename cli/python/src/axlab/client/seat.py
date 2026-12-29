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

course 프레임(.env·실습 자료 — course_apply.CourseSync):
- 프레임은 받은 순간 앉아 있던 사람의 것으로 묶는다(server 는 그 사람의 seat 다음에 보낸다 — mux 가 같은 줄에서 순서대로 넘긴다).
  사람이 바뀌면 묶인 프레임을 버린다 → 앞사람의 env·자료가 다음 사람 폴더·IDE 로 가지 않는다.
- 적용은 course 일꾼 하나가 직렬로, 그 프레임이 묶인 사람의 폴더에. 사람이 바뀌거나 아무도 없게 되면 앞사람의 적용(받기·풀기)을
  취소한다 — 다음 사람이 앞사람의 큰 자료 받기를 기다리지 않게(취소돼도 앞사람 폴더에만 쓰고, 임시 파일은 지운다).
- 적용됨 표시는 성공했을 때만. 잠시의 실패(네트워크·5xx·.env 를 다른 프로그램이 잡음)는 같은 프레임으로 다시(5→15→60초, 그 뒤 5분마다),
  새 프레임·착석이 오면 그것부터. 다시 해도 같은 결과일 실패(묶음 검사·해시 불일치·404)는 새 프레임을 기다린다.
- IDE 시작 전 한 번: 그 사람의 첫 적용이 끝나기를 course_wait 초까지 기다리고(자료가 크거나 느려도 IDE 는 연다),
  IDE 환경 변수 = 그 사람 프레임의 env(None 이면 그 사람 폴더의 관리 .env). 새 어댑터라 앞사람 변수는 없다.
- 교육생이 만든 .env 가 있으면 관리 값은 .env.axlab 에(course_apply) — 자리 카드에 한 줄(course_report env.file).
- 착석이 끝나면(사람 바뀜·아무도 없음·close) 앞사람의 관리 .env·.env.axlab 을 지우고 과정 커널 spec 의 env 를 뺀다(_scrub).
  WriteGate 는 지금 앉은 사람 폴더에만 열려 있어, 취소된 앞사람 적용의 늦은 쓰기 스레드가 지운 비밀 파일을 되살리지 못한다.
- 이후 갱신: .env·자료는 바로 반영. 떠 있는 IDE 의 환경은 바꿀 수 없어(다시 띄우면 커널을 잃는다) 그대로 두고 로그로 알린다 —
  다음 IDE 시작(다시 앉기·IDE 재시작·client 재시작)부터 새 값. Jupyter 는 과정 커널 spec 의 env 를 프레임마다 다시 써서
  새로 띄우거나 다시 시작한 커널부터 새 값.

실습 패키지(practice — practice_env):
- 프레임마다 한 번(같은 프레임의 다시 해 보기에는 다시 하지 않는다), .env·자료 적용보다 먼저: 과정 venv(`~/axlab/<과정>/.venv`)를
  ensure_course_venv 로 맞춘다 — 설치는 백그라운드라 IDE 시작을 붙들지 않는다. 사람이 바뀌어도 과정 venv 설치는 계속된다(과정 것).
- Jupyter: 과정 커널 spec(axlab-course)을 그 사람 데이터 폴더에 쓴다 — 설치가 끝나면(on_change) 지금 앉은 사람 것으로 다시 쓴다.
  VS Code·code-server: venv 가 준비되면 `.vscode/settings.json` 의 기본 인터프리터를 그 venv 로.
- 커널 python 은 쓸 수 있는 venv 가 있으면 다시 설치 중·실패 뒤에도 그 venv(이름은 늘 '과정 환경' — 상태는 대시보드로).
- 잠시의 설치 실패(인터넷·시간 초과)는 같은 목록으로 다시(course_retry 간격, 새 프레임이면 처음부터). 풀이가 없음·쓸 수 없는 요구사항·
  uv 없음·.venv 자리 문제는 다시 하지 않는다. 다른 과정으로 바뀌면 앞 과정 설치와 다시 해 보기를 멈춘다(같은 과정이면 계속).
- 상태(installing|ready|failed|none + 오류 한 줄, settings.json 을 못 읽으면 경고 한 줄)와 자료 결과(version·skipped·failed)는
  course_report() 로 stats 프레임에 실린다.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

from . import practice_env
from .course_apply import ENV_FALLBACK, CourseSync, MaterialsError, MaterialsResult, WriteGate, frame_env, learner_env, scrub_env_files
from .ide_base import IdeAdapter, IdeUnavailable
from .ide_jupyter import scrub_course_kernel, write_course_kernel
from .ide_vscode import set_interpreter
from .localproxy import IdeTarget
from .workspace import WorkspaceError, workspace_for, workspace_path

log = logging.getLogger("axlab.client")

SETTLE = 0.3
CHECK_INTERVAL = 2.0
RETRY_MAX = 30.0
COURSE_WAIT = 20.0  # IDE 시작 전 첫 course 적용(.env·자료)을 기다리는 최대 시간
COURSE_RETRY = (5.0, 15.0, 60.0, 300.0)  # 잠시의 실패 뒤 다시 해 보는 간격(마지막 값을 계속)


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
    env: dict[str, str]


SeatKey = tuple[str, str, str, str]


def seat_key(seat: Optional[dict[str, str]]) -> Optional[SeatKey]:
    if seat is None:
        return None
    return (seat.get("courseId", ""), seat.get("userId", ""), seat.get("courseSlug", ""), seat.get("userSlug", ""))


class SeatIde:
    def __init__(
        self,
        factory: Callable[[], IdeAdapter],
        lab_id: str,
        *,
        root: Optional[Path] = None,
        course: Optional[CourseSync] = None,
        course_wait: float = COURSE_WAIT,
        course_retry: Sequence[float] = COURSE_RETRY,
        ide_name: Optional[str] = None,
        uv: Optional[Path] = None,
        settle: float = SETTLE,
        check_interval: float = CHECK_INTERVAL,
        retry_max: float = RETRY_MAX,
    ):
        self.factory = factory
        self.base_path = f"/lab/{lab_id}/"
        self.root = root
        self.course = course
        self._gate = WriteGate()  # 비밀 파일(.env·커널 spec)은 지금 앉은 사람 폴더에만 쓴다
        if isinstance(course, CourseSync):
            course.gate = self._gate
        self._env_fallback = False  # 지금 앉은 사람 폴더에 교육생 .env 가 있어 .env.axlab 에 썼다(자리 카드 한 줄)
        # course_report 가 바뀔 만한 일(설치 시작·끝, 자료·.env 반영)이 생기면 부른다 — TunnelClient 가 stats 를 바로 보낸다
        self.report_listener: Optional[Callable[[], None]] = None
        self._scrub_tasks: set[asyncio.Future] = set()  # 끝난 착석의 비밀 파일 정리
        self.course_wait = course_wait
        self.course_retry = tuple(course_retry)
        self._course_wake = asyncio.Event()  # 새 프레임 — 다시 해 보기 기다림을 깬다
        self._course_old: set[asyncio.Task] = set()  # 취소한 앞사람 적용(정리가 끝나기를 close 가 기다린다)
        self.materials: Optional[MaterialsResult] = None  # 지금 앉은 사람의 마지막 자료 결과(자원 보고)
        self.ide_name = ide_name  # jupyter | vscode | code-server — 과정 venv 를 어디에 이을지
        self.uv = uv  # 없으면 practice_env.find_uv()
        self._practice_dir: Optional[Path] = None  # 지금 앉은 사람의 과정 폴더(practice 가 있는 프레임을 받았을 때)
        self._practiced: Optional[tuple[SeatKey, dict]] = None  # 패키지 단계를 마친 프레임
        self._course_dirs: set[Path] = set()  # 설치를 맡긴 과정 폴더(close 가 그 설치만 멈춘다)
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._link_warning: Optional[str] = None  # 지금 앉은 사람의 IDE 연결 경고(settings.json 을 못 읽음)
        self._practice_retry: Optional[asyncio.TimerHandle] = None  # 잠시의 설치 실패 뒤 다시 해 보기
        self._practice_attempt = 0
        self._practice_tasks: set[asyncio.Future] = set()  # 설치 뒤 다시 잇기·다시 해 보기
        self._stop_tasks: set[asyncio.Future] = set()  # 앞 과정 설치 멈추기
        self._frame: Optional[tuple[SeatKey, dict]] = None  # 지금 앉은 사람에게 온 마지막 course 프레임
        self._applied: Optional[tuple[SeatKey, dict]] = None  # 마지막으로 적용한 것(같은 객체면 다시 하지 않는다)
        self._course_ready = asyncio.Event()  # 지금 앉은 사람의 첫 적용이 끝났다(성공·실패)
        self._course_task: Optional[asyncio.Task] = None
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
        if seat_key(seat) != seat_key(self.seat):
            # 다른 사람(또는 아무도 없음) — 앞사람 프레임을 버린다. 재연결로 같은 착석이 다시 오면 그대로(곧 프레임도 다시 온다)
            self._frame = None
            self._course_ready = asyncio.Event()
            self.materials = None
            self._env_fallback = False
            old = self.seat
            self._gate.open_for(workspace_path(seat, self.root) if seat is not None else None)
            self._leave_practice(old, seat)
            self._cancel_course()
            if old is not None:
                self._spawn_scrub(old)
        self.seat = seat
        self._changed()

    async def on_course(self, frame: dict[str, Any]) -> None:
        key = seat_key(self.seat)
        if key is None or self.course is None or self._closed:
            return
        self._loop = asyncio.get_running_loop()
        self._frame = (key, frame)
        self._course_wake.set()
        if self._course_task is None or self._course_task.done():
            self._course_task = asyncio.create_task(self._course_loop())

    def _cancel_course(self) -> None:
        t, self._course_task = self._course_task, None
        if t is not None and not t.done():
            t.cancel()  # 받기는 바로, 풀기 스레드는 다음 항목·조각에서 멈춘다(apply_materials)
            self._course_old.add(t)
            t.add_done_callback(self._course_old.discard)

    async def _course_loop(self) -> None:
        attempt = 0
        last: Optional[tuple[SeatKey, dict]] = None
        while not self._closed:
            cur = self._frame
            if cur is None or cur is self._applied:
                return
            if cur is not last:
                attempt, last = 0, cur
            key, frame = cur
            seat = self.seat
            if seat is None or seat_key(seat) != key:
                return  # 그새 사람이 바뀌었다 — 새 사람의 프레임을 기다린다
            seat = dict(seat)
            ready = self._course_ready
            self._course_wake.clear()
            workdir: Optional[Path] = None
            ok, transient = False, False
            try:
                workdir = workspace_for(seat, self.root)
                if cur is not self._practiced:
                    self._practiced = cur
                    self._cancel_practice_retry(reset=True)  # 새 프레임 — 다시 해 보기 횟수를 처음부터
                    await self._apply_practice(key, workdir, frame)
                result = await self.course.apply(seat, workdir, frame)  # type: ignore[union-attr]
                fallback = await asyncio.to_thread(self._env_diverted, workdir)
                if seat_key(self.seat) == key:
                    if result is not None:
                        self.materials = result
                    self._env_fallback = fallback
                    self._report_changed()  # 설치 시작('설치 중')·자료 결과를 바로 대시보드로
                ok = True
            except asyncio.CancelledError:
                raise
            except WorkspaceError as e:
                log.warning("작업 폴더를 쓸 수 없어 과정 설정을 반영하지 못했어요(%s)", e)
            except MaterialsError as e:
                transient = e.transient
                log.warning("실습 자료·.env 를 반영하지 못했어요(%s)%s — IDE 는 그대로 써요", e, " — 잠시 뒤 다시 해 봐요" if transient else "")
            except Exception:
                transient = True
                log.warning("과정 설정을 반영하지 못했어요 — 잠시 뒤 다시 해 봐요", exc_info=True)
            ready.set()  # 실패해도 IDE 를 붙들지 않는다
            if not ok and transient:
                delay = self.course_retry[min(attempt, len(self.course_retry) - 1)]
                attempt += 1
                try:
                    await asyncio.wait_for(self._course_wake.wait(), delay)  # 새 프레임이 오면 바로
                except asyncio.TimeoutError:
                    pass
                continue
            self._applied = cur
            r = self.running
            if ok and r is not None and workdir is not None and r.workdir == workdir and frame_env(frame, workdir) != r.env:
                if self.ide_name == "jupyter":
                    log.info("환경 변수가 바뀌었어요 — .env 와 과정 커널에는 반영했어요(새로 띄우거나 다시 시작한 커널부터), 터미널에는 다음에 IDE 를 열 때 들어가요")
                else:
                    log.info("환경 변수가 바뀌었어요 — .env 에는 반영했고, 열린 IDE 에는 다음에 IDE 를 열 때 들어가요")

    # ── 실습 패키지(과정 venv) ──

    async def _apply_practice(self, key: SeatKey, workdir: Path, frame: dict[str, Any]) -> None:
        """과정 venv 를 맞추고(설치는 백그라운드) IDE 연결 파일을 쓴다 — 파일·PATH 일은 스레드에서. 실패해도 .env·자료 적용은 그대로."""
        practice = frame.get("practice")
        course_dir = workdir.parent
        packages: Optional[list[str]] = None
        if isinstance(practice, dict):
            raw = practice.get("packages")
            packages = [x for x in raw if isinstance(x, str)] if isinstance(raw, list) else []
            self._course_dirs.add(course_dir)
            self._practice_dir = course_dir
        else:
            self._practice_dir = None  # 실습 기능 꺼짐 — 상태를 보고하지 않는다
        if self._stop_tasks:  # 앞 과정 설치 멈춤이 끝난 뒤에(다시 그 과정으로 돌아온 경우 새 설치를 멈추지 않게)
            await asyncio.gather(*self._stop_tasks, return_exceptions=True)
        try:
            warning = await asyncio.to_thread(self._practice_sync, workdir, frame, packages)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.warning("과정 실습 환경을 준비하지 못했어요 — IDE 는 기본 Python 으로 써요", exc_info=True)
            return
        if seat_key(self.seat) == key:
            self._link_warning = warning

    def _practice_sync(self, workdir: Path, frame: dict[str, Any], packages: Optional[list[str]]) -> Optional[str]:
        """(스레드) ensure_course_venv + IDE 연결. 돌려주는 값 = 대시보드 경고 한 줄(없으면 None)"""
        course_dir = workdir.parent
        state = None
        if packages is not None:
            if self.uv is None:
                self.uv = practice_env.find_uv()  # 찾으면 기억한다(못 찾으면 다음 프레임에 다시)
            state = practice_env.ensure_course_venv(course_dir, packages, self.uv, on_change=self._practice_done)
        return self._link_ide(workdir, frame, state, course_dir)

    def _link_ide(self, workdir: Path, frame: dict[str, Any], state: Optional[practice_env.PracticeState], course_dir: Path) -> Optional[str]:
        """(스레드) Jupyter: 과정 커널 spec(이름은 늘 '과정 환경'). VS Code·code-server: 준비되면 기본 인터프리터.
        settings.json 을 읽을 수 없어 잇지 못하면 경고 한 줄을 돌려준다."""
        if self.ide_name == "jupyter":
            with self._gate.writing(workdir) as ok:
                if ok:  # 착석이 끝난 사람 폴더에는 키가 든 spec 을 다시 쓰지 않는다
                    write_course_kernel(workdir, practice_env.kernel_python(state, course_dir), frame_env(frame, workdir), practice_env.KERNEL_DISPLAY, course_venv=state is not None and state.state != "none")
        elif self.ide_name in ("vscode", "code-server") and state is not None and state.state == "ready" and state.python is not None:
            if set_interpreter(workdir, state.python) is None:
                return practice_env.VSCODE_SETTINGS_WARNING
        return None

    def _report_changed(self) -> None:
        cb = self.report_listener
        if cb is None:
            return
        try:
            cb()
        except Exception:
            log.debug("report listener failed", exc_info=True)

    def _practice_done(self, _state: practice_env.PracticeState) -> None:
        """설치 스레드에서 — 이벤트 루프로 넘긴다"""
        loop = self._loop
        if loop is None or self._closed:
            return
        try:
            loop.call_soon_threadsafe(self._report_changed)  # '준비됨'·'실패'를 바로
            loop.call_soon_threadsafe(self._spawn, self._after_install())
        except RuntimeError:
            pass  # 루프가 이미 닫힘(client 종료)

    def _spawn(self, coro) -> None:
        if self._closed:
            coro.close()
            return
        t = asyncio.ensure_future(coro)
        self._practice_tasks.add(t)
        t.add_done_callback(self._practice_tasks.discard)

    def _current_practice(self) -> Optional[tuple[SeatKey, dict, dict[str, str], Path]]:
        if self._closed or self._frame is None or self._practice_dir is None or self.seat is None:
            return None
        key, frame = self._frame
        if seat_key(self.seat) != key:
            return None
        return key, frame, dict(self.seat), self._practice_dir

    async def _after_install(self) -> None:
        """설치가 끝났다 — 지금 앉은 사람의 과정이면 커널·인터프리터를 다시 잇고, 잠시의 실패(인터넷·시간 초과)면 잠시 뒤 다시"""
        cur = self._current_practice()
        if cur is None:
            return
        key, frame, seat, course_dir = cur
        try:
            workdir = await asyncio.to_thread(workspace_for, seat, self.root)
            if workdir.parent != course_dir:
                return
            st = practice_env.practice_state(course_dir)
            warning = await asyncio.to_thread(self._link_ide, workdir, frame, st, course_dir)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.warning("과정 커널·인터프리터를 다시 잇지 못했어요", exc_info=True)
            return
        if seat_key(self.seat) != key or self._practice_dir != course_dir:
            return
        self._link_warning = warning
        if st is not None and st.state == "failed" and st.transient:
            self._schedule_practice_retry()
        elif st is not None and st.state == "ready":
            self._practice_attempt = 0

    def _schedule_practice_retry(self) -> None:
        if self._closed or self._loop is None:
            return
        self._cancel_practice_retry()
        delay = self.course_retry[min(self._practice_attempt, len(self.course_retry) - 1)]
        self._practice_attempt += 1
        log.info("실습 패키지 설치를 %.0f초 뒤에 다시 해 봐요", delay)
        self._practice_retry = self._loop.call_later(delay, lambda: self._spawn(self._retry_practice()))

    def _cancel_practice_retry(self, *, reset: bool = False) -> None:
        h, self._practice_retry = self._practice_retry, None
        if h is not None:
            h.cancel()
        if reset:
            self._practice_attempt = 0

    async def _retry_practice(self) -> None:
        self._practice_retry = None
        cur = self._current_practice()
        if cur is None:
            return
        key, frame, seat, course_dir = cur
        workdir = await asyncio.to_thread(workspace_for, seat, self.root)
        if workdir.parent == course_dir:
            await self._apply_practice(key, workdir, frame)

    def _leave_practice(self, _old: Optional[dict[str, str]], new: Optional[dict[str, str]]) -> None:
        """착석이 바뀜 — 앞사람 보고·다시 해 보기를 버린다. 다른 과정으로 바뀌면 앞 과정 설치도 멈춘다(같은 과정이면 계속 — 다음 사람이 쓴다)."""
        self._cancel_practice_retry(reset=True)
        self._link_warning = None
        self._practice_dir = None
        if new is None:
            return  # 아무도 없음 — 다음 사람이 같은 과정일 수 있어 설치는 계속
        others = [d for d in self._course_dirs if d.name != new.get("courseSlug")]  # 과정 폴더 이름 = courseSlug
        if not others:
            return
        self._course_dirs.difference_update(others)
        t = asyncio.ensure_future(asyncio.to_thread(practice_env.stop_installs, others))
        self._stop_tasks.add(t)
        t.add_done_callback(self._stop_tasks.discard)

    # ── 비밀 파일(.env·.env.axlab·커널 spec) ──

    @staticmethod
    def _env_diverted(workdir: Path) -> bool:
        """(스레드) 교육생 .env 가 있어 관리 값이 .env.axlab 에 있다"""
        return learner_env(workdir) and (workdir / ENV_FALLBACK).is_file()

    def _spawn_scrub(self, old: dict[str, str]) -> None:
        t = asyncio.ensure_future(self._scrub(old))
        self._scrub_tasks.add(t)
        t.add_done_callback(self._scrub_tasks.discard)

    async def _scrub(self, old: dict[str, str]) -> None:
        """착석이 끝난 사람 폴더의 비밀 파일 정리 — 실패해도 로그만(IDE·다음 착석은 그대로)"""
        path = workspace_path(old, self.root)
        if path is None:
            return
        try:
            await asyncio.to_thread(self._scrub_sync, path)
        except Exception:
            log.warning("앞사람 폴더의 .env·과정 커널을 정리하지 못했어요", exc_info=True)

    def _scrub_sync(self, workdir: Path) -> None:
        # 과정·사람 폴더가 링크면(누군가 바꿔 놓음) 건드리지 않는다 — 링크 너머 파일을 지우지 않게
        if workdir.parent.is_symlink() or workdir.is_symlink() or not workdir.is_dir():
            return
        with self._gate.scrubbing(workdir) as ok:
            if not ok:
                return  # 같은 사람이 그새 다시 앉았다
            n = scrub_env_files(workdir)
            k = scrub_course_kernel(workdir)
        if n or k:
            log.info("착석이 끝나 그 사람 폴더를 정리했어요(환경 변수 파일 %d개 지움, 과정 커널 환경 변수 %s)", n, "뺌" if k else "없음")

    def course_report(self) -> dict[str, Any]:
        """stats 프레임에 더할 값: practice {state, error?} · materials {version, skipped, failed} · env {file} (아는 것만)"""
        out: dict[str, Any] = {}
        if self._env_fallback:
            out["env"] = {"file": ENV_FALLBACK}
        if self._practice_dir is not None:
            st = practice_env.practice_state(self._practice_dir)
            if st is not None:
                out["practice"] = st.report()
                if st.state == "ready" and self._link_warning:
                    out["practice"]["warning"] = self._link_warning
        m = self.materials
        if m is not None:
            out["materials"] = {"version": m.version, "skipped": m.skipped, "failed": m.failed}
        return out

    # ── 수명 ──

    async def close(self) -> None:
        self._closed = True
        for t in (self._worker, self._course_task, *self._course_old):
            if t is not None:
                t.cancel()
                await asyncio.gather(t, return_exceptions=True)
        self._worker = self._course_task = None
        self._cancel_practice_retry()
        for t in list(self._practice_tasks):
            t.cancel()
        await asyncio.gather(*self._practice_tasks, *self._stop_tasks, return_exceptions=True)
        if self._course_dirs:
            await asyncio.to_thread(practice_env.stop_installs, sorted(self._course_dirs))
        await self._stop_running()
        if self._stopping is not None:
            await asyncio.gather(self._stopping, return_exceptions=True)
        # 앉아 있던 사람의 비밀 파일도 정리 — 다시 켜면 server 가 착석·프레임을 다시 보낸다
        self._gate.open_for(None)
        self._env_fallback = False
        if self.seat is not None:
            self._spawn_scrub(self.seat)
        await asyncio.gather(*self._scrub_tasks, return_exceptions=True)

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
            if not task.cancelled() and task.exception() is None:
                # 다 뜬 직후(running 으로 넘기기 전)에 취소가 왔다 — 이 IDE 는 아무도 끄지 않으니 여기서 끝까지 끈다(close 가 _stopping 을 기다린다)
                self._stopping = asyncio.ensure_future(adapter.stop())
                await asyncio.shield(self._stopping)
            raise
        finally:
            self._starting = None
        if task.cancelled():
            return  # 상태가 바뀌어 취소 — 다음 바퀴에서 새 상태로
        e = task.exception()
        if e is None:
            self.running = Running(want, adapter, task.result(), workdir, dict(getattr(adapter, "course_env", {}) or {}))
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
        if self.course is not None:
            key = seat_key(seat)
            ready = self._course_ready
            try:
                await asyncio.wait_for(ready.wait(), self.course_wait)
            except asyncio.TimeoutError:
                log.info("과정 설정(.env·실습 자료)을 아직 다 받지 못했어요 — IDE 를 먼저 열어요")
            frame = self._frame[1] if self._frame is not None and self._frame[0] == key else None
            # 이 사람 프레임의 env 만(없으면 빈 값) — 어댑터는 착석마다 새로 만든다(앞사람 값이 남아 있지 않다)
            adapter.course_env = frame_env(frame, workdir) if frame is not None else {}
        return await adapter.start(workdir, self.base_path, want.lab_origin)

    async def _stop_running(self) -> None:
        """떠 있는 IDE 를 끈다. 끄는 도중 일꾼이 취소돼도 끄기는 끝까지 간다(close 가 _stopping 을 기다린다)."""
        r, self.running = self.running, None
        if r is not None:
            self._stopping = asyncio.ensure_future(r.adapter.stop())
        if self._stopping is not None:
            await asyncio.shield(self._stopping)
            self._stopping = None
