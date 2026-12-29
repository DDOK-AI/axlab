"""course 프레임 적용 — .env 쓰기·실습 자료 받기/풀기(없는 파일만)·착석 바뀜 격리·client 로그 가림."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import os
import stat
import tarfile
import uuid
from pathlib import Path, PurePosixPath, PureWindowsPath

import pytest

from axlab.client import log as logmod
from axlab.client import protocol as p
from axlab.client.course_apply import (
    ENV_FALLBACK,
    ENV_HEADER,
    CourseSync,
    MaterialsError,
    UnsafeArchive,
    apply_materials,
    check_member_name,
    dotenv_quote,
    extract_new_files,
    learner_env,
    read_env,
    read_state,
    scrub_env_files,
    usable_env,
    write_env,
)
from axlab.client.ide_base import child_env
from axlab.client.ide_jupyter import course_kernel_file
from axlab.client.seat import SeatIde
from axlab.client.tunnel import TunnelClient
from axlab.client.workspace import workspace_for

from .conftest import register_device
from .ide_helpers import FakeIde, seat, until
from .test_relay import make_cfg, no_stats, running

FIXTURE = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "tunnel-frames.json"
posix_only = pytest.mark.skipif(os.name != "posix", reason="POSIX 권한·링크")
ORIGIN = "http://127.0.0.1:3001"


def golden_course_frames() -> list[dict]:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    out = []

    def walk(o):
        if isinstance(o, dict):
            if isinstance(o.get("text"), str) and o["text"].startswith('{"t":"course"'):
                out.append(p.decode_control(o["text"]))
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(data)
    return out


def targz(entries: list[tuple[str, bytes]], *, extra=None) -> bytes:
    """(이름, 내용) 파일 항목으로 tar.gz. extra(tf) 로 링크 등 특수 항목을 더한다."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
        for name, data in entries:
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            ti.mode = 0o644
            tf.addfile(ti, io.BytesIO(data))
        if extra:
            extra(tf)
    return buf.getvalue()


def info_of(blob: bytes, version: int = 1) -> dict:
    return {"version": version, "sha256": hashlib.sha256(blob).hexdigest(), "size": len(blob)}


def person(tmp_path: Path, who: str = "A") -> Path:
    return workspace_for(seat(who), tmp_path / "ws")


# ── .env ──────────────────────────────────────────────────────────────────


def test_write_env_header_escaping_and_roundtrip(tmp_path):
    env = {"PLAIN": "abc", "QUOTE": 'say "hi"', "MULTI": "a\nb\r\nc", "DOLLAR": "$HOME and ${X}", "BACK": "C:\\path\\", "TAB": "a\tb", "EMPTY": "", "KO": "안녕"}
    path = write_env(tmp_path, env)
    text = path.read_text(encoding="utf-8")
    lines = text.split("\n")
    assert lines[0] == ENV_HEADER
    assert "QUOTE='say \"hi\"'" in lines  # 작은따옴표 — 이스케이프 없음
    assert 'MULTI="a\\nb\\r\\nc"' in lines  # 줄바꿈은 큰따옴표 안 한 줄로
    assert "DOLLAR='$HOME and ${X}'" in lines  # 작은따옴표 — python-dotenv 가 ${X} 를 바꾸지 않는다
    assert 'BACK="C:\\\\path\\\\"' in lines  # 역슬래시가 있으면 큰따옴표
    assert "TAB='a\tb'" in lines and "EMPTY=''" in lines and "KO='안녕'" in lines
    assert len([ln for ln in lines if ln]) == 1 + len(env)
    assert read_env(tmp_path) == env
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_write_env_replaces_whole_file_and_empty_env_clears(tmp_path):
    write_env(tmp_path, {"OLD_SECRET": "old-value-123"})
    write_env(tmp_path, {})
    text = (tmp_path / ".env").read_text(encoding="utf-8")
    assert text == ENV_HEADER + "\n" and "old-value-123" not in text
    assert [f.name for f in tmp_path.iterdir()] == [".env"]  # 임시 파일 남지 않음


@posix_only
def test_write_env_leaves_learner_symlink_env_and_writes_fallback(tmp_path):
    """.env 가 링크면 교육생 것 — 링크도 링크 너머도 건드리지 않고 .env.axlab 에"""
    outside = tmp_path / "outside.txt"
    outside.write_text("keep", encoding="utf-8")
    wd = tmp_path / "wd"
    wd.mkdir()
    (wd / ".env").symlink_to(outside)
    path = write_env(wd, {"K": "v"})
    assert path == wd / ENV_FALLBACK
    assert outside.read_text(encoding="utf-8") == "keep" and (wd / ".env").is_symlink()
    assert read_env(wd) == {"K": "v"}


def test_learner_env_never_touched_managed_values_go_to_fallback(tmp_path):
    mine = 'OPENAI_API_KEY="my-own-key"\n'
    (tmp_path / ".env").write_text(mine, encoding="utf-8")
    assert learner_env(tmp_path)
    path = write_env(tmp_path, {"COURSE_SECRET": "course-value-1"})
    assert path.name == ENV_FALLBACK
    assert (tmp_path / ".env").read_text(encoding="utf-8") == mine
    text = path.read_text(encoding="utf-8")
    assert text.split("\n")[0] == ENV_HEADER and "COURSE_SECRET='course-value-1'" in text
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert read_env(tmp_path) == {"COURSE_SECRET": "course-value-1"}
    # env {} 도 교육생 .env 는 그대로 — 빈 관리 파일은 .env.axlab 에
    write_env(tmp_path, {})
    assert (tmp_path / ".env").read_text(encoding="utf-8") == mine
    assert (tmp_path / ENV_FALLBACK).read_text(encoding="utf-8") == ENV_HEADER + "\n"


