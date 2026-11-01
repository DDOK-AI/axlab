"""client 설정 — 서버 주소 정규화와 자리 정보(~/.axlab/client.json, 0600).

device 토큰은 이 파일과 터널 업그레이드의 Authorization 머리글에만 있다. 화면·로그에 찍지 않는다(repr 에서도 가린다).
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from .protocol import TUNNEL_PATH


class ConfigError(ValueError):
    pass


def config_path() -> Path:
    """기본 ~/.axlab/client.json — AXLAB_HOME 으로 폴더를 바꿀 수 있다(테스트·여러 사용자)"""
    base = os.environ.get("AXLAB_HOME")
    return (Path(base) if base else Path.home() / ".axlab") / "client.json"


def normalize_server(raw: str) -> str:
    """join 인자 → 서버 출처(`http(s)://host[:port]`). 경로·질의·사용자 정보는 받지 않는다. 스킴이 없으면 http(LAN)."""
    s = raw.strip()
    if "://" not in s:
        s = "http://" + s
    u = urlsplit(s)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ConfigError(f"서버 주소 형식이 아니에요: {raw}")
    if u.username or u.password or u.query or u.fragment or u.path not in ("", "/"):
        raise ConfigError(f"서버 주소에는 경로·질의 없이 http(s)://호스트:포트 만 적어 주세요: {raw}")
    try:
        u.port  # noqa: B018 — 포트 형식 검사
    except ValueError as e:
        raise ConfigError(f"포트 형식이 아니에요: {raw}") from e
    return f"{u.scheme}://{u.netloc.lower()}"


def tunnel_url(server: str) -> str:
    u = urlsplit(server)
    return f"{'wss' if u.scheme == 'https' else 'ws'}://{u.netloc}{TUNNEL_PATH}"


@dataclass
class ClientConfig:
    server: str
    device_id: str
    lab_id: str
    token: str = field(repr=False)
    name: str = ""
    ide: str = "jupyter"
    # 한 번이라도 누가 앉았는가 — 안 앉은 자리는 server 가 1시간 뒤 지운다(그때는 다시 등록)
    paired: bool = False

    def to_json(self) -> dict:
        return asdict(self)

    @classmethod
    def from_json(cls, d: dict) -> "ClientConfig":
        try:
            return cls(
                server=str(d["server"]),
                device_id=str(d["device_id"]),
                lab_id=str(d["lab_id"]),
                token=str(d["token"]),
                name=str(d.get("name", "")),
                ide=str(d.get("ide", "jupyter")),
                paired=d.get("paired") is True,
            )
        except (KeyError, TypeError) as e:
            raise ConfigError("client.json 형식이 맞지 않아요") from e


def load(path: Path | None = None) -> ClientConfig | None:
    path = path or config_path()
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    try:
        return ClientConfig.from_json(json.loads(raw))
    except (ValueError, ConfigError):
        return None


def save(cfg: ClientConfig, path: Path | None = None) -> Path:
    """0600 으로 원자적으로 쓴다(임시 파일 → 바꾸기). 폴더는 0700."""
    path = path or config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(prefix=".client-", suffix=".json", dir=path.parent)
    try:
        os.chmod(tmp, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(cfg.to_json(), f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return path


def remove(path: Path | None = None) -> bool:
    path = path or config_path()
    try:
        path.unlink()
        return True
    except FileNotFoundError:
        return False
