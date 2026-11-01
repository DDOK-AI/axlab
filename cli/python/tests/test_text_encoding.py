"""Windows 텍스트 인코딩 — client 패키지는 기본 인코딩(cp1252·cp949)에 기대지 않는다.

- 정적 검사: src/axlab 의 텍스트 파일 열기·읽기·쓰기와 텍스트 모드 subprocess 에 encoding 이 빠진 곳 0(바이너리 모드는 제외).
- 동작 검사: 기본 인코딩이 cp1252 인 Python(PYTHONUTF8=0 + PYTHONIOENCODING=cp1252, locale 흉내)에서 설치 로그·uv 출력·
  kernel.json·settings.json·.env 를 써도 UnicodeEncodeError 없이 utf-8 로 남는다.
"""

from __future__ import annotations

import ast
import io
import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src" / "axlab"

# open 처럼 텍스트/바이너리 모드를 받는 호출: 함수 이름 → 모드 인자 위치(위치 인자 기준)
_MODE_POS = {"open": 1, "fdopen": 1, "write_text": None, "read_text": None, "TextIOWrapper": None}
# 텍스트 파일과 무관한 같은 이름 — 소유 객체 이름으로 거른다(os.open 은 fd, tarfile.open 은 자체 encoding, webbrowser.open 은 주소)
_NOT_TEXT_OWNERS = {"os": {"open"}, "tarfile": {"open"}, "webbrowser": {"open"}, "zipfile": {"open"}}
_SUBPROCESS = {"run", "Popen", "check_output", "check_call", "call"}


def _call_name(node: ast.Call) -> tuple[str | None, str | None]:
    f = node.func
    if isinstance(f, ast.Name):
        return None, f.id
    if isinstance(f, ast.Attribute):
        owner = f.value.id if isinstance(f.value, ast.Name) else None
        return owner, f.attr
    return None, None


def _kw(node: ast.Call, name: str) -> ast.expr | None:
    return next((k.value for k in node.keywords if k.arg == name), None)


def _is_true(v: ast.expr | None) -> bool:
    return isinstance(v, ast.Constant) and v.value is True


def _binary_mode(node: ast.Call, pos: int | None) -> bool:
    mode = _kw(node, "mode")
    if mode is None and pos is not None and len(node.args) > pos:
        mode = node.args[pos]
    return isinstance(mode, ast.Constant) and isinstance(mode.value, str) and "b" in mode.value


def find_missing_encoding(root: Path = SRC) -> list[str]:
    bad: list[str] = []
    for py in sorted(root.rglob("*.py")):
        tree = ast.parse(py.read_text(encoding="utf-8"), filename=str(py))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            owner, name = _call_name(node)
            where = f"{py.relative_to(root.parent)}:{node.lineno} {owner + '.' if owner else ''}{name}("
            if name in _MODE_POS and name not in _NOT_TEXT_OWNERS.get(owner or "", set()):
                if _kw(node, "encoding") is None and not _binary_mode(node, _MODE_POS[name]):
                    bad.append(where)
            elif owner in ("subprocess", "asyncio") and name in _SUBPROCESS:
                text = _is_true(_kw(node, "text")) or _is_true(_kw(node, "universal_newlines"))
                if text and _kw(node, "encoding") is None:
                    bad.append(where)
    return bad


def test_no_text_io_without_explicit_encoding():
    assert find_missing_encoding() == []


def test_tests_also_use_explicit_encoding():
    """시험도 Windows CI 에서 돈다 — 한국어를 쓰는 시험 파일·자식 출력도 기본 인코딩에 기대지 않는다"""
    assert find_missing_encoding(Path(__file__).resolve().parent) == []


def test_static_check_catches_missing_encoding(tmp_path):
    """검사기 자체 시험 — 빠진 곳은 잡고, 바이너리·os.open·tarfile.open 은 통과"""
    pkg = tmp_path / "axlab"
    pkg.mkdir()
    (pkg / "m.py").write_text(
        textwrap.dedent(
            """
            import os, subprocess, tarfile
            from pathlib import Path
            open("a")
            open("a", "w")
            Path("a").read_text()
            Path("a").write_text("x")
            os.fdopen(3, "w")
            subprocess.run(["x"], text=True)
            subprocess.Popen(["x"], universal_newlines=True)
            open("a", "rb")
            open("a", mode="ab")
            os.fdopen(3, "wb")
            Path("a").read_text(encoding="utf-8")
            os.open("a", os.O_RDONLY)
            tarfile.open("a.tgz")
            subprocess.run(["x"])
            subprocess.run(["x"], text=True, encoding="utf-8", errors="replace")
            """
        ),
        encoding="utf-8",
    )
    lines = [b.split(":")[1].split()[0] for b in find_missing_encoding(pkg)]
    assert lines == ["4", "5", "6", "7", "8", "9", "10"]


