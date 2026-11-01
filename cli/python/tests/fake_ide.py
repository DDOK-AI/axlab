"""가짜 IDE 프로세스(테스트 전용) — 실제 자식 프로세스로 띄워 어댑터·경비·착석 전환을 끝까지 돌린다.

    fake_ide.py header --port P --base B --token T [--tag X]   Jupyter 꼴: Authorization: token T
    fake_ide.py vscode serve-web --socket-path S --server-base-path B --connection-token-file F --default-folder D …   code serve-web 꼴: 쿠키 vscode-tkn
    fake_ide.py codeserver --socket S --auth none … <폴더>   code-server 꼴: Unix 소켓, 기준 경로 모름

환경 변수: FAKE_IDE_SLOW(초, 포트를 잡기 전에 잠) · FAKE_IDE_KERNEL=1(새 세션의 자식 '커널' 하나) · FAKE_IDE_EXIT_AFTER(초 뒤 스스로 끝남) ·
FAKE_IDE_EXTRA_TCP=1(Unix 소켓 IDE 인데 TCP 로도 듣기 — 사용자 설정이 bind-addr 를 더한 꼴)
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time

from aiohttp import web


def arg(argv: list[str], name: str, default: str | None = None) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else default


def listing() -> list[str]:
    out = []
    for dirpath, _dirs, files in os.walk("."):
        for f in files:
            out.append(os.path.relpath(os.path.join(dirpath, f), ".").replace(os.sep, "/"))
    return sorted(out)


def main() -> None:
    mode, argv = sys.argv[1], sys.argv[2:]
    time.sleep(float(os.environ.get("FAKE_IDE_SLOW", "0")))
    kernel = None
    if os.environ.get("FAKE_IDE_KERNEL") == "1":
        kernel = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"], start_new_session=True)

    if mode == "header":
        base, token = arg(argv, "--base"), arg(argv, "--token")

        def authed(req: web.Request) -> bool:
            return req.headers.get("Authorization") == f"token {token}"

    elif mode == "vscode":
        base = arg(argv, "--server-base-path")
        with open(arg(argv, "--connection-token-file"), encoding="utf-8") as f:
            token = f.read().strip()

        def authed(req: web.Request) -> bool:
            return req.cookies.get("vscode-tkn") == token

    else:
        base, token = "/", None

        def authed(req: web.Request) -> bool:
            return True

    assert base is not None

    async def gate(req: web.Request) -> web.StreamResponse | None:
        if mode == "vscode" and req.query.get("tkn") == token:
            # serve-web: 질의 토큰 → 쿠키로 바꾸고 질의 없는 주소로
            r = web.HTTPFound(req.path)
            r.set_cookie("vscode-tkn", token)
            raise r
        if not authed(req):
            return web.Response(status=403, text="forbidden")
        return None

    async def h_root(req: web.Request) -> web.StreamResponse:
        if (bad := await gate(req)) is not None:
            return bad
        r = web.Response(text=f"workbench path={req.path_qs} host={req.headers.get('Host')} folder={arg(argv, '--default-folder')}", content_type="text/html")
        if mode == "vscode":
            r.set_cookie("vscode-tkn", token)  # 실제 serve-web 처럼 매번 쿠키를 다시 심는다
            r.set_cookie("vscode-secret-key-part", "keep-me")
        return r

    async def h_files(req: web.Request) -> web.StreamResponse:
        return await gate(req) or web.json_response({"cwd": os.getcwd(), "files": listing()})

    async def h_pid(req: web.Request) -> web.StreamResponse:
        return await gate(req) or web.json_response({"pid": os.getpid(), "kernel": kernel.pid if kernel else None})

    async def h_headers(req: web.Request) -> web.StreamResponse:
        return await gate(req) or web.json_response({k.lower(): v for k, v in req.headers.items()})

    async def h_seen(req: web.Request) -> web.StreamResponse:
        # 토큰 없이 받은 것만 알려 준다(토큰을 되돌려 보내면 프록시가 응답을 끊는다)
        return await gate(req) or web.json_response({"cookies": sorted(req.cookies), "host": req.headers.get("Host"), "auth_ok": True})

    async def h_env(req: web.Request) -> web.StreamResponse:
        return await gate(req) or web.json_response({"keys": sorted(os.environ), "IPYTHONDIR": os.environ.get("IPYTHONDIR"), "HISTFILE": os.environ.get("HISTFILE")})

    async def h_leak_header(req: web.Request) -> web.StreamResponse:
        return await gate(req) or web.Response(text="ok", headers={"X-Debug": f"token={token}", "Location": f"{base}?tkn={token}"})

    async def h_leak_body(req: web.Request) -> web.StreamResponse:
        if (bad := await gate(req)) is not None:
            return bad
        r = web.StreamResponse(headers={"Content-Type": "text/html"})
        await r.prepare(req)
        half = len(token) // 2
        await r.write(b"x" * 1000 + token[:half].encode())  # 조각 경계에 걸친다
        await asyncio.sleep(0.05)
        await r.write(token[half:].encode() + b"tail")
        await r.write_eof()
        return r

    async def h_ws(req: web.Request) -> web.StreamResponse:
        if (bad := await gate(req)) is not None:
            return bad
        ws = web.WebSocketResponse()
        await ws.prepare(req)
        async for msg in ws:
            await ws.send_str("echo:" + msg.data)
        return ws

    app = web.Application()
    app.router.add_get("/healthz", lambda r: web.Response(text="ok"))
    app.router.add_get(base, h_root)
    for name, h in (("files", h_files), ("pid", h_pid), ("headers", h_headers), ("seen", h_seen), ("env", h_env), ("leak-header", h_leak_header), ("leak-body", h_leak_body), ("ws", h_ws)):
        app.router.add_get(base + name, h)

    async def serve() -> None:
        runner = web.AppRunner(app, handle_signals=False)
        await runner.setup()
        if mode in ("codeserver", "vscode") and (arg(argv, "--socket") or arg(argv, "--socket-path")):
            site: web.BaseSite = web.UnixSite(runner, arg(argv, "--socket") or arg(argv, "--socket-path"))
            if os.environ.get("FAKE_IDE_EXTRA_TCP") == "1":
                await web.TCPSite(runner, "127.0.0.1", 0).start()
        else:
            site = web.TCPSite(runner, arg(argv, "--host", "127.0.0.1"), int(arg(argv, "--port")))
        await site.start()
        exit_after = os.environ.get("FAKE_IDE_EXIT_AFTER")
        await asyncio.sleep(float(exit_after) if exit_after else 3600)

    asyncio.run(serve())


if __name__ == "__main__":
    main()