def test_empty_env_on_managed_env_writes_empty_managed_file_and_never_creates_fallback(tmp_path):
    write_env(tmp_path, {"K": "v"})
    write_env(tmp_path, {})
    assert (tmp_path / ".env").read_text(encoding="utf-8") == ENV_HEADER + "\n"
    assert not (tmp_path / ENV_FALLBACK).exists()


def test_fallback_removed_once_managed_env_can_be_written_again(tmp_path):
    (tmp_path / ".env").write_text("MINE=1\n", encoding="utf-8")
    write_env(tmp_path, {"K": "secret-v"})
    assert (tmp_path / ENV_FALLBACK).exists()
    (tmp_path / ".env").unlink()  # 교육생이 자기 .env 를 지움
    write_env(tmp_path, {"K": "secret-v"})
    assert read_env(tmp_path) == {"K": "secret-v"} and (tmp_path / ".env").read_text(encoding="utf-8").startswith(ENV_HEADER)
    assert not (tmp_path / ENV_FALLBACK).exists()  # 비밀값이 두 곳에 남지 않는다


def test_scrub_env_files_removes_managed_only(tmp_path):
    a = tmp_path / "a"
    a.mkdir()
    write_env(a, {"K": "secret-a"})
    assert scrub_env_files(a) == 1 and not (a / ".env").exists()
    b = tmp_path / "b"
    b.mkdir()
    (b / ".env").write_text("MINE=1\n", encoding="utf-8")
    write_env(b, {"K": "secret-b"})
    assert scrub_env_files(b) == 1
    assert (b / ".env").read_text(encoding="utf-8") == "MINE=1\n" and not (b / ENV_FALLBACK).exists()


@pytest.mark.parametrize(
    "value,line",
    [
        ("plain", "'plain'"),
        ('say "hi" $HOME ${X}', "'say \"hi\" $HOME ${X}'"),
        ("it's", '"it\'s"'),
        ("C:\\x", '"C:\\\\x"'),
        ("a\nb", '"a\\nb"'),
        ("a\rb", '"a\\rb"'),
        ('q"\'\\', '"q\\"\'\\\\"'),
    ],
)
def test_dotenv_quote_both_forms_and_read_back(tmp_path, value, line):
    assert dotenv_quote(value) == line
    write_env(tmp_path, {"V": value})
    assert read_env(tmp_path) == {"V": value}


def test_golden_dotenv_lines(tmp_path):
    """골든 픽스처 dotenv.cases — 값 → 줄(작은따옴표·큰따옴표 두 꼴), 다시 읽으면 같은 값"""
    cases = json.loads(FIXTURE.read_text(encoding="utf-8"))["dotenv"]["cases"]
    assert {c["line"][len(c["name"]) + 1] for c in cases} == {"'", '"'}
    for c in cases:
        assert f'{c["name"]}={dotenv_quote(c["value"])}' == c["line"]
    write_env(tmp_path, {c["name"]: c["value"] for c in cases})
    assert read_env(tmp_path) == {c["name"]: c["value"] for c in cases}


def test_read_env_ignores_learner_made_env(tmp_path):
    (tmp_path / ".env").write_text('MINE="1"\n', encoding="utf-8")
    assert read_env(tmp_path) is None


def test_usable_env_drops_interpreter_and_bad_names_keeps_server_injected():
    env = {
        "OPENROUTER_API_KEY": "sk-or-v1-x",
        "AXLAB_TOKEN": "tok",
        "MY_VAR": "1",
        "PATH": "/evil",
        "path": "/evil",
        "PYTHONPATH": "/evil",
        "LD_PRELOAD": "/evil.so",
        "DYLD_INSERT_LIBRARIES": "/x",
        "JUPYTER_CONFIG_DIR": "/x",
        "IPYTHONDIR": "/x",
        "HOME": "/x",
        "1BAD": "x",
        "A-B": "x",
        "NUL": "a\0b",
    }
    assert usable_env(env) == {"OPENROUTER_API_KEY": "sk-or-v1-x", "AXLAB_TOKEN": "tok", "MY_VAR": "1"}


def test_blocked_names_match_shared_reserved_fixture():
    """client 가 막는 이름 = server 예약 이름(tests/fixtures/reserved-env.json) − server 가 직접 넣는 이름"""
    from axlab.client import course_apply as ca

    fx = json.loads((FIXTURE.parent / "reserved-env.json").read_text(encoding="utf-8"))
    inj = fx["serverInjected"]
    assert ca._BLOCKED == frozenset(fx["names"]) - frozenset(inj["names"])
    assert set(ca._BLOCKED_PREFIXES) == set(fx["prefixes"]) - set(inj["prefixes"])
    assert usable_env({n: "x" for n in inj["names"]}) == {n: "x" for n in inj["names"]}


