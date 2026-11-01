"""server 의 client API — 버전 확인·자리 등록·새 페어 코드·자리 폐기.

- GET  /api/version            → {version, protocol, minClient}
- POST /api/devices/register   → {deviceId, labId, token, pairCode, pairPath}
- POST /api/devices/pair-code  (Bearer, {ide}) → {pairCode, pairPath} — 지금 띄울 IDE 를 알린다(다시 join 때 --ide 로 바꿀 수 있다)
- POST /api/devices/leave      (Bearer) → {ok}
토큰은 Authorization 머리글로만 보내고, 리다이렉트는 따라가지 않는다(토큰이 다른 호스트로 가지 않게).
"""

from __future__ import annotations

import platform
import re
import socket
from typing import Any, Optional

import aiohttp

from axlab import __version__

from .config import ClientConfig
from .protocol import PROTOCOL_VERSION

TIMEOUT = aiohttp.ClientTimeout(total=15)
_PAIR_PATH = re.compile(r"^/pair\?code=[A-Za-z0-9%-]{1,64}$")


class ServerError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class Unauthorized(ServerError):
    pass


class IncompatibleServer(Exception):
    pass


def _semver(v: str) -> tuple[int, int, int]:
    m = re.match(r"^\s*v?(\d+)\.(\d+)\.(\d+)", v or "")
    if not m:
        raise IncompatibleServer(f"버전 형식이 아니에요: {v!r}")
    return int(m[1]), int(m[2]), int(m[3])


def rejoin_hint(server: Optional[str]) -> str:
    """서버와 버전을 맞추는 방법 — 강사 화면의 한 줄 명령(서버가 자기 버전의 client 를 고정해 설치)을 다시"""
    s = server or "http://<서버주소>"
    return f"강사 화면의 한 줄 명령을 다시 실행하세요: curl -fsSL {s}/join | sh   (Windows PowerShell: irm {s}/join.ps1 | iex)"


def check_version(info: dict[str, Any], client_version: str = __version__, server: Optional[str] = None) -> Optional[str]:
    """호환되지 않으면 IncompatibleServer. 버전만 다르면(호환) 안내 문구를 돌려준다."""
    server_version = str(info.get("version", ""))
    if info.get("protocol") != PROTOCOL_VERSION or type(info.get("protocol")) is not int:
        raise IncompatibleServer(
            f"서버({server_version})의 터널 규약({info.get('protocol')})이 이 client({client_version}, 규약 {PROTOCOL_VERSION})와 달라 연결할 수 없어요. "
            + rejoin_hint(server)
        )
    if _semver(client_version) < _semver(str(info.get("minClient", "0.0.0"))):
        raise IncompatibleServer(
            f"이 client({client_version})는 서버({server_version})가 요구하는 최저 버전({info.get('minClient')})보다 낮아 연결할 수 없어요. "
            + rejoin_hint(server)
        )
    if server_version and _semver(server_version) != _semver(client_version):
        return f"서버({server_version})와 client({client_version}) 버전이 달라요 — 동작은 하지만 같은 버전을 권장해요. " + rejoin_hint(server)
    return None


def pair_url(server: str, pair_path: str) -> str:
    if not isinstance(pair_path, str) or not _PAIR_PATH.fullmatch(pair_path):
        raise ServerError(502, "서버가 이상한 페어 주소를 보냈어요")
    return server + pair_path


def device_info(name: Optional[str], ide: str) -> dict[str, str]:
    host = socket.gethostname()[:253]
    info = {"hostname": host, "os": f"{platform.system()} {platform.release()}"[:40], "ide": ide}
    if name:
        info["name"] = name
    return info


class Api:
    def __init__(self, server: str, session: Optional[aiohttp.ClientSession] = None):
        self.server = server
        self._session = session
        self._own = session is None

    async def __aenter__(self) -> "Api":
        if self._session is None:
            self._session = aiohttp.ClientSession(timeout=TIMEOUT, cookie_jar=aiohttp.DummyCookieJar())
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self._own and self._session is not None:
            await self._session.close()

    async def _call(self, method: str, path: str, *, token: Optional[str] = None, body: Optional[dict] = None) -> dict[str, Any]:
        assert self._session is not None
        headers = {"accept": "application/json"}
        if token:
            headers["authorization"] = f"Bearer {token}"
        async with self._session.request(method, self.server + path, json=body, headers=headers, allow_redirects=False) as r:
            try:
                data = await r.json(content_type=None)
            except (ValueError, aiohttp.ContentTypeError):
                data = None
            if r.status == 401:
                raise Unauthorized(401, "인증 실패")
            if r.status >= 300 or not isinstance(data, dict):
                msg = data.get("error") if isinstance(data, dict) else None
                raise ServerError(r.status, f"서버 오류 {r.status}: {msg or r.reason}")
            return data

    async def version(self) -> dict[str, Any]:
        return await self._call("GET", "/api/version")

    async def register(self, *, name: Optional[str], ide: str) -> tuple[ClientConfig, str]:
        d = await self._call("POST", "/api/devices/register", body=device_info(name, ide))
        try:
            cfg = ClientConfig(server=self.server, device_id=str(d["deviceId"]), lab_id=str(d["labId"]), token=str(d["token"]), name=name or "", ide=ide)
        except KeyError as e:
            raise ServerError(502, "등록 응답 형식이 맞지 않아요") from e
        return cfg, pair_url(self.server, d.get("pairPath"))

    async def pair_code(self, token: str, ide: Optional[str] = None) -> str:
        d = await self._call("POST", "/api/devices/pair-code", token=token, body={"ide": ide} if ide else None)
        return pair_url(self.server, d.get("pairPath"))

    async def leave(self, token: str) -> None:
        await self._call("POST", "/api/devices/leave", token=token)
