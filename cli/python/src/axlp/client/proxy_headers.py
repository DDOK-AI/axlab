"""로컬 프록시의 머리글·바디 거르기 — 프레임 머리글 ↔ 로컬 요청·응답 머리글, IDE 인증 쿠키 합치기, IDE 비밀 차단.

- 요청: 홉 단위 머리글을 빼고, IDE 인증 머리글은 브라우저 것을 덮고, 인증 쿠키는 브라우저 Cookie 에 합친다(같은 이름은 뺀다).
- 응답: 홉 단위·Connection 에 적힌 이름·server 검증을 못 넘는 줄, IDE 비밀이 든 줄, 주입한 쿠키 이름의 Set-Cookie 를 버린다.
- 바디: 압축 안 된 응답 바디에 비밀이 나오면 끊는다(BodyGuard — 비밀 길이-1 만큼 늦게 내보내 조각도 새지 않게).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Optional

from multidict import CIMultiDict

from .protocol import FrameHeaders, valid_header

# 홉 단위 헤더(RFC 9110 §7.6.1) — 구간마다 새로 만든다
HOP_BY_HOP = frozenset(
    {"connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "http2-settings"}
)
WS_HANDSHAKE = frozenset({"sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-accept", "sec-websocket-protocol"})


def merge_cookies(browser: list[str], inject: Mapping[str, str]) -> str:
    """브라우저 Cookie 줄들 + 주입 쿠키 → Cookie 한 줄. 주입하는 이름은 브라우저 것을 뺀다(위조 토큰으로 덮지 못하게)."""
    pairs = [p.strip() for line in browser for p in line.split(";") if p.strip()]
    kept = [p for p in pairs if p.split("=", 1)[0].strip() not in inject]
    return "; ".join(kept + [f"{k}={v}" for k, v in inject.items()])


def frame_headers_to_request(h: FrameHeaders, extra: Mapping[str, str], drop: frozenset = frozenset(), cookies: Mapping[str, str] | None = None) -> CIMultiDict:
    """프레임 머리글 → 로컬 요청 머리글. Host 는 브라우저 것 그대로(IDE 의 Origin·Host 검사가 실습 출처와 맞게),
    extra(IDE 인증)는 브라우저가 보낸 같은 이름을 덮고, cookies 는 브라우저 Cookie 에 합친다."""
    out: CIMultiDict = CIMultiDict()
    overridden = {x.lower() for x in extra}
    if cookies:
        overridden.add("cookie")
    browser_cookies: list[str] = []
    for k, v in h.items():
        vals = v if isinstance(v, list) else [v]
        if k == "cookie":
            browser_cookies += vals
        if k in HOP_BY_HOP or k in drop or k in overridden:
            continue
        for x in vals:
            out.add(k, x)
    for k, v in extra.items():
        out[k] = v
    if cookies:
        out["cookie"] = merge_cookies(browser_cookies, cookies)
    return out


def _set_cookie_name(v: str) -> str:
    return v.split(";", 1)[0].split("=", 1)[0].strip()


def response_headers(
    raw: Mapping[str, str] | CIMultiDict, drop: frozenset = frozenset(), secrets: Iterable[str] = (), injected_cookies: Iterable[str] = ()
) -> FrameHeaders:
    """로컬 응답 머리글 → 프레임 머리글: 소문자, 같은 이름은 목록, 홉 단위·Connection 에 적힌 이름 빼기,
    server 검증을 못 넘는 줄은 버린다(한 줄 때문에 터널 전체가 1002 로 닫히지 않게).
    IDE 비밀(secrets)이 든 줄과 주입한 쿠키 이름의 Set-Cookie 도 버린다(토큰이 브라우저로 가지 않게)."""
    items = list(raw.items())
    listed = {n.strip().lower() for k, v in items if k.lower() == "connection" for n in v.split(",")}
    secrets = [x for x in secrets if x]
    injected = set(injected_cookies)
    out: dict[str, list[str]] = {}
    for k, v in items:
        name = k.lower()
        if name in HOP_BY_HOP or name in listed or name in drop or not valid_header(name, v):
            continue
        if any(x in v for x in secrets) or (name == "set-cookie" and _set_cookie_name(v) in injected):
            continue
        out.setdefault(name, []).append(v)
    return {k: (v[0] if len(v) == 1 else v) for k, v in out.items()}


class SecretInBody(Exception):
    """압축 안 된 응답 바디에 IDE 비밀이 나왔다 — 스트림을 끊는다"""


class BodyGuard:
    """응답 바디를 비밀 길이-1 바이트만큼 늦게 내보내며 비밀이 나오는지 본다(조각에 걸쳐도 잡는다).
    압축된 바디(Content-Encoding)는 볼 수 없어 그대로 둔다 — IDE 가 비밀을 바디에 넣지 않게 하는 것이 1차 방어."""

    def __init__(self, secrets: tuple[str, ...], encoding: Optional[str]):
        self.secrets = [x.encode() for x in secrets if x]
        self.active = bool(self.secrets) and (encoding or "identity").strip().lower() == "identity"
        self.keep = max((len(x) for x in self.secrets), default=1) - 1 if self.active else 0
        self.pending = b""

    def feed(self, chunk: bytes) -> bytes:
        if not self.active:
            return chunk
        buf = self.pending + chunk
        if any(x in buf for x in self.secrets):
            raise SecretInBody
        cut = max(0, len(buf) - self.keep)
        self.pending = buf[cut:]
        return buf[:cut]

    def finish(self) -> bytes:
        rest, self.pending = self.pending, b""
        return rest
