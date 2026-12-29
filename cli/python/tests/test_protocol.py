"""골든 프레임 — server(tests/tunnel.test.ts)와 같은 픽스처 파일을 읽는다."""

import json
from pathlib import Path

import pytest

from axlab.client import protocol as p

FIXTURE = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "tunnel-frames.json"
fx = json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_constants_match_server():
    assert fx["protocol"] == p.PROTOCOL_VERSION
    assert fx["constants"] == {
        "maxFrameBytes": p.MAX_FRAME_BYTES,
        "streamWindow": p.STREAM_WINDOW,
        "maxWsSingleBytes": p.MAX_WS_SINGLE_BYTES,
        "wsPartBytes": p.WS_PART_BYTES,
        "maxWsMessageBytes": p.MAX_WS_MESSAGE_BYTES,
        "chunkBytes": p.CHUNK_BYTES,
        "maxStreams": p.MAX_STREAMS,
        "maxWsStreams": p.MAX_WS_STREAMS,
        "maxConnInflight": p.MAX_CONN_INFLIGHT,
        "maxPath": p.MAX_PATH,
        "pingIntervalMs": p.PING_INTERVAL_MS,
        "requestIdleMs": p.REQUEST_IDLE_MS,
        "maxStreamId": p.MAX_STREAM_ID,
        "tunnelPath": p.TUNNEL_PATH,
        "maxControlBytes": p.MAX_CONTROL_BYTES,
        "maxStatsBytes": p.MAX_STATS_BYTES,
        "statsMinIntervalMs": p.STATS_MIN_INTERVAL_MS,
    }
    assert fx["closeCodes"] == p.CLOSE.as_dict()
    assert sorted(fx["clientFrameKinds"]) == sorted(p.CLIENT_FRAME_KINDS)


@pytest.mark.parametrize("c", fx["control"], ids=lambda c: c["name"])
def test_control_encode_decode(c):
    assert p.encode_control(c["frame"]) == c["text"]
    assert p.decode_control(c["text"]) == c["frame"]


@pytest.mark.parametrize("c", fx["data"], ids=lambda c: c["name"])
def test_data_frames(c):
    frame = p.encode_data(c["id"], bytes.fromhex(c["payloadHex"]))
    assert frame.hex() == c["frameHex"]
    sid, payload = p.decode_data(bytes.fromhex(c["frameHex"]))
    assert sid == c["id"] and bytes(payload).hex() == c["payloadHex"]


@pytest.mark.parametrize("text", fx["malformedText"], ids=lambda t: t[:60])
def test_malformed_text_rejected(text):
    with pytest.raises(p.ProtocolError):
        p.decode_control(text)


@pytest.mark.parametrize("c", fx["normalize"], ids=lambda c: c["name"])
def test_normalize(c):
    assert p.decode_control(c["text"]) == c["frame"]


@pytest.mark.parametrize("h", fx["malformedBinaryHex"])
def test_malformed_binary_rejected(h):
    with pytest.raises(p.ProtocolError):
        p.decode_data(bytes.fromhex(h))


def test_sequences():
    seq = fx["sequences"]
    tm = seq["textMessage"]["frames"]
    assert p.encode_control({"t": "ws-msg", "id": 7, "binary": False}) == tm[0]["text"]
    assert p.encode_data(7, "hi".encode()).hex() == tm[1]["hex"]
    assert p.encode_data(7, bytes([1, 2, 3])).hex() == seq["binaryMessage"]["frames"][0]["hex"]
    # creditWindow: 보내는 쪽 창 계산
    window = p.STREAM_WINDOW
    for step in seq["creditWindow"]["steps"]:
        if step.get("send") == "data":
            assert window > 0
            window -= step["bytes"]
        elif "recv" in step:
            window += p.decode_control(step["recv"])["bytes"]
        if "window" in step:
            assert window == step["window"]


@pytest.mark.parametrize(
    "text",
    [
        '{"t":"end","id":1,"id":2}',  # 중복 키(JS 는 마지막 값을 쓰지만 server 는 만들지 않는다)
        '{"t":"end","t":"end","id":1}',
        '{"t":"credit","id":1,"bytes":NaN}',
        '{"t":"credit","id":1,"bytes":Infinity}',
        '{"t":"stats","cpu":-Infinity}',
        '{"t":"end","id":false}',
        '{"t":"cfg","labOrigin":null,"ide":null,"protocol":true}',
        '{"t":"ws-msg","id":1,"binary":0}',
        '{"t":"cfg","ide":null,"protocol":1}',  # labOrigin 없음(null 과 다름)
        '{"t":"end","id":1e400}',
        b'{"t":"end","id":1}\xff',
    ],
)
def test_stricter_python_checks(text):
    with pytest.raises(p.ProtocolError):
        p.decode_control(text)


def test_bool_is_not_int_on_encode_side_either():
    # 보내는 프레임의 정수 필드는 bool 이 아니어야 server 가 받는다 — JSON 으로는 true 가 된다
    assert p.encode_control({"t": "credit", "id": 1, "bytes": 5}) == '{"t":"credit","id":1,"bytes":5}'
    with pytest.raises(ValueError):
        p.encode_control({"t": "stats", "cpu": float("nan")})


def test_header_value_check_matches_server():
    assert p.valid_header("x-name", "김철수")
    assert p.valid_header("x-emoji", "😀")  # JS 는 서로게이트 쌍으로 같은 범위
    assert not p.valid_header("x", "a\r\nb")
    assert not p.valid_header("bad name", "v")


def test_lengths_count_utf16_units_like_js():
    astral = "😀" * 500  # JS 길이 1000
    assert p.decode_control(json.dumps({"t": "err", "id": 1, "msg": astral}))["msg"] == astral
    with pytest.raises(p.ProtocolError):
        p.decode_control(json.dumps({"t": "err", "id": 1, "msg": astral + "x"}))


def test_shared_formats_match_fixture():
    """작업 폴더 이름·페어 주소 모양 — server(devices.ts)와 같은 픽스처"""
    import re

    from axlab.client import register, workspace

    f = fx["formats"]
    assert workspace.SLUG_RE.pattern == f["workspaceSlug"].strip("^$")
    assert register._PAIR_PATH.pattern == f["pairPath"]
    for x in f["examples"]["workspaceSlug"]:
        assert workspace.SLUG_RE.fullmatch(x)
    for x in f["examples"]["notWorkspaceSlug"]:
        assert not workspace.SLUG_RE.fullmatch(x)
    for x in f["examples"]["pairPath"]:
        assert register._PAIR_PATH.fullmatch(x)
    for x in f["examples"]["notPairPath"]:
        assert not register._PAIR_PATH.fullmatch(x)
    assert re.compile(f["pairPath"])  # JS·Python 둘 다 읽는 모양


def test_remote_access_notice_matches_server():
    # 페어 화면·/join 스크립트(src/lib/seats.ts)와 같은 착석 고지 문장
    from axlab.client.cli import REMOTE_ACCESS_NOTICE

    assert REMOTE_ACCESS_NOTICE == fx["formats"]["remoteAccessNotice"]
