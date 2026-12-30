"""실습 터널 프로토콜 — server 의 src/server/tunnel/protocol.ts 와 같은 규약.

양쪽 테스트가 같은 골든 픽스처(tests/fixtures/tunnel-frames.json)를 읽는다. 상수·검증 규칙을 바꾸면 양쪽을 함께 바꾼다.

프레임 두 종류:
  텍스트 프레임 = JSON 제어 프레임(공백 없는 JSON).
  바이너리 프레임 = [4바이트 스트림 id, big-endian uint32][payload] — 바디 조각(base64 없음).
    WebSocket 스트림: 프레임 하나 = 메시지 하나. 바로 앞에 {t:'ws-msg', id, binary:false} 가 오면 텍스트 메시지.
    MAX_WS_SINGLE_BYTES 보다 큰 메시지는 조각으로(규약 3): 마지막이 아닌 조각 앞에 {…, more:true}, 텍스트는 글자 경계에서 자른다.

client 가 받는 프레임: req · ws-open · end · err · ws-msg · ws-close · credit · ping · cfg · seat · course
  (규약 2 부터 모르는 server→client 종류는 UnknownFrame — 받는 쪽(mux)이 무시한다. 새 server 가 종류를 더해도 끊기지 않게)
  규약 번호는 server 와 **같아야** 붙는다(register.py·tunnel.py 가 정확히 비교 — 다르면 거절·재설치 안내). 그래서 이 무시는
  다른 번호 사이의 호환이 아니라 **같은 번호 안의 앞으로 호환**이다: 새 프레임 종류·선택 필드를 더하는 것은 번호를 올리지 않고,
  기존 프레임의 뜻·필수 필드·검증을 바꾸거나 옛 client 가 꼭 처리해야 하는 변경만 번호를 올린다(protocol.ts 머리말과 같은 규칙).
client 가 보내는 프레임: res · end · err · ws-msg · ws-close · credit · ping · stats

검증은 server 보다 느슨하지 않게: 정규식은 전체 일치(fullmatch — `$` 는 끝의 "\n" 을 받아 준다), 정수 필드는 JSON 정수 표기만(1.0·1e3·true 거부 — Python 의 bool 은 int 의 하위형이라 따로 막는다),
중복 키·NaN·Infinity 도 거부한다(server 는 이런 프레임을 만들지 않는다).
"""

from __future__ import annotations

import json
import re
import struct
from typing import Any, NoReturn, Union

PROTOCOL_VERSION = 3
TUNNEL_PATH = "/tunnel"
MAX_FRAME_BYTES = 1024 * 1024
STREAM_WINDOW = 256 * 1024
MAX_WS_SINGLE_BYTES = MAX_FRAME_BYTES - 4  # 이보다 큰 WS 메시지는 조각으로
WS_PART_BYTES = 256 * 1024
MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024
CHUNK_BYTES = 64 * 1024
MAX_STREAMS = 256
MAX_WS_STREAMS = 64
MAX_CONN_INFLIGHT = 16 * 1024 * 1024
MAX_PATH = 8192
PING_INTERVAL_MS = 20_000
REQUEST_IDLE_MS = 60_000
MAX_STREAM_ID = 0xFFFFFFFF
MAX_MSG = 1000
MAX_CONTROL_BYTES = 128 * 1024  # 텍스트(제어) 프레임 상한 — 넘으면 server 가 1009 로 닫는다
MAX_STATS_BYTES = 8 * 1024  # stats 프레임 상한
STATS_MIN_INTERVAL_MS = 5_000  # stats 최소 간격(server 는 더 잦은 것을 버린다)


class CLOSE:
    """닫힘 코드 — server CLOSE 와 같은 값"""

    protocolError = 1002
    policy = 1008
    frameTooBig = 1009
    replaced = 4000
    revoked = 4001
    shutdown = 1001
    browserTunnelLost = 1011

    @classmethod
    def as_dict(cls) -> dict[str, int]:
        return {k: v for k, v in vars(cls).items() if isinstance(v, int) and not k.startswith("_")}


CLIENT_FRAME_KINDS = frozenset({"res", "end", "err", "ws-msg", "ws-close", "credit", "ping", "stats"})
SERVER_FRAME_KINDS = frozenset({"req", "ws-open", "end", "err", "ws-msg", "ws-close", "credit", "ping", "cfg", "seat", "course"})

FrameHeaders = dict[str, Union[str, list[str]]]
Frame = dict[str, Any]


class ProtocolError(ValueError):
    pass


class UnknownFrame(ProtocolError):
    """t 가 문자열이지만 이 client 가 모르는 종류 — 형식 위반과 달리 받는 쪽이 무시할 수 있다"""

    def __init__(self, kind: str):
        super().__init__("unknown frame")
        self.kind = kind