def test_child_env_course_vars_cannot_override_adapter_values():
    env = child_env({"JUPYTER_DATA_DIR": "/adapter"}, course_env={"MY_VAR": "1", "JUPYTER_DATA_DIR": "/course"})
    assert env["MY_VAR"] == "1" and env["JUPYTER_DATA_DIR"] == "/adapter"


def test_golden_course_frames_write_env(tmp_path):
    frames = golden_course_frames()
    assert frames and any(f["env"] is None for f in frames) and any(f["env"] == {} for f in frames)
    for i, f in enumerate(frames):
        if f["env"] is None:
            continue
        wd = tmp_path / str(i)
        wd.mkdir()
        write_env(wd, f["env"])
        assert read_env(wd) == usable_env(f["env"])


# ── 묶음 이름 검사 ────────────────────────────────────────────────────────


@pytest.mark.parametrize("flavor", [PurePosixPath, PureWindowsPath])
def test_check_member_name_accepts_plain_relative(flavor):
    assert check_member_name("week1/lab.ipynb", flavor) == ("week1", "lab.ipynb")
    assert check_member_name("./a/b.txt", flavor) == ("a", "b.txt")
    assert check_member_name("한글/데이터.csv", flavor) == ("한글", "데이터.csv")


@pytest.mark.parametrize(
    "bad",
    ["../x", "a/../../x", "/etc/passwd", "C:/x", "C:x", "c:\\x", "\\\\server\\share\\x", "a\\b", "con", "a/NUL.txt", "lpt1/x", "x.", "x ", "a:b", "a|b", "q?.txt", "a\x01b", "", ".", "a/.."],
)
@pytest.mark.parametrize("flavor", [PurePosixPath, PureWindowsPath])
def test_check_member_name_rejects(bad, flavor):
    with pytest.raises(UnsafeArchive):
        check_member_name(bad, flavor)


# ── 실습 자료 ─────────────────────────────────────────────────────────────


async def test_materials_extracts_only_missing_files_and_never_overwrites(server, tmp_path):
    dev = register_device(server)
    wd = person(tmp_path)
    v1 = targz([("README.md", b"v1 readme"), ("week1/lab.ipynb", b"{}")])
    server.materials = v1
    r = await apply_materials(wd, server.url, dev.token, info_of(v1, 1), course_id="course1")
    assert (r.version, r.extracted, r.skipped, r.already) == (1, 2, 0, False)
    assert (wd / "week1" / "lab.ipynb").read_bytes() == b"{}"
    req = server.materials_requests[-1]
    assert req.headers["Authorization"] == f"Bearer {dev.token}" and req.query["course"] == "course1"

    (wd / "README.md").write_text("교육생이 고친 내용", encoding="utf-8")  # 교육생이 고침
    v2 = targz([("README.md", b"v2 readme"), ("week1/lab.ipynb", b"{v2}"), ("week2/new.py", b"print(2)")])
    server.materials = v2
    r = await apply_materials(wd, server.url, dev.token, info_of(v2, 2), course_id="course1")
    assert (r.version, r.extracted, r.skipped) == (2, 1, 2)
    assert (wd / "README.md").read_text(encoding="utf-8") == "교육생이 고친 내용"  # 덮지 않는다
    assert (wd / "week1" / "lab.ipynb").read_bytes() == b"{}"
    assert (wd / "week2" / "new.py").read_bytes() == b"print(2)"
    assert read_state(wd)["version"] == 2
    assert not [f for f in (wd / ".axlab").iterdir() if f.name.endswith(".part")]  # 받은 임시 파일 지움


async def test_materials_same_version_not_downloaded_again(server, tmp_path):
    dev = register_device(server)
    wd = person(tmp_path)
    blob = targz([("a.txt", b"a")])
    server.materials = blob
    await apply_materials(wd, server.url, dev.token, info_of(blob, 5))
    (wd / "a.txt").unlink()  # 지운 파일도 같은 버전이면 다시 풀지 않는다
    r = await apply_materials(wd, server.url, dev.token, info_of(blob, 5))
    assert r.already and r.version == 5 and len(server.materials_requests) == 1
    assert not (wd / "a.txt").exists()


@pytest.mark.parametrize("tamper", ["sha", "size_small", "size_big"])
async def test_materials_checksum_or_size_mismatch_rejected(server, tmp_path, tamper):
    dev = register_device(server)
    wd = person(tmp_path)
    blob = targz([("a.txt", b"a")])
    server.materials = blob
    info = info_of(blob)
    if tamper == "sha":
        info["sha256"] = "0" * 64
    elif tamper == "size_small":
        info["size"] -= 1
    else:
        info["size"] += 1
    with pytest.raises(MaterialsError):
        await apply_materials(wd, server.url, dev.token, info)
    assert not (wd / "a.txt").exists() and read_state(wd) is None
    assert not [f for f in (wd / ".axlab").iterdir() if f.name.endswith(".part")]


async def test_materials_http_errors(server, tmp_path):
    dev = register_device(server)
    wd = person(tmp_path)
    blob = targz([("a.txt", b"a")])
    with pytest.raises(MaterialsError, match="404"):
        await apply_materials(wd, server.url, dev.token, info_of(blob))  # 실습 꺼짐·없음
    server.materials = blob
    with pytest.raises(MaterialsError, match="401"):
        await apply_materials(wd, server.url, "wrong-token", info_of(blob))


