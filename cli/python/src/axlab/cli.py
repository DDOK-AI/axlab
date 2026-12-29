import argparse
from pathlib import Path

from axlab import __version__
from axlab import server as server_mod
from axlab.console import safe_console

_NEED_CLIENT = f'교육생 PC 기능은 client 확장이 필요해요 — 강사 화면의 한 줄 명령(curl -fsSL <서버주소>/join | sh)을 실행하거나: uvx "axlab[client]=={__version__}" join <서버주소>'
_NEED_SERVER = f'강사 PC 서버는 server 확장이 필요해요: uvx --python ">=3.11,<3.15" "axlab[server]=={__version__}"'
_HINTS = f"""AXLAB {__version__} — 실시간 강의·실습 학습 지원 플랫폼

  강사 PC(서버)    uvx --python ">=3.11,<3.15" "axlab[server]=={__version__}"
  교육생 PC        curl -fsSL http://<강사PC주소>:<포트>/join | sh
                   (Windows PowerShell: irm http://<강사PC주소>:<포트>/join.ps1 | iex)

자세히: axlab --help"""


def _client_cli():
    try:
        from axlab.client import cli as client_cli
    except ImportError:  # extras 없이 설치됨(aiohttp·websockets 없음)
        return None
    return client_cli


def _add_server_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--port", type=int, default=None, help="포트(기본 3000, 환경 변수 PORT)")
    p.add_argument("--host", default=None, help="바인드 주소(기본 0.0.0.0, 환경 변수 HOST)")
    p.add_argument("--data-dir", type=Path, default=None, help="데이터 폴더(기본 ~/axlab-data, 환경 변수 AXLAB_DATA_DIR)")


def _run_server(port=None, host=None, data_dir=None) -> int:
    if not server_mod.available():
        print(_NEED_SERVER)
        return 1
    return server_mod.run(port=port, host=host, data_dir=data_dir)


def main(argv=None):
    safe_console()  # 강사 PC 서버·교육생 client 모두 — 파이프로 넘긴 Windows 화면에서 한국어 출력이 죽지 않게
    parser = argparse.ArgumentParser(prog="axlab", description="AXLAB 학습 지원 플랫폼 CLI")
    parser.add_argument("--version", action="version", version=f"axlab {__version__}")
    parser.add_argument("-v", "--verbose", action="store_true", help=argparse.SUPPRESS)
    sub = parser.add_subparsers(dest="cmd")
    _add_server_args(sub.add_parser("server", help="강사 PC: AXLAB 서버 실행 (axlab[server] 필요)"))
    client_cli = _client_cli()
    if client_cli is not None:
        client_cli.add_parser(sub)
        client_cli.add_join_args(sub.add_parser("join", help="= axlab client join"))
    else:
        sub.add_parser("client", help="교육생 PC: 자리 등록·실습 연결 (axlab[client] 필요)").add_argument("rest", nargs=argparse.REMAINDER)
        sub.add_parser("join", help="= axlab client join (axlab[client] 필요)").add_argument("rest", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)

    if args.cmd in ("client", "join"):
        if client_cli is None:
            print(_NEED_CLIENT)
            return 1
        return client_cli.run(args)
    if args.cmd == "server":
        return _run_server(port=args.port, host=args.host, data_dir=args.data_dir)
    # 명령 없음: 강사 한 줄(`uvx --python ">=3.11,<3.15" "axlab[server]==<버전>"`)은 server extra 와 함께 명령 없이 부른다 → 서버. 아니면 안내
    if server_mod.available():
        return _run_server()
    print(_HINTS)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
