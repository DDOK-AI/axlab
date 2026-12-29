"""`axlab client join|status|leave` (그리고 `axlab join` 줄임) — 교육생 PC 의 자리 client.

서버 주소는 항상 join 인자에서 온다(기본 서버 주소 없음). device 토큰은 화면·로그에 찍지 않는다.
"""

from __future__ import annotations

import argparse
import asyncio
import functools
import logging
import signal
import sys
import webbrowser
from pathlib import Path
from collections.abc import Sequence
from typing import Callable, Optional

import aiohttp

from axlab.console import safe_console

from . import config as cfgmod
from .config import ClientConfig, ConfigError, normalize_server
from . import ide_codeserver, ide_jupyter, ide_vscode
from . import log as logmod
from .course_apply import CourseSync
from .ide_base import ENV_NAME, IdeAdapter
from .localproxy import IdeProvider, StaticIde
from .register import Api, IncompatibleServer, ServerError, Unauthorized, check_version
from .seat import SeatIde
from .tunnel import TunnelClient

IDES = ("jupyter", "code-server", "vscode")
log = logging.getLogger("axlab.client")

EXIT_OK = 0
EXIT_ERROR = 1
EXIT_INCOMPATIBLE = 2
EXIT_REVOKED = 3


def add_join_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("server", help="서버 주소 (예: http://192.168.0.10:3000)")
    p.add_argument("--ide", choices=IDES, default=None, help="이 자리에서 쓸 IDE (기본: 설치된 것 — jupyter 먼저)")
    p.add_argument("--name", help="자리 이름 (기본: 컴퓨터 이름)")
    p.add_argument("--ide-port", type=int, help=argparse.SUPPRESS)  # 이미 127.0.0.1 에 떠 있는 IDE 로 중계(개발용 — IDE 어댑터 전)
    p.add_argument("--no-browser", action="store_true", help="페어링 주소를 브라우저로 열지 않고 출력만")
    p.add_argument(
        "--pass-env",
        action="append",
        default=[],
        metavar="NAME",
        type=_env_name,
        help="이 환경 변수를 IDE·커널에 넘김(여러 번 — 예: SSL_CERT_FILE, REQUESTS_CA_BUNDLE, HTTPS_PROXY). 비밀은 넘기지 마세요",
    )


def _env_name(v: str) -> str:
    if not ENV_NAME.fullmatch(v):
        raise argparse.ArgumentTypeError(f"환경 변수 이름이 아니에요: {v!r} (값 없이 이름만)")
    return v


def add_parser(sub: argparse._SubParsersAction) -> None:
    c = sub.add_parser("client", help="교육생 PC: 자리 등록·실습 연결")
    csub = c.add_subparsers(dest="client_cmd", required=True)
    add_join_args(csub.add_parser("join", help="서버에 자리를 등록하고 실습 연결을 유지"))
    csub.add_parser("status", help="이 PC 의 자리 정보")
    csub.add_parser("leave", help="자리 폐기(토큰 무효)")


class IdeChoiceError(Exception):
    pass


def choose_ide(flag: Optional[str]) -> str:
    """--ide > 자동 감지(client extra 의 jupyter 먼저 → VS Code `code` → code-server). 고른 IDE 를 이 PC 에서 못 쓰면 IdeChoiceError(안내 문구).
    (과정 설정 ide 는 server 가 cfg 에 아직 null 만 보낸다 — 생기면 여기서 --ide 다음 순위로.)"""
    if flag is None:
        if ide_jupyter.available():
            return "jupyter"
        if ide_vscode.code_binary():
            return "vscode"
        if sys.platform != "win32" and ide_codeserver.codeserver_binary():
            return "code-server"
        raise IdeChoiceError(ide_jupyter.UNAVAILABLE)
    if flag == "jupyter" and not ide_jupyter.available():
        raise IdeChoiceError(ide_jupyter.UNAVAILABLE)
    if flag == "vscode" and not ide_vscode.code_binary():
        raise IdeChoiceError(ide_vscode.UNAVAILABLE)
    if flag == "code-server":
        if sys.platform == "win32":
            raise IdeChoiceError(ide_codeserver.UNSUPPORTED_OS)
        if not ide_codeserver.codeserver_binary():
            raise IdeChoiceError(ide_codeserver.UNAVAILABLE)
    return flag


def adapter_factory(ide: str, pass_env: Sequence[str] = ()) -> Callable[[], IdeAdapter]:
    cls = {"jupyter": ide_jupyter.JupyterIde, "vscode": ide_vscode.VscodeIde, "code-server": ide_codeserver.CodeServerIde}[ide]
    return functools.partial(cls, pass_env=tuple(pass_env))