def _symlink(tf):
    ti = tarfile.TarInfo("link")
    ti.type = tarfile.SYMTYPE
    ti.linkname = "/etc/passwd"
    tf.addfile(ti)


def _inner_symlink(tf):
    ti = tarfile.TarInfo("inner")
    ti.type = tarfile.SYMTYPE
    ti.linkname = "ok.txt"
    tf.addfile(ti)


def _hardlink(tf):
    ti = tarfile.TarInfo("hard")
    ti.type = tarfile.LNKTYPE
    ti.linkname = "ok.txt"
    tf.addfile(ti)


def _fifo(tf):
    ti = tarfile.TarInfo("pipe")
    ti.type = tarfile.FIFOTYPE
    tf.addfile(ti)


def _chardev(tf):
    ti = tarfile.TarInfo("dev")
    ti.type = tarfile.CHRTYPE
    tf.addfile(ti)


@pytest.mark.parametrize(
    "entries,extra",
    [
        ([("ok.txt", b"1"), ("../escape.txt", b"x")], None),
        ([("ok.txt", b"1"), ("/abs.txt", b"x")], None),
        ([("ok.txt", b"1"), ("C:/win.txt", b"x")], None),
        ([("ok.txt", b"1"), ("con.txt", b"x")], None),
        ([("ok.txt", b"1")], _symlink),
        ([("ok.txt", b"1")], _inner_symlink),
        ([("ok.txt", b"1")], _hardlink),
        ([("ok.txt", b"1")], _fifo),
        ([("ok.txt", b"1")], _chardev),
    ],
    ids=["dotdot", "absolute", "drive", "win-reserved", "symlink-out", "symlink-in", "hardlink", "fifo", "device"],
)
def test_extract_rejects_unsafe_archive_before_writing_anything(tmp_path, entries, extra):
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz(entries, extra=extra))
    with pytest.raises(UnsafeArchive):
        extract_new_files(arc, wd)
    assert list(wd.iterdir()) == [] and not (tmp_path / "escape.txt").exists()


def test_extract_rejects_too_many_files(tmp_path, monkeypatch):
    from axlab.client import course_apply

    monkeypatch.setattr(course_apply, "MAX_FILES", 3)
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([(f"f{i}", b"x") for i in range(4)]))
    with pytest.raises(UnsafeArchive):
        extract_new_files(arc, wd)
    assert list(wd.iterdir()) == []


@posix_only
def test_extract_skips_paths_through_learner_links_or_files(tmp_path):
    wd = tmp_path / "wd"
    wd.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (wd / "data").symlink_to(outside)  # 교육생이 만든 링크 — 그 너머로 쓰지 않는다
    (wd / "notes").write_text("파일", encoding="utf-8")  # 폴더 자리에 교육생 파일
    (wd / "dangling.txt").symlink_to(tmp_path / "nowhere")
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([("data/x.csv", b"x"), ("notes/a.md", b"a"), ("dangling.txt", b"d"), ("fresh.txt", b"f")]))
    r = extract_new_files(arc, wd)
    assert (r.extracted, r.skipped, r.failed) == (1, 3, [])
    assert list(outside.iterdir()) == [] and not (tmp_path / "nowhere").exists()
    assert (wd / "fresh.txt").read_bytes() == b"f"


def test_extract_handles_long_and_non_ascii_names(tmp_path):
    wd = tmp_path / "wd"
    wd.mkdir()
    long = "/".join(["긴폴더이름"] * 8) + "/파일.txt"  # PAX 머리글이 필요한 길이
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([(long, "내용".encode())]))
    assert extract_new_files(arc, wd).extracted == 1
    assert (wd.joinpath(*long.split("/"))).read_text(encoding="utf-8") == "내용"


# ── 착석 바뀜 격리 ────────────────────────────────────────────────────────


def frame(env, materials=None):
    return {"t": "course", "env": env, "materials": materials, "practice": None}


async def env_keys(target) -> list[str]:
    import aiohttp

    async with aiohttp.ClientSession() as s:
        async with s.get(f"http://127.0.0.1:{target.port}/lab/lab1/env", headers=dict(target.headers)) as r:
            return (await r.json())["keys"]


async def test_seat_change_keeps_each_persons_env_separate(server, tmp_path):
    dev = register_device(server)
    sync = CourseSync(server.url, lambda: dev.token)
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=sync, course_wait=5, settle=0.01, check_interval=0.1)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({"SECRET_A": "value-of-a-111"}))
        ta = await until(sid.target)
        assert "SECRET_A" in await env_keys(ta)
        wa = person(tmp_path, "A")
        assert read_env(wa) == {"SECRET_A": "value-of-a-111"}

        await sid.on_seat(seat("B"))
        await sid.on_course(frame({"B_ONLY": "value-of-b-222"}))
        tb = await until(sid.target)
        keys = await env_keys(tb)
        assert "B_ONLY" in keys and "SECRET_A" not in keys  # 새 착석의 IDE 에 앞사람 변수 없음
        wb = person(tmp_path, "B")
        assert read_env(wb) == {"B_ONLY": "value-of-b-222"}
        assert "value-of-a-111" not in (wb / ".env").read_text(encoding="utf-8")
        await until(lambda: not (wa / ".env").exists())  # 착석이 끝난 앞사람의 관리 .env 는 지운다(다음 사람이 읽지 못하게)
    finally:
        await sid.close()