_TOKEN = re.compile(r"^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")
# 헤더 값: 탭과 보이는 문자(obs-text 포함). CR·LF·NUL 등 제어 문자 금지. (JS 의 \x80-￿ 는 UTF-16 이라 서로게이트 쌍까지 포함)
_HEADER_VALUE = re.compile(r"^[\t\x20-\x7e\x80-\U0010ffff]*$")
_PATH = re.compile(r"^/[\x21-\x7e\x80-\U0010ffff]*$")
_INT_FIELDS = ("id", "status", "code", "bytes", "protocol")


def _fail(why: str) -> NoReturn:
    raise ProtocolError(why)


def _js_len(s: str) -> int:
    """JS 문자열 길이(UTF-16 코드 단위) — server 의 길이 한도와 같게 센다"""
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def _is_int(v: Any) -> bool:
    return type(v) is int  # bool·float 거부


def _is_id(v: Any) -> bool:
    return _is_int(v) and 1 <= v <= MAX_STREAM_ID


def _str(o: dict, k: str, max_len: int) -> str:
    v = o.get(k)
    if not isinstance(v, str) or _js_len(v) > max_len:
        _fail(f"bad {k}")
    return v


def headers_of(v: Any) -> FrameHeaders:
    if not isinstance(v, dict):
        _fail("bad headers")
    out: FrameHeaders = {}
    for k, val in v.items():
        if not isinstance(k, str) or not _TOKEN.fullmatch(k):
            _fail("bad header name")
        vals = val if isinstance(val, list) else [val]
        for x in vals:
            if not isinstance(x, str) or not _HEADER_VALUE.fullmatch(x):
                _fail("bad header value")
        out[k.lower()] = list(val) if isinstance(val, list) else val
    return out


def valid_header(name: str, value: str) -> bool:
    """보낼 머리글 한 줄이 server 검증을 통과하는가 — 통과 못 하는 것은 보내기 전에 뺀다(터널 전체가 1002 로 닫히지 않게)"""
    return bool(_TOKEN.fullmatch(name)) and bool(_HEADER_VALUE.fullmatch(value))


def _path_of(o: dict) -> str:
    p = _str(o, "path", MAX_PATH)
    if not _PATH.fullmatch(p):
        _fail("bad path")
    return p


def _id_of(o: dict) -> int:
    v = o.get("id")
    if not _is_id(v):
        _fail("bad id")
    return v


def _nullable_str(o: dict, k: str) -> str | None:
    v = o.get(k, _MISSING)
    if v is None:
        return None
    if not isinstance(v, str) or _js_len(v) > MAX_PATH:
        _fail(f"bad {k}")
    return v


_MISSING = object()


def _seat_of(v: Any) -> dict | None:
    if v is None:
        return None
    if not isinstance(v, dict):
        _fail("bad seat")
    return {k: _str(v, k, 200) for k in ("userId", "courseId", "userSlug", "courseSlug")}


_SHA256 = re.compile(r"[0-9a-f]{64}")


def _is_count(v: Any) -> bool:
    return _is_int(v) and v >= 0


def _course_of(o: dict) -> Frame:
    """course 프레임(server 쪽 짝: protocol.ts courseOf). 비밀값이 든 env 는 로그에 남기지 않는다."""
    # env: {} = 변수 없음(빈 관리 .env), None = 지금 줄 수 없음(있는 .env 를 그대로 둔다) — protocol.ts 머리말
    env = o.get("env", _MISSING)
    if env is not None and (not isinstance(env, dict) or not all(isinstance(v, str) for v in env.values())):
        _fail("bad env")
    m = o.get("materials", _MISSING)
    materials = None
    if m is not None:
        if not isinstance(m, dict) or not _is_count(m.get("version")) or not _is_count(m.get("size")) or not isinstance(m.get("sha256"), str) or not _SHA256.fullmatch(m["sha256"]):
            _fail("bad materials")
        materials = {"version": m["version"], "sha256": m["sha256"], "size": m["size"]}
    p = o.get("practice", _MISSING)
    practice = None
    if p is not None:
        if not isinstance(p, dict) or not isinstance(p.get("packages"), list) or not all(isinstance(x, str) for x in p["packages"]):
            _fail("bad practice")
        practice = {"preset": _str(p, "preset", 32), "packages": list(p["packages"])}
    return {"t": "course", "env": None if env is None else dict(env), "materials": materials, "practice": practice}


def _method_of(o: dict) -> str:
    m = _str(o, "method", 32)
    if not _TOKEN.fullmatch(m):
        _fail("bad method")
    return m


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict:
    out: dict = {}
    for k, v in pairs:
        if k in out:
            _fail("duplicate key")
        out[k] = v
    return out