# ── 동작: 기본 인코딩이 utf-8 이 아닌 Python 에서 ───────────────────────────────
# Windows 는 그 자체로 cp1252(한국어 Windows 는 cp949), POSIX 는 C 로캘 + UTF-8 모드 끔으로 ascii.
# 화면 출력은 PYTHONIOENCODING=cp1252 로 — 파이프로 넘긴 Windows 화면과 같다.
_NON_UTF8_ENV = {"PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0", "PYTHONIOENCODING": "cp1252", "LC_ALL": "C", "LANG": "C"}

_CHILD = r"""
import json, locale, logging, sys, time
from pathlib import Path
work, uv, mode = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
enc = locale.getencoding().lower().replace("-", "")
if mode == "server":
    # 강사 PC 진입점(axlab server) — server 확장이 없을 때의 한국어 안내가 파이프에서 죽지 않고 utf-8 로 나간다
    from axlab import cli as top
    top.server_mod.available = lambda: False
    rc = top.main(["server"])
    print("ENC", sys.stdout.encoding, sys.stderr.encoding, rc, flush=True)
    sys.exit(0)
if mode == "control":
    try:
        (work / "x.txt").write_text("과정 ╰─▶")  # encoding 없음 — 이 Python 에서는 깨져야 한다
        print("CONTROL-NOERROR", enc)
    except UnicodeEncodeError as e:
        print("CONTROL-BROKE", enc)
    sys.exit(0)

from axlab.client import cli, course_apply, ide_jupyter, ide_vscode, practice_env
cli.setup_logging()
logging.getLogger("axlab.test").warning("화면 로그 ╰─▶ 한국어")
print("화면 출력 ╰─▶ 한국어", flush=True)
wd = work / "wd"
wd.mkdir()
course_apply.write_env(wd, {"GREETING": "안녕하세요 ╰─▶"})
ide_vscode.set_interpreter(wd, Path("/과정/파이썬/python"))
ide_jupyter.write_course_kernel(wd, Path("/과정/파이썬/python"), {"NOTE": "값 ─ 한국어"}, "과정 커널 ─")
course_apply._write_state(wd, {"version": 1, "note": "자료 ─"})
assert course_apply.read_state(wd)["note"] == "자료 ─"
cdir = work / "course"
cdir.mkdir()
practice_env.ensure_course_venv(cdir, ["ipykernel==7.4.0"], uv)
deadline = time.time() + 30
while (st := practice_env.practice_state(cdir)).state == "installing" and time.time() < deadline:
    time.sleep(0.05)
print("STATE", json.dumps({"state": st.state, "error": st.error}, ensure_ascii=True), flush=True)
"""

_UV_OUTPUT = "Using Python 3.14.3 environment at: .venv\n  × No solution found when resolving dependencies:\n  ╰─▶ Because 한국어패키지 was not found"


def _run_child(tmp_path: Path, uv: Path, mode: str) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if not k.startswith("LC_")}
    env.update(_NON_UTF8_ENV, PYTHONPATH=str(SRC.parent))
    # `-c` 로 넘기지 않는다 — 한국어가 든 명령줄은 C 로캘(ascii)에서 자식이 풀지 못한다. 소스 파일은 늘 utf-8 로 읽힌다(PEP 3120).
    script = tmp_path / "_child.py"
    script.write_text(_CHILD, encoding="utf-8")
    return subprocess.run([sys.executable, str(script), str(tmp_path), str(uv), mode], capture_output=True, env=env, timeout=90)


@pytest.fixture
def non_utf8(tmp_path):
    from tests.test_practice_env import FakeUv

    uv = FakeUv(tmp_path)
    uv.configure(fail=True, output=_UV_OUTPUT)
    out = _run_child(tmp_path, uv.path, "control")
    assert out.returncode == 0, out.stderr.decode("utf-8", "replace")
    if b"CONTROL-BROKE" not in out.stdout:
        pytest.skip(f"이 환경에서는 기본 인코딩을 utf-8 이 아닌 것으로 만들지 못해요: {out.stdout!r}")
    return tmp_path, uv