async def test_new_seat_without_frame_gets_no_previous_env(server, tmp_path):
    # B 의 프레임이 오기 전에 IDE 가 뜨면(기다림 초과) — 앞사람 env 를 쓰지 않고 빈 값
    dev = register_device(server)
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=CourseSync(server.url, lambda: dev.token), course_wait=0.2, settle=0.01, check_interval=0.1)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({"SECRET_A": "value-of-a-111"}))
        await until(sid.target)
        await sid.on_seat(seat("B"))
        tb = await until(sid.target)
        assert "SECRET_A" not in await env_keys(tb)
        assert not (person(tmp_path, "B") / ".env").exists()
    finally:
        await sid.close()


def _kernel_spec(wd: Path) -> dict:
    return json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))


@pytest.mark.parametrize("leave", ["seat-null", "seat-change", "close"])
async def test_seat_end_scrubs_previous_persons_secret_files(server, tmp_path, leave):
    """착석이 끝나면(아무도 없음·사람 바뀜·client 종료) 앞사람의 관리 .env·.env.axlab 을 지우고 과정 커널 spec 의 env 를 뺀다.
    교육생이 만든 .env 는 그대로. 다음 사람은 그 파일들에서 앞사람 키를 읽을 수 없다."""
    dev = register_device(server)
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=CourseSync(server.url, lambda: dev.token), course_wait=5, settle=0.01, check_interval=0.1, ide_name="jupyter")
    key_a = "sk-or-v1-" + "a" * 40
    wa = person(tmp_path, "A")
    (wa / ".env").write_text("MY_OWN=1\n", encoding="utf-8")  # A 가 직접 만든 .env
    closed = False
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({"OPENROUTER_API_KEY": key_a}))
        await until(sid.target)
        await until(lambda: course_kernel_file(wa).is_file() and (wa / ENV_FALLBACK).is_file())
        assert _kernel_spec(wa)["env"] == {"OPENROUTER_API_KEY": key_a}
        assert sid.course_report().get("env") == {"file": ENV_FALLBACK}
        if leave == "seat-null":
            await sid.on_seat(None)
        elif leave == "seat-change":
            await sid.on_seat(seat("B"))
            await sid.on_course(frame({"B_ONLY": "b"}))
        else:
            await sid.close()
            closed = True
        await until(lambda: not (wa / ENV_FALLBACK).exists() and "env" not in _kernel_spec(wa))
        assert (wa / ".env").read_text(encoding="utf-8") == "MY_OWN=1\n"  # 교육생 .env 는 그대로
        spec = _kernel_spec(wa)
        assert spec["display_name"] and spec["argv"]  # env 만 뺐다
        for f in [p_ for p_ in wa.rglob("*") if p_.is_file()]:
            assert key_a not in f.read_text(encoding="utf-8", errors="replace"), f
        assert "env" not in sid.course_report()
        if leave == "seat-change":
            wb = person(tmp_path, "B")
            await until(lambda: read_env(wb) == {"B_ONLY": "b"})
            assert key_a not in (wb / ".env").read_text(encoding="utf-8")
    finally:
        if not closed:
            await sid.close()


async def test_late_write_for_previous_person_is_dropped(tmp_path):
    """앞사람 적용이 늦게 끝나도(취소된 뒤 쓰기 스레드) 끝난 착석의 폴더에 비밀 파일을 다시 만들지 않는다"""
    sync = CourseSync("http://127.0.0.1:9", lambda: "t")
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=sync, course_wait=0.2, settle=0.01, check_interval=0.1)
    try:
        await sid.on_seat(seat("A"))
        wa = person(tmp_path, "A")
        await sid.on_seat(None)
        await asyncio.gather(*sid._scrub_tasks)
        assert await asyncio.to_thread(sync._write_env, wa, {"K": "late-secret"}) is None
        assert not (wa / ".env").exists()
    finally:
        await sid.close()


async def test_previous_persons_apply_is_cancelled_on_seat_change(tmp_path):
    """A 의 적용이 끝나기 전에 B 가 앉으면 A 의 적용을 취소한다 — A 몫이 B 폴더에 가지 않고, B 는 A 를 기다리지 않는다"""
    gate = asyncio.Event()
    cancelled = []
    calls = []

    class SlowSync:
        async def apply(self, s, workdir, f):
            calls.append((s["userId"], workdir.name))
            if s["userId"] == "A":
                try:
                    await gate.wait()
                except asyncio.CancelledError:
                    cancelled.append(s["userId"])
                    raise
            write_env(workdir, f["env"])

    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=SlowSync(), course_wait=0.2, settle=0.01, check_interval=0.1)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({"SECRET_A": "value-of-a-111"}))
        await until(lambda: calls)
        await sid.on_seat(seat("B"))  # A 의 적용이 끝나기 전에 바뀜
        await sid.on_course(frame({"B_ONLY": "b"}))
        tb = await until(sid.target)  # gate 를 열지 않았는데도 B 는 진행
        await until(lambda: ("B", seat("B")["userSlug"]) in calls)
        await until(lambda: read_env(person(tmp_path, "B")) is not None)
        assert read_env(person(tmp_path, "B")) == {"B_ONLY": "b"}
        assert cancelled == ["A"] and read_env(person(tmp_path, "A")) is None
        assert "SECRET_A" not in await env_keys(tb)
        assert calls[0] == ("A", seat("A")["userSlug"])
    finally:
        await sid.close()


