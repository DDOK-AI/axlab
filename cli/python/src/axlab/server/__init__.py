"""`axlab server`(그리고 server extra 가 있을 때 명령 없는 `axlab`) — 강사 PC 에서 AXLAB 서버를 띄운다.

강사 한 줄: `uvx --python ">=3.11,<3.15" "axlab[server]==<버전>"`. server extra 가 고정 버전의 두 패키지를 함께 설치한다:
- `nodejs-wheel-binaries` — Node 런타임(시스템 Node 와 무관, 서버 package.json engines 와 같은 주 버전)
- `axlab-server` — OS·아키텍처별 서버 번들(Next standalone + 컴파일된 server.mjs + 마이그레이션, scripts/build-server-bundle.mjs)

데이터는 `~/axlab-data`(AXLAB_DATA_DIR · --data-dir 로 변경), 바인드 0.0.0.0:3000(HOST·PORT · --host·--port). 시작 배너에
LAN 주소·첫 설정 코드·수강생 한 줄 명령이 나온다(server.ts).
"""

from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Optional

DEFAULT_PORT = 3000
DEFAULT_HOST = "0.0.0.0"


def available() -> bool:
    """server extra(서버 번들 + Node 런타임)가 설치돼 있나"""
    return importlib.util.find_spec("axlab_server") is not None and importlib.util.find_spec("nodejs_wheel") is not None


def node_executable() -> Path:
    """nodejs-wheel-binaries 가 담은 node 실행 파일(Windows 는 패키지 폴더의 node.exe, 그 밖은 bin/node)"""
    import nodejs_wheel

    root = Path(nodejs_wheel.__file__).resolve().parent
    return root / "node.exe" if os.name == "nt" else root / "bin" / "node"


def bundle_dir() -> Path:
    import axlab_server

    return axlab_server.bundle_dir()


def server_env(
    base: Mapping[str, str],
    *,
    data_dir: Optional[Path] = None,
    port: Optional[int] = None,
    host: Optional[str] = None,
) -> dict[str, str]:
    """서버 프로세스 환경: 인자 > 환경 변수 > 기본값. 번들은 운영 빌드라 NODE_ENV 는 늘 production."""
    env = dict(base)
    env["NODE_ENV"] = "production"
    env.setdefault("NEXT_TELEMETRY_DISABLED", "1")
    data = data_dir or env.get("AXLAB_DATA_DIR") or (Path.home() / "axlab-data")
    env["AXLAB_DATA_DIR"] = str(Path(data).expanduser().resolve())
    env["PORT"] = str(port) if port else (env.get("PORT") or str(DEFAULT_PORT))
    env["HOST"] = host or env.get("HOST") or DEFAULT_HOST
    return env


def prepare_data_dir(path: Path) -> Path:
    """데이터 폴더(DB·업로드·서명 키) — 본인만 읽기(0700).

    새로 만들면 0700. 이미 있는데 그룹·다른 사용자가 접근할 수 있으면(POSIX) 본인 폴더는 0700 으로 고치고,
    남의 폴더라 고칠 수 없으면 경고만 한다. Windows 는 POSIX 권한이 없어 건너뛴다(서버 server.ts 도 같은 검사를 한다).
    """
    if not path.exists():
        path.mkdir(parents=True, mode=0o700)
        if os.name == "posix":
            path.chmod(0o700)
        return path
    if os.name != "posix":
        return path
    st = path.stat()
    mode = st.st_mode & 0o777
    if not mode & 0o077:
        return path
    if st.st_uid == os.getuid():
        try:
            path.chmod(0o700)
            print(f"[알림] 데이터 폴더 권한을 본인만(0700)으로 고쳤어요(전에는 {mode:o}): {path}", file=sys.stderr, flush=True)
            return path
        except OSError:
            pass
    print(
        f"[경고] 데이터 폴더({path})를 그룹·다른 사용자가 읽을 수 있어요(권한 {mode:o}) — DB·업로드·서명 키가 들어 있어요. "
        f"폴더 주인이 chmod 700 '{path}' 로 고치세요",
        file=sys.stderr,
        flush=True,
    )
    return path


def run(
    *,
    port: Optional[int] = None,
    host: Optional[str] = None,
    data_dir: Optional[Path] = None,
    exec_: bool = True,
    base_env: Optional[Mapping[str, str]] = None,
) -> int:
    env = server_env(os.environ if base_env is None else base_env, data_dir=data_dir, port=port, host=host)
    entry = bundle_dir() / "server.mjs"
    if not entry.is_file():
        print(f"서버 번들이 없어요({entry}). axlab-server 를 다시 설치하세요.", file=sys.stderr)
        return 1
    node = node_executable()
    if not node.is_file():
        print(
            f"Node 런타임을 찾지 못했어요({node}). nodejs-wheel-binaries 가 이 OS·아키텍처를 지원하는지 확인하고 "
            f'강사 한 줄(uvx --python ">=3.11,<3.15" "axlab[server]==<버전>")을 다시 실행하세요.',
            file=sys.stderr,
        )
        return 1
    prepare_data_dir(Path(env["AXLAB_DATA_DIR"]))
    argv = [str(node), str(entry)]
    print(f"AXLAB 서버를 시작해요 — 데이터 폴더 {env['AXLAB_DATA_DIR']}", flush=True)
    if exec_ and os.name == "posix":
        # 이 프로세스를 Node 로 바꾼다 — Ctrl+C·종료 신호가 서버에 바로 간다(서버가 터널·소켓을 닫고 끝남)
        os.execve(argv[0], argv, env)
    proc = subprocess.Popen(argv, env=env)
    while True:
        try:
            return proc.wait()
        except KeyboardInterrupt:
            # Windows: Ctrl+C 는 같은 콘솔의 Node 에도 간다 — 서버가 정리하고 끝날 때까지 기다린다
            continue