def _no_constant(name: str) -> NoReturn:
    _fail(f"bad number {name}")


def _parse(text: str) -> Any:
    try:
        return json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_no_constant)
    except ProtocolError:
        raise
    except (ValueError, RecursionError) as e:
        raise ProtocolError("bad json") from e


def decode_control(text: str | bytes) -> Frame:
    """텍스트 프레임 → 검증된 제어 프레임. 알 수 없는 필드는 버린다(stats 제외). 형식 위반은 ProtocolError."""
    if isinstance(text, bytes):
        try:
            text = text.decode("utf-8")
        except UnicodeDecodeError as e:
            raise ProtocolError("bad utf8") from e
    o = _parse(text)
    if not isinstance(o, dict):
        _fail("not an object")
    t = o.get("t")
    # 정수 필드에 소수(1.0 포함)·지수 표기는 float 로 읽힌다 → 정수 검사에서 걸린다. stats 는 그대로 통과.
    if t != "stats":
        for k in _INT_FIELDS:
            if isinstance(o.get(k), float):
                _fail("non-integer number")
    if t == "req":
        return {"t": "req", "id": _id_of(o), "method": _method_of(o), "path": _path_of(o), "headers": headers_of(o.get("headers"))}
    if t == "res":
        status = o.get("status")
        if not _is_int(status) or not 101 <= status <= 599:
            _fail("bad status")
        return {"t": "res", "id": _id_of(o), "status": status, "headers": headers_of(o.get("headers"))}
    if t == "end":
        return {"t": "end", "id": _id_of(o)}
    if t == "err":
        return {"t": "err", "id": _id_of(o), "msg": _str(o, "msg", MAX_MSG)}
    if t == "ws-open":
        return {"t": "ws-open", "id": _id_of(o), "path": _path_of(o), "headers": headers_of(o.get("headers"))}
    if t == "ws-msg":
        if type(o.get("binary")) is not bool:
            _fail("bad binary")
        if "more" in o and o["more"] is not True:
            _fail("bad more")
        return {"t": "ws-msg", "id": _id_of(o), "binary": o["binary"], **({"more": True} if "more" in o else {})}
    if t == "ws-close":
        code = o.get("code")
        if not _is_int(code) or not 1000 <= code <= 4999:
            _fail("bad code")
        return {"t": "ws-close", "id": _id_of(o), "code": code}
    if t == "credit":
        b = o.get("bytes")
        if not _is_int(b) or not 1 <= b <= 0x7FFFFFFF:
            _fail("bad bytes")
        return {"t": "credit", "id": _id_of(o), "bytes": b}
    if t == "ping":
        return {"t": "ping"}
    if t == "stats":
        return {**o, "t": "stats"}
    if t == "cfg":
        if not _is_int(o.get("protocol")):
            _fail("bad protocol")
        return {"t": "cfg", "labOrigin": _nullable_str(o, "labOrigin"), "ide": _nullable_str(o, "ide"), "protocol": o["protocol"]}
    if t == "seat":
        return {"t": "seat", "seat": _seat_of(o.get("seat"))}
    if t == "course":
        return _course_of(o)
    if isinstance(t, str):
        raise UnknownFrame(t[:40])
    _fail("unknown frame")


def encode_control(frame: Frame) -> str:
    return json.dumps(frame, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def control_limit(frame: Frame) -> int:
    """이 제어 프레임의 server 쪽 크기 한도(UTF-8 바이트)"""
    return MAX_STATS_BYTES if frame.get("t") == "stats" else MAX_CONTROL_BYTES


_ID = struct.Struct(">I")


def encode_data(stream_id: int, payload: bytes | bytearray | memoryview) -> bytes:
    return _ID.pack(stream_id) + bytes(payload)


def decode_data(buf: bytes) -> tuple[int, memoryview]:
    if len(buf) < 4:
        _fail("short binary frame")
    (sid,) = _ID.unpack_from(buf, 0)
    if not _is_id(sid):
        _fail("bad id")
    return sid, memoryview(buf)[4:]


def ws_parts(payload: bytes, text: bool) -> list[bytes]:
    """WS 메시지를 프레임 payload 로 나눈다. 텍스트는 글자(UTF-8) 가운데에서 자르지 않는다(server wsParts 와 같은 규칙)"""
    if len(payload) <= MAX_WS_SINGLE_BYTES:
        return [payload]
    out, off = [], 0
    while off < len(payload):
        end = min(off + WS_PART_BYTES, len(payload))
        if text and end < len(payload):
            while payload[end] & 0xC0 == 0x80:
                end -= 1
        out.append(payload[off:end])
        off = end
    return out