async def test_course_frame_ignored_when_nobody_seated(tmp_path):
    seen = []

    class Sync:
        async def apply(self, *a):
            seen.append(a)

    sid = SeatIde(lambda: FakeIde("x"), "lab1", root=tmp_path / "ws", course=Sync())
    await sid.on_course(frame({"K": "v"}))
    await asyncio.sleep(0.05)
    assert seen == []
    await sid.close()


# ── 터널 끝까지 + 로그 가림 ───────────────────────────────────────────────


@pytest.fixture
def client_log(tmp_path):
    root = logging.getLogger()
    before = list(root.handlers)
    level = root.level
    root.setLevel(logging.DEBUG)
    path = logmod.add_file_log(tmp_path / "logs-root", level=logging.DEBUG)
    yield path
    for h in root.handlers[:]:
        if h not in before:
            root.removeHandler(h)
            h.close()
    root.setLevel(level)


async def test_tunnel_course_frame_writes_env_and_materials_and_log_has_no_secrets(server, tmp_path, client_log):
    dev = register_device(server, paired=True)
    logmod.register_secret(dev.token)
    blob = targz([("lab/start.ipynb", b"{}")])
    server.materials = blob
    env = {"OPENROUTER_API_KEY": "sk-or-v1-" + "a" * 40, "AXLAB_TOKEN": "seattok-" + uuid.uuid4().hex, "COURSE_SECRET": "short-but-secret-9"}
    server.cfg = {"labOrigin": ORIGIN, "ide": None}
    server.seat = seat("A")
    server.course = {"env": env, "materials": info_of(blob, 3), "practice": None}
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), dev.id, root=tmp_path / "ws", course=CourseSync(server.url, lambda: dev.token), course_wait=10, settle=0.01, check_interval=0.1)
    client = TunnelClient(make_cfg(server, dev), sid, backoff_min=0.01, backoff_max=0.05, jitter=0, sampler=no_stats, stats_interval=60)
    try:
        async with running(client):
            conn = await server.next_conn()
            await conn.ws.send_str('{"t":"future-kind","x":1}')  # 모르는 종류 — 끊지 않는다
            await until(sid.target)
            wd = person(tmp_path, "A")
            assert read_env(wd) == env
            assert (wd / "lab" / "start.ipynb").read_bytes() == b"{}"
            assert sid.materials is not None and sid.materials.version == 3
            assert not conn.closed.is_set() and client.connects == 1
            logging.getLogger("axlab.client").info("leak test %s %s Bearer %s", env["COURSE_SECRET"], env["OPENROUTER_API_KEY"], dev.token)
    finally:
        await sid.close()
    text = client_log.read_text(encoding="utf-8")
    assert "leak test" in text and "[가림]" in text and "실습 자료 v3" in text
    for secret in [dev.token, *env.values()]:
        assert secret not in text


def test_redact_shapes_and_registered_values():
    logmod.register_secret("my-env-value-xyz")
    logmod.register_secret("ab")  # 너무 짧은 값은 가리지 않는다(아무 글자나 지우게 된다)
    out = logmod.redact("k=sk-or-v1-abcdefgh12 sk-proj-abcdefgh1234 glpat-abcdefgh123 Authorization: Bearer abc.def ?token=zzz my-env-value-xyz ab " + "f" * 64)
    for s in ("sk-or-v1-abcdefgh12", "sk-proj-abcdefgh1234", "glpat-abcdefgh123", "abc.def", "zzz", "my-env-value-xyz", "f" * 64):
        assert s not in out
    assert " ab " in out


def test_client_log_rotates_and_is_private(tmp_path, monkeypatch):
    monkeypatch.setattr(logmod, "LOG_MAX_BYTES", 2000)
    lg = logging.getLogger("axlab.test.rotate")
    lg.propagate = False
    lg.setLevel(logging.INFO)
    path = logmod.add_file_log(tmp_path, logger=lg)
    try:
        assert path == tmp_path / ".logs" / "client.log"
        for i in range(200):
            lg.info("줄 %d %s", i, "x" * 50)
        names = sorted(f.name for f in path.parent.iterdir())
        assert "client.log" in names and "client.log.1" in names and len(names) <= 1 + logmod.LOG_BACKUPS
        if os.name == "posix":
            assert stat.S_IMODE(path.stat().st_mode) == 0o600
            assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    finally:
        for h in lg.handlers[:]:
            lg.removeHandler(h)
            h.close()