# 착석 고지: 앉으면 그 과정의 강사·보조강사가 이 PC 의 실습 환경(이 사람 OS 계정 권한의 코드·터미널)을 열 수 있다.
# 서버 페어 화면·/join 스크립트(src/lib/seats.ts SEAT_REMOTE_ACCESS_NOTICE)와 같은 문장 — tests/fixtures/tunnel-frames.json 으로 묶음.
REMOTE_ACCESS_NOTICE = "자리에 앉으면 이 과정의 강사·보조강사가 이 PC 의 실습 환경(코드·터미널)을 내 계정 권한으로 열어 볼 수 있어요."


def _say(msg: str) -> None:
    print(msg, flush=True)


def _open(url: str, enabled: bool) -> None:
    _say(f"\n  브라우저에서 로그인하고 이 자리에 앉으세요 →  {url}\n  ! {REMOTE_ACCESS_NOTICE}\n")
    if enabled:
        try:
            webbrowser.open(url)
        except Exception:  # 브라우저 없는 환경 — 주소는 이미 출력했다
            pass


def setup_logging(verbose: bool = False, *, log_file: bool = False) -> None:
    """화면(stderr) 로그 + (join) 회전 파일 ~/axlab/.logs/client.log — 둘 다 비밀값 가림(log.py)"""
    safe_console()
    logging.basicConfig(level=logging.DEBUG if verbose else logging.INFO, format="%(message)s", stream=sys.stderr)
    logmod.redact_handlers()
    if log_file:
        logmod.add_file_log(level=logging.DEBUG if verbose else logging.INFO)
    # websockets·aiohttp 의 DEBUG 로그에는 요청 머리글(Authorization)이 찍힌다 — 항상 막는다
    for name in ("websockets", "aiohttp"):
        logging.getLogger(name).setLevel(logging.WARNING)