def test_client_writes_utf8_when_default_encoding_is_not_utf8(non_utf8):
    tmp_path, uv = non_utf8
    out = _run_child(tmp_path, uv.path, "run")
    err = out.stderr.decode("utf-8")  # 파이프(터미널 아님)는 utf-8 로 바뀐다 — 한국어가 '?' 로 깨지지 않는다
    assert out.returncode == 0, err
    assert "Logging error" not in err and "UnicodeEncodeError" not in err, err
    assert "화면 로그 ╰─▶ 한국어" in err
    assert "화면 출력 ╰─▶ 한국어" in out.stdout.decode("utf-8")
    wd = tmp_path / "wd"
    assert "안녕하세요 ╰─▶" in (wd / ".env").read_bytes().decode("utf-8")
    vs = json.loads((wd / ".vscode" / "settings.json").read_bytes().decode("utf-8"))
    assert vs["python.defaultInterpreterPath"] == str(Path("/과정/파이썬/python"))  # Windows 는 \\과정\\파이썬\\python
    spec = json.loads(ide_kernel(wd).read_bytes().decode("utf-8"))
    assert spec["display_name"] == "과정 커널 ─" and spec["env"] == {"NOTE": "값 ─ 한국어"}
    # 설치 로그·uv 출력: 상자 글자·한국어가 utf-8 로 남고, 실패 한 줄에 uv 의 오류 문장이 그대로
    log_text = (tmp_path / "course" / ".venv-install.log").read_bytes().decode("utf-8")
    assert "╰─▶ Because 한국어패키지" in log_text and "# 패키지: ipykernel==7.4.0" in log_text
    state = json.loads(out.stdout.decode("utf-8").split("STATE ", 1)[1])
    assert state["state"] == "failed" and "No solution found" in state["error"] and "한국어패키지" in state["error"], state
    assert "charmap" not in state["error"] and "UnicodeEncodeError" not in state["error"]


def ide_kernel(wd: Path) -> Path:
    from axlab.client.ide_jupyter import course_kernel_file

    return course_kernel_file(wd)


def test_uv_output_with_invalid_utf8_bytes_is_replaced_not_fatal(tmp_path):
    """uv 출력에 utf-8 이 아닌 바이트가 섞여도(errors='replace') 설치 스레드가 죽지 않고 실패 한 줄이 나온다"""
    import asyncio

    from axlab.client import practice_env as pe
    from tests.test_practice_env import FakeUv, settled

    uv = FakeUv(tmp_path)
    uv.configure(fail=True, output="error: bad \udcff byte")  # 가짜 uv 가 surrogateescape 로 0xff 바이트를 낸다
    cdir = tmp_path / "c"
    cdir.mkdir()
    try:
        pe.ensure_course_venv(cdir, ["ipykernel==7.4.0"], uv.path)
        st = asyncio.run(settled(cdir))
        assert st.state == "failed" and "bad" in (st.error or "")
        assert "�" in (cdir / ".venv-install.log").read_text(encoding="utf-8")
    finally:
        pe.stop_installs()
        pe.forget_all()


def test_server_entry_point_output_survives_non_utf8_pipe(non_utf8):
    tmp_path, uv = non_utf8
    out = _run_child(tmp_path, uv.path, "server")
    assert out.returncode == 0, out.stderr.decode("utf-8", "replace")
    text = out.stdout.decode("utf-8")
    assert "강사 PC 서버는 server 확장이 필요해요" in text
    assert "ENC utf-8 utf-8 1" in text


# ── safe_console 단위 ──────────────────────────────────────────────────────


class _Tty(io.TextIOWrapper):
    def isatty(self) -> bool:
        return True


def _streams(monkeypatch, out, err):
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setattr(sys, "stderr", err)


def test_safe_console_pipe_becomes_utf8_tty_keeps_encoding(monkeypatch):
    from axlab.console import safe_console

    pipe = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    tty = _Tty(io.BytesIO(), encoding="cp949")
    _streams(monkeypatch, pipe, tty)
    safe_console()
    assert (pipe.encoding, pipe.errors) == ("utf-8", "replace")
    assert (tty.encoding, tty.errors) == ("cp949", "replace")
    pipe.write("한국어 ╰─▶")
    tty.write("한국어 ╰─▶ \u00e9")  # 못 담는 글자가 있어도 죽지 않는다(replace)
    pipe.flush()
    tty.flush()
    assert pipe.buffer.getvalue().decode("utf-8") == "한국어 ╰─▶"


def test_safe_console_utf8_strict_gets_replace_for_lone_surrogates(monkeypatch):
    from axlab.console import safe_console

    strict = io.TextIOWrapper(io.BytesIO(), encoding="utf-8", errors="strict")
    other = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
    _streams(monkeypatch, strict, other)
    safe_console()
    assert strict.errors == "replace"
    strict.write("파일 \udcff")
    strict.flush()
    assert strict.buffer.getvalue().decode("utf-8") == "파일 ?"