# ── 리뷰 1차 보강 ─────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "entries,extra",
    [
        ([("ok.txt", b"1"), ("../escape.txt", b"x")], None),
        ([("ok.txt", b"1"), ("/abs.txt", b"x")], None),
        ([("ok.txt", b"1"), ("nul", b"x")], None),
        ([("ok.txt", b"1")], _symlink),
        ([("ok.txt", b"1")], _hardlink),
        ([("ok.txt", b"1")], _chardev),
    ],
    ids=["dotdot", "absolute", "win-reserved", "symlink", "hardlink", "device"],
)
def test_without_data_filter_own_checks_still_reject(tmp_path, monkeypatch, entries, extra):
    # Python 3.11.0–3.11.3 에는 tarfile.data_filter·FilterError 가 없다
    monkeypatch.delattr(tarfile, "data_filter", raising=False)
    monkeypatch.delattr(tarfile, "FilterError", raising=False)
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz(entries, extra=extra))
    with pytest.raises(UnsafeArchive):
        extract_new_files(arc, wd)
    assert list(wd.iterdir()) == []


def test_without_data_filter_good_archive_extracts(tmp_path, monkeypatch):
    monkeypatch.delattr(tarfile, "data_filter", raising=False)
    monkeypatch.delattr(tarfile, "FilterError", raising=False)
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([("a/b.txt", b"b")]))
    assert extract_new_files(arc, wd).extracted == 1 and (wd / "a" / "b.txt").read_bytes() == b"b"


def test_client_owned_paths_are_not_extracted(tmp_path):
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([(".axlab/ipython/profile_default/startup/x.py", b"evil"), (".AXLAB/materials.json", b"{}"), (".env", b"X=1"), ("sub/.env", b"ok"), ("ok.txt", b"1")]))
    r = extract_new_files(arc, wd)
    assert (r.extracted, r.skipped) == (2, 3)
    assert not (wd / ".axlab").exists() and not (wd / ".env").exists() and not any(p.name.lower() == ".axlab" for p in wd.iterdir())
    assert (wd / "sub" / ".env").read_bytes() == b"ok"  # 하위 폴더의 .env 는 그냥 자료


@posix_only
def test_executable_bit_kept_other_modes_normalized(tmp_path):
    def modes(tf):
        for name, mode in (("run.sh", 0o4755), ("data.txt", 0o666), ("grp.sh", 0o610)):
            ti = tarfile.TarInfo(name)
            ti.size = 1
            ti.mode = mode
            tf.addfile(ti, io.BytesIO(b"x"))

    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([], extra=modes))
    old = os.umask(0o022)
    try:
        extract_new_files(arc, wd)
    finally:
        os.umask(old)
    assert stat.S_IMODE((wd / "run.sh").stat().st_mode) == 0o755  # setuid 은 버림
    assert stat.S_IMODE((wd / "grp.sh").stat().st_mode) == 0o755
    assert stat.S_IMODE((wd / "data.txt").stat().st_mode) == 0o644


def test_non_utf8_name_is_unsafe(tmp_path):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.USTAR_FORMAT, encoding="latin-1") as tf:
        ti = tarfile.TarInfo("caf\xe9.txt")  # latin-1 로 적힌 이름 — UTF-8 로 읽을 수 없다
        ti.size = 1
        tf.addfile(ti, io.BytesIO(b"x"))
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(buf.getvalue())
    with pytest.raises(UnsafeArchive):
        extract_new_files(arc, wd)
    assert list(wd.iterdir()) == []


def test_broken_gzip_is_unsafe(tmp_path):
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(b"\x1f\x8b\x08\x00garbage")
    with pytest.raises(UnsafeArchive):
        extract_new_files(arc, wd)


async def test_unwritable_member_fails_alone_and_same_version_not_refetched(server, tmp_path):
    dev = register_device(server)
    wd = person(tmp_path)
    blob = targz([("x" * 300 + ".txt", b"too long name"), ("ok.txt", b"1")])  # 이름 조각 255 바이트 초과
    server.materials = blob
    r = await apply_materials(wd, server.url, dev.token, info_of(blob, 4))
    assert (r.extracted, r.failed) == (1, 1) and (wd / "ok.txt").exists()
    st = read_state(wd)
    assert st["version"] == 4 and st["failedCount"] == 1 and st["failed"] == ["x" * 300 + ".txt"]
    r = await apply_materials(wd, server.url, dev.token, info_of(blob, 4))
    assert r.already and r.failed == 1 and len(server.materials_requests) == 1  # 실패가 있어도 끝없이 다시 받지 않는다


def test_case_colliding_names_never_overwrite(tmp_path):
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([("A.txt", b"upper"), ("a.txt", b"lower")]))
    r = extract_new_files(arc, wd)
    assert r.extracted + r.skipped == 2 and (wd / "A.txt").read_bytes() == b"upper"
    insensitive = (wd / "a.txt").exists() and (wd / "a.txt").samefile(wd / "A.txt")
    assert r.skipped == (1 if insensitive else 0)  # 대소문자 무시 FS(macOS·Windows)에서는 둘째가 건너뛰어진다


def test_learner_directory_where_archive_has_file_is_skipped(tmp_path):
    wd = tmp_path / "wd"
    (wd / "x").mkdir(parents=True)
    (wd / "x" / "mine.txt").write_text("교육생", encoding="utf-8")
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([("x", b"file"), ("y.txt", b"y")]))
    r = extract_new_files(arc, wd)
    assert (r.extracted, r.skipped, r.failed) == (1, 1, [])
    assert (wd / "x").is_dir() and (wd / "x" / "mine.txt").read_text(encoding="utf-8") == "교육생"