async def join(
    server_raw: str,
    *,
    ide: Optional[str] = None,
    name: Optional[str] = None,
    ide_port: Optional[int] = None,
    open_browser: bool = True,
    path: Optional[Path] = None,
    tunnel_factory: Callable[..., TunnelClient] = TunnelClient,
    on_tunnel: Optional[Callable[[TunnelClient], None]] = None,
    ide_factory: Optional[Callable[[], IdeAdapter]] = None,
    workspace_root: Optional[Path] = None,
    pass_env: Sequence[str] = (),
) -> int:
    try:
        server = normalize_server(server_raw)
    except ConfigError as e:
        _say(str(e))
        return EXIT_ERROR
    if ide_port is None and ide_factory is None:
        try:
            ide = choose_ide(ide)
        except IdeChoiceError as e:
            _say(str(e))
            return EXIT_ERROR
        ide_factory = adapter_factory(ide, pass_env)
    ide = ide or "jupyter"
    try:
        async with Api(server) as api:
            note = check_version(await api.version(), server=server)
            if note:
                _say(note)
            cfg = cfgmod.load(path)
            url = None
            if cfg is not None and cfg.server == server:
                try:
                    url = await api.pair_code(cfg.token, ide)
                except Unauthorized:
                    cfg = None  # 폐기·만료된 자리 → 새로 등록
            else:
                cfg = None
            if cfg is None:
                cfg, url = await api.register(name=name, ide=ide)
                cfgmod.save(cfg, path)
            elif (name and name != cfg.name) or ide != cfg.ide:
                cfg.name, cfg.ide = name or cfg.name, ide
                cfgmod.save(cfg, path)
    except IncompatibleServer as e:
        _say(str(e))
        return EXIT_INCOMPATIBLE
    except (ServerError, aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
        _say(f"서버에 연결하지 못했어요({server}): {e}")
        return EXIT_ERROR

    logmod.register_secret(cfg.token)
    log.info("서버 %s · 자리 %s · IDE %s", server, cfg.lab_id, ide)
    _say(f"자리 {cfg.lab_id} 를 {server} 에 등록했어요.")
    _open(url, open_browser)

    provider: IdeProvider
    if ide_port is not None or ide_factory is None:
        provider = StaticIde(ide_port)
    else:
        # .env·실습 자료(course 프레임) — 토큰은 부를 때마다 지금 값(다시 등록하면 바뀐다)
        provider = SeatIde(ide_factory, cfg.lab_id, root=workspace_root, course=CourseSync(server, lambda: tunnel.cfg.token), ide_name=ide)

    async def reregister() -> ClientConfig:
        async with Api(server) as api:
            new, new_url = await api.register(name=name or cfg.name or None, ide=ide)
        logmod.register_secret(new.token)
        cfgmod.save(new, path)
        if isinstance(provider, SeatIde):
            provider.set_lab_id(new.lab_id)
        _open(new_url, open_browser)
        return new

    async def on_unseated() -> None:
        # 앉아 있던 사람이 나갔다 → 다음 사람용 새 페어 코드
        try:
            async with Api(server) as api:
                _open(await api.pair_code(tunnel.cfg.token), open_browser)
        except Exception as e:
            log.warning("새 페어 코드를 받지 못했어요: %s", e)

    tunnel = tunnel_factory(
        cfg,
        provider,
        reregister=reregister,
        on_paired=lambda c: cfgmod.save(c, path),
        on_unseated=on_unseated,
    )
    if on_tunnel:
        on_tunnel(tunnel)
    _say(f"실습 연결을 유지하는 중이에요 — IDE {ide} (끝내려면 Ctrl+C).")
    stop_signals = _install_stop_signals(tunnel)
    try:
        result = await tunnel.run()
    finally:
        # Ctrl+C(취소)·폐기·멈춤 어느 쪽이든 IDE 트리를 끈다
        _remove_stop_signals(stop_signals)
        if isinstance(provider, SeatIde):
            await provider.close()
    if result == "revoked":
        cfgmod.remove(path)
        _say("이 자리가 폐기됐어요. 다시 쓰려면 join 을 다시 실행하세요.")
        return EXIT_REVOKED
    if result == "protocol":
        return EXIT_INCOMPATIBLE
    if result == "replaced":
        _say("다른 PC 가 이 자리로 연결하고 있어 멈췄어요.")
        return EXIT_ERROR
    return EXIT_OK


def _install_stop_signals(tunnel: TunnelClient) -> list[int]:
    """TERM·HUP(터미널 창 닫기) → 정상 멈춤(IDE 정리). Windows 는 asyncio 신호 처리가 없다 — 경비(ide_guard)가 뒤처리."""
    if sys.platform == "win32":
        return []
    loop = asyncio.get_running_loop()
    installed = []
    for sig in (signal.SIGTERM, signal.SIGHUP):
        try:
            loop.add_signal_handler(sig, tunnel.stop)
            installed.append(sig)
        except (NotImplementedError, RuntimeError, ValueError):
            pass
    return installed


def _remove_stop_signals(sigs: list[int]) -> None:
    loop = asyncio.get_running_loop()
    for sig in sigs:
        loop.remove_signal_handler(sig)


async def status(path: Optional[Path] = None) -> int:
    cfg = cfgmod.load(path)
    if cfg is None:
        _say("이 PC 에 등록된 자리가 없어요. `axlab client join <서버주소>` 로 등록하세요.")
        return EXIT_OK
    _say(f"서버    {cfg.server}\n자리    {cfg.lab_id}  {cfg.name}\nIDE     {cfg.ide}\n페어링  {'됨' if cfg.paired else '아직'}\n설정    {path or cfgmod.config_path()}")
    try:
        async with Api(cfg.server) as api:
            info = await api.version()
        _say(f"서버 버전 {info.get('version')} (터널 규약 {info.get('protocol')})")
    except Exception as e:
        _say(f"서버에 연결하지 못했어요: {e}")
    return EXIT_OK


async def leave(path: Optional[Path] = None) -> int:
    """자리 폐기: server 가 토큰을 무효로 하고 터널을 4001 로 끊는다(돌고 있는 join 은 멈추고 IDE 를 끈다)."""
    cfg = cfgmod.load(path)
    if cfg is None:
        _say("이 PC 에 등록된 자리가 없어요.")
        return EXIT_OK
    try:
        async with Api(cfg.server) as api:
            await api.leave(cfg.token)
    except Unauthorized:
        pass  # 이미 폐기·만료
    except (ServerError, aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
        _say(f"서버에 연결하지 못해 자리를 폐기하지 못했어요: {e}")
        return EXIT_ERROR
    cfgmod.remove(path)
    _say("자리를 폐기했어요.")
    return EXIT_OK


def run(args: argparse.Namespace) -> int:
    cmd = getattr(args, "client_cmd", None) or "join"
    setup_logging(getattr(args, "verbose", False), log_file=cmd == "join")
    try:
        if cmd == "join":
            return asyncio.run(
                join(args.server, ide=args.ide, name=args.name, ide_port=args.ide_port, open_browser=not args.no_browser, pass_env=args.pass_env)
            )
        if cmd == "status":
            return asyncio.run(status())
        if cmd == "leave":
            return asyncio.run(leave())
    except KeyboardInterrupt:
        return 130
    return EXIT_ERROR