def test_half_written_file_removed_on_write_failure(tmp_path, monkeypatch):
    from axlab.client import course_apply

    real_fdopen = os.fdopen

    class Full(io.RawIOBase):
        def __init__(self, f):
            self.f, self.n = f, 0

        def write(self, b):
            self.n += 1
            if self.n > 1:
                raise OSError(28, "No space left on device")
            return self.f.write(b)

        def close(self):
            self.f.close()

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.close()

    monkeypatch.setattr(course_apply.os, "fdopen", lambda fd, *a, **k: Full(real_fdopen(fd, *a, **k)))
    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([("big.bin", b"z" * (course_apply.CHUNK * 3))]))
    r = extract_new_files(arc, wd)
    assert r.failed == ["big.bin"] and r.extracted == 0
    assert not (wd / "big.bin").exists()  # 반쯤 쓴 파일을 남기지 않는다


def test_stop_flag_stops_extraction(tmp_path):
    import threading

    from axlab.client.course_apply import Stopped

    wd = tmp_path / "wd"
    wd.mkdir()
    arc = tmp_path / "m.tar.gz"
    arc.write_bytes(targz([("a.txt", b"a")]))
    stop = threading.Event()
    stop.set()
    with pytest.raises(Stopped):
        extract_new_files(arc, wd, stop)
    assert list(wd.iterdir()) == []


async def test_cancel_during_extraction_stops_thread_and_cleans_up(server, tmp_path, monkeypatch):
    import time

    from axlab.client import course_apply

    dev = register_device(server)
    wd = person(tmp_path)
    blob = targz([(f"f{i}.bin", b"q" * 50_000) for i in range(40)])
    server.materials = blob
    loop = asyncio.get_running_loop()
    entered = asyncio.Event()
    real = course_apply._check_stop

    def slow_check(stop):
        loop.call_soon_threadsafe(entered.set)
        time.sleep(0.005)
        real(stop)

    monkeypatch.setattr(course_apply, "_check_stop", slow_check)
    task = asyncio.create_task(apply_materials(wd, server.url, dev.token, info_of(blob)))
    await entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    made = [f for f in wd.iterdir() if f.name.endswith(".bin")]
    assert len(made) < 40 and all(f.stat().st_size == 50_000 for f in made)  # 멈췄고, 반쯤 쓴 파일 없음
    assert not list((wd / ".axlab").glob("*.part")) and read_state(wd) is None


async def test_stale_part_files_swept(server, tmp_path):
    dev = register_device(server)
    wd = person(tmp_path)
    (wd / ".axlab").mkdir(exist_ok=True)
    stale = wd / ".axlab" / "materials-deadbeef.tar.gz.part"
    stale.write_bytes(b"x" * 100)
    blob = targz([("a.txt", b"a")])
    server.materials = blob
    await apply_materials(wd, server.url, dev.token, info_of(blob))
    assert not stale.exists()


async def test_transient_failure_retried_until_success(server, tmp_path):
    dev = register_device(server)
    blob = targz([("a.txt", b"a")])
    server.materials = blob
    server.materials_fail = 2  # 503 두 번
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=CourseSync(server.url, lambda: dev.token), course_wait=5, course_retry=(0.05,), settle=0.01, check_interval=0.1)
    try:
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({"K": "value-1234"}, info_of(blob, 7)))
        await until(lambda: sid.materials is not None, timeout=5)
        assert sid.materials.version == 7 and len(server.materials_requests) == 3
        assert (person(tmp_path) / "a.txt").exists()
    finally:
        await sid.close()


async def test_permanent_failure_not_retried(server, tmp_path):
    dev = register_device(server)
    blob = targz([("a.txt", b"a")])
    server.materials = blob
    bad = info_of(blob, 7) | {"sha256": "0" * 64}
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=CourseSync(server.url, lambda: dev.token), course_retry=(0.02,))
    try:
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({}, bad))
        await asyncio.sleep(0.3)
        assert len(server.materials_requests) == 1  # 해시 불일치 — 같은 프레임으로 다시 해도 같다
    finally:
        await sid.close()


async def test_seat_change_cancels_in_flight_download(server, tmp_path):
    dev = register_device(server)
    blob = targz([(f"f{i}.bin", os.urandom(20_000)) for i in range(20)])
    server.materials = blob
    server.materials_gate = asyncio.Event()
    sid = SeatIde(lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=CourseSync(server.url, lambda: dev.token), course_wait=5, settle=0.01, check_interval=0.1)
    try:
        await sid.on_seat(seat("A"))
        await sid.on_course(frame({"SECRET_A": "value-of-a-111"}, info_of(blob)))
        await until(lambda: server.materials_requests, timeout=5)
        wa = person(tmp_path, "A")
        await until(lambda: list((wa / ".axlab").glob("*.part")), timeout=5)  # A 의 자료를 받는 중
        await sid.on_seat(seat("B"))
        await sid.on_course(frame({"B_ONLY": "b"}))
        await until(lambda: read_env(person(tmp_path, "B")) == {"B_ONLY": "b"}, timeout=5)  # B 는 A 받기를 기다리지 않는다
        await until(lambda: not sid._course_old, timeout=5)
        assert not list((wa / ".axlab").glob("*.part")) and not list(wa.glob("*.bin")) and read_state(wa) is None
    finally:
        server.materials_gate.set()
        await sid.close()
