"""과정 가상 환경 — 가짜 uv(작은 Python 스크립트)로 설치·건너뛰기·실패·환경 변수, 커널 spec·settings.json, IDE 를 붙들지 않음,
stats 보고. 실제 uv 로 base 묶음 설치 하나(slow — uv 가 없으면 건너뜀)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import stat
import sys
import uuid
from pathlib import Path

import pytest

from axlab.client import practice_env as pe
from axlab.client.course_apply import CourseSync
from axlab.client.ide_jupyter import COURSE_KERNEL, JupyterIde, course_kernel_file, write_course_kernel
from axlab.client.ide_vscode import INTERPRETER_KEY, set_interpreter
from axlab.client.log import register_secret
from axlab.client.seat import SeatIde
from axlab.client.tunnel import TunnelClient
from axlab.client.workspace import workspace_for

from .conftest import register_device
from .ide_helpers import FakeIde, seat, until
from .test_relay import make_cfg, no_stats, running

posix_only = pytest.mark.skipif(os.name != "posix", reason="POSIX 권한")
ORIGIN = "http://127.0.0.1:3001"
BASE = ["ipykernel==7.4.0"]
DATA = ["ipykernel==7.4.0", "pandas==3.0.6", "numpy==2.4.6", "matplotlib==3.11.2", "seaborn==0.13.2"]

# 가짜 uv: 같은 폴더의 fake-uv.json 으로 동작을 정한다(uv 에는 허용 목록 환경 변수만 가므로 설정은 파일로).
# 부를 때마다 calls.jsonl 에 (인자, 환경 변수 이름) 한 줄.
FAKE_UV = r'''
import json, os, sys, time
from pathlib import Path
here = Path(__file__).resolve().parent
def out(text):  # 진짜 uv 처럼 언제나 utf-8 바이트로(Windows 파이프의 기본 cp1252 에 기대지 않는다)
    sys.stdout.buffer.write((text + "\n").encode("utf-8", "surrogateescape"))
    sys.stdout.buffer.flush()
cfg = json.loads((here / "fake-uv.json").read_text(encoding="utf-8"))
args = sys.argv[1:]
with open(here / "calls.jsonl", "a", encoding="utf-8") as f:
    f.write(json.dumps({"args": args, "env": sorted(os.environ)}) + "\n")
while args and args[0] in ("--color", "--no-progress"):
    args = args[2:] if args[0] == "--color" else args[1:]
cmd = args[0]
gate = cfg.get("gate")
if gate:
    while not Path(gate).exists():
        time.sleep(0.02)
if cmd == "venv":
    venv = Path(args[-1])
    py = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    py.parent.mkdir(parents=True, exist_ok=True)
    py.write_text("fake", encoding="utf-8")
    (venv / "pyvenv.cfg").write_text("version_info = %d.%d.0\n" % sys.version_info[:2], encoding="utf-8")
    out("Creating virtual environment at: " + str(venv))
elif cmd == "pip":
    out(cfg.get("output", "Installed"))
    if cfg.get("fail"):
        sys.exit(1)
    venv = Path(args[args.index("--python") + 1]).parent.parent
    site = venv / ("Lib" if os.name == "nt" else "lib/python%d.%d" % sys.version_info[:2]) / "site-packages"
    for req in args[args.index("--") + 1:]:
        (site / req.split("==")[0]).mkdir(parents=True, exist_ok=True)
'''


class FakeUv:
    def __init__(self, root: Path):
        self.dir = root / "fake-uv"
        self.dir.mkdir()
        script = self.dir / "uv.py"
        script.write_text(FAKE_UV, encoding="utf-8")
        self.configure()
        if os.name == "nt":
            self.path = self.dir / "uv.cmd"
            self.path.write_text(f'@"{sys.executable}" "{script}" %*\r\n', encoding="utf-8")
        else:
            self.path = self.dir / "uv"
            self.path.write_text(f"#!{sys.executable}\n" + FAKE_UV, encoding="utf-8")
            self.path.chmod(0o755)

    def configure(self, **cfg) -> None:
        (self.dir / "fake-uv.json").write_text(json.dumps(cfg), encoding="utf-8")

    def calls(self) -> list[dict]:
        f = self.dir / "calls.jsonl"
        if not f.exists():
            return []
        return [json.loads(x) for x in f.read_text(encoding="utf-8").splitlines() if x.strip()]

    def commands(self) -> list[str]:
        out = []
        for c in self.calls():
            a = [x for x in c["args"] if x not in ("--color", "never", "--no-progress")]
            out.append(a[0])
        return out


@pytest.fixture
def fake_uv(tmp_path):
    return FakeUv(tmp_path)


@pytest.fixture(autouse=True)
def _clean_jobs():
    yield
    pe.stop_installs()
    pe.forget_all()


def course_dir(tmp_path: Path) -> Path:
    d = tmp_path / "ws" / "c-0000000000000001"
    d.mkdir(parents=True, exist_ok=True)
    return d


async def settled(cdir: Path, timeout: float = 15.0) -> pe.PracticeState:
    return await until(lambda: (s := pe.practice_state(cdir)) is not None and s.state != "installing" and s, timeout)


# ── 설치·건너뛰기 ──────────────────────────────────────────────────────────


async def test_same_list_not_reinstalled_changed_list_reinstalls(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    first = pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    assert first.state == "installing"
    st = await settled(cdir)
    assert st.state == "ready" and st.python == pe.venv_python(cdir / ".venv")
    assert fake_uv.commands() == ["venv", "pip"]
    venv_call, pip_call = fake_uv.calls()
    assert venv_call["args"][-4:] == ["--python", sys.executable, "--no-project", str(cdir / ".venv")]
    assert pip_call["args"][-2:] == ["--", *BASE] and str(st.python) in pip_call["args"]
    assert (cdir / ".venv" / ".axlab-req").read_text(encoding="utf-8").strip() == pe.requirement_hash(BASE)
    log_text = (cdir / ".venv-install.log").read_text(encoding="utf-8")
    assert "ipykernel==7.4.0" in log_text and "Creating virtual environment" in log_text

    again = pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    assert again.state == "ready"
    assert fake_uv.commands() == ["venv", "pip"]  # 같은 목록 — 다시 설치하지 않음

    assert pe.ensure_course_venv(cdir, DATA, fake_uv.path).state == "installing"
    st = await settled(cdir)
    assert st.state == "ready"
    assert fake_uv.commands() == ["venv", "pip", "pip"]  # 같은 Python 판의 venv 는 그대로 두고 패키지만
    assert fake_uv.calls()[-1]["args"][-len(DATA) :] == DATA
    assert (cdir / ".venv" / ".axlab-req").read_text(encoding="utf-8").strip() == pe.requirement_hash(DATA)


async def test_venv_of_other_python_version_is_recreated(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    await settled(cdir)
    (cdir / ".venv" / "pyvenv.cfg").write_text("version_info = 3.9.1\n", encoding="utf-8")
    (cdir / ".venv" / "stale.txt").write_text("x", encoding="utf-8")
    (cdir / ".venv" / ".axlab-req").write_text("other\n", encoding="utf-8")
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    assert (await settled(cdir)).state == "ready"
    assert fake_uv.commands() == ["venv", "pip", "venv", "pip"]
    assert not (cdir / ".venv" / "stale.txt").exists()


async def test_list_changed_while_installing_installs_again_after(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    gate = tmp_path / "gate"
    fake_uv.configure(gate=str(gate))
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    assert pe.ensure_course_venv(cdir, BASE, fake_uv.path).state == "installing"  # 같은 목록 — 그대로
    assert pe.ensure_course_venv(cdir, DATA, fake_uv.path).state == "installing"
    gate.write_text("go", encoding="utf-8")
    st = await settled(cdir)
    assert st.state == "ready"
    assert fake_uv.commands() == ["venv", "pip", "pip"]
    assert (cdir / ".venv" / ".axlab-req").read_text(encoding="utf-8").strip() == pe.requirement_hash(DATA)


async def test_none_preset_makes_no_venv(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    st = pe.ensure_course_venv(cdir, [], fake_uv.path)
    assert st == pe.NONE and st.report() == {"state": "none"}
    await asyncio.sleep(0.1)
    assert not (cdir / ".venv").exists() and fake_uv.calls() == []
    assert pe.kernel_python(st, cdir) == Path(sys.executable)


# ── 실패 ───────────────────────────────────────────────────────────────────

OFFLINE_OUTPUT = """Using Python 3.14.3 environment at: .venv
error: Request failed after 3 retries in 5.9s
  Caused by: Failed to fetch: `https://pypi.org/simple/ipykernel/`
  Caused by: error sending request for url (https://pypi.org/simple/ipykernel/)
  Caused by: client error (Connect)
  Caused by: dns error
  Caused by: failed to lookup address information: nodename nor servname provided, or not known"""

RESOLVE_OUTPUT = """Using Python 3.14.3 environment at: .venv
  × No solution found when resolving dependencies:
  ╰─▶ Because nonexistpkg-zzzq was not found in the package registry and you
      require nonexistpkg-zzzq==1.0, we can conclude that your requirements
      are unsatisfiable."""


async def test_offline_failure_shows_internet_message(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    fake_uv.configure(fail=True, output=OFFLINE_OUTPUT)
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    st = await settled(cdir)
    assert st.state == "failed" and st.error == "패키지를 설치하지 못했어요 — 인터넷 연결을 확인해 주세요"
    assert st.report() == {"state": "failed", "error": pe.OFFLINE_ERROR}
    assert not (cdir / ".venv" / ".axlab-req").exists()
    assert "dns error" in (cdir / ".venv-install.log").read_text(encoding="utf-8")
    assert pe.kernel_python(st, cdir) == Path(sys.executable)  # 쓸 수 있는 venv 가 없다(ipykernel 없음)
    assert st.transient


async def test_other_failure_is_one_short_line(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    fake_uv.configure(fail=True, output=RESOLVE_OUTPUT)
    pe.ensure_course_venv(cdir, ["nonexistpkg-zzzq==1.0"], fake_uv.path)
    st = await settled(cdir)
    assert st.state == "failed" and st.error is not None
    assert st.error.startswith("패키지를 설치하지 못했어요 — No solution found")
    assert "nonexistpkg-zzzq" in st.error and "\n" not in st.error and len(st.error) <= pe.ERROR_MAX
    assert not st.transient  # 다시 해도 같은 결과


def test_summarize_failure_hides_credentials_and_secrets():
    register_secret("very-secret-proxy-pw")
    out = pe.summarize_failure("error: Failed to fetch: `https://alice:pw123@mirror.example/simple/x/` token very-secret-proxy-pw\n" + "x" * 500)
    assert "pw123" not in out and "very-secret-proxy-pw" not in out and "alice" not in out
    assert len(out) <= pe.ERROR_MAX
    assert pe.summarize_failure("") == pe.INSTALL_ERROR


async def test_no_uv_fails_without_venv(tmp_path):
    cdir = course_dir(tmp_path)
    st = pe.ensure_course_venv(cdir, BASE, None)
    assert st.state == "failed" and "uv" in (st.error or "")
    assert not (cdir / ".venv").exists()


def test_option_like_requirement_rejected_before_uv(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    st = pe.ensure_course_venv(cdir, ["--index-url=http://evil/"], fake_uv.path)
    assert st.state == "failed" and fake_uv.calls() == []


# ── uv 환경·찾기 ───────────────────────────────────────────────────────────


async def test_uv_gets_allowlisted_env_only(tmp_path, fake_uv, monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-v1-" + "b" * 40)
    monkeypatch.setenv("COURSE_SECRET", "x")
    monkeypatch.setenv("UV_INDEX_URL", "http://somewhere/simple")
    monkeypatch.setenv("UV_CACHE_DIR", str(tmp_path / "uvcache"))
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy:3128")
    monkeypatch.setenv("LC_ALL", "C.UTF-8")
    cdir = course_dir(tmp_path)
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    await settled(cdir)
    for call in fake_uv.calls():
        names = {n.upper() for n in call["env"]}
        assert {"UV_CACHE_DIR", "HTTPS_PROXY", "LC_ALL"} <= names
        assert not names & {"OPENROUTER_API_KEY", "COURSE_SECRET", "UV_INDEX_URL", "VIRTUAL_ENV"}


def test_uv_env_allowlist_windows_and_posix():
    environ = {
        "PATH": "p", "HOME": "h", "USERPROFILE": "u", "SYSTEMROOT": "s", "WINDIR": "w", "TEMP": "t", "TMP": "t2",
        "APPDATA": "a", "LOCALAPPDATA": "la", "LANG": "ko_KR.UTF-8", "LC_CTYPE": "c", "UV_CACHE_DIR": "uc",
        "HTTP_PROXY": "hp", "https_proxy": "hs", "NO_PROXY": "np", "OPENAI_API_KEY": "k", "UV_INDEX_URL": "i", "PYTHONPATH": "pp",
    }  # fmt: skip
    nt = pe.uv_env(environ, windows=True)
    assert set(nt) == set(environ) - {"OPENAI_API_KEY", "UV_INDEX_URL", "PYTHONPATH"}
    posix = pe.uv_env(environ, windows=False)
    assert set(posix) == {"PATH", "HOME", "LANG", "LC_CTYPE", "UV_CACHE_DIR", "HTTP_PROXY", "https_proxy", "NO_PROXY"}


def test_find_uv_order(tmp_path):
    def exe(d: Path) -> Path:
        d.mkdir(parents=True, exist_ok=True)
        p = d / ("uv.exe" if os.name == "nt" else "uv")
        p.write_text("", encoding="utf-8")
        p.chmod(0o755)
        return p

    forced = exe(tmp_path / "forced")
    on_path = exe(tmp_path / "onpath")
    home = tmp_path / "home"
    local = exe(home / ".local" / "bin")
    installed = exe(tmp_path / "installdir")
    assert pe.find_uv({"AXLAB_UV": str(forced), "PATH": str(on_path.parent)}, home=home) == forced
    assert pe.find_uv({"AXLAB_UV": str(tmp_path / "missing")}, home=home) is None  # 정한 것이 없으면 다른 데서 찾지 않는다
    assert pe.find_uv({"PATH": str(on_path.parent)}, home=home) == on_path
    assert pe.find_uv({"PATH": str(tmp_path / "empty"), "UV_INSTALL_DIR": str(installed.parent)}, home=home) == installed
    assert pe.find_uv({"PATH": str(tmp_path / "empty")}, home=home) == local
    assert pe.find_uv({"PATH": str(tmp_path / "empty")}, home=tmp_path / "nobody") is None


def test_venv_python_per_os(tmp_path):
    assert pe.venv_python(tmp_path, windows=True) == tmp_path / "Scripts" / "python.exe"
    assert pe.venv_python(tmp_path, windows=False) == tmp_path / "bin" / "python"


# ── 커널 spec·settings.json ───────────────────────────────────────────────


def test_course_kernel_spec_content_path_and_mode(tmp_path):
    wd = workspace_for(seat("A"), tmp_path / "ws")
    py = tmp_path / "venv" / "bin" / "python"
    path = write_course_kernel(wd, py, {"OPENROUTER_API_KEY": "sk-or-v1-x", "K": "v"}, "과정 환경")
    assert path == wd / ".axlab" / "jupyter" / "kernels" / "axlab-course" / "kernel.json" == course_kernel_file(wd)
    spec = json.loads(path.read_text(encoding="utf-8"))
    assert spec == {
        "argv": [str(py), "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        "display_name": "과정 환경",
        "language": "python",
        "env": {"OPENROUTER_API_KEY": "sk-or-v1-x", "K": "v"},
        "metadata": {"debugger": True, "axlab": {"courseVenv": False}},
    }
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    write_course_kernel(wd, py, {}, "과정 환경")  # 다시 쓰면 통째로(지운 변수는 빠진다)
    assert json.loads(path.read_text(encoding="utf-8"))["env"] == {}
    assert [p.name for p in path.parent.iterdir()] == ["kernel.json"]  # 임시 파일이 남지 않음


def test_jupyter_default_kernel_only_when_course_kernel_exists(tmp_path):
    wd = workspace_for(seat("A"), tmp_path / "ws")

    def config() -> str:
        secret = tmp_path / ("s-" + uuid.uuid4().hex[:6])
        secret.mkdir()
        JupyterIde().prepare(wd, "/lab/x/", ORIGIN, secret)
        return (secret / "config" / "jupyter_server_config.py").read_text(encoding="utf-8")

    assert "default_kernel_name" not in config()
    write_course_kernel(wd, Path(sys.executable), {}, "과정 환경")
    assert f"c.MultiKernelManager.default_kernel_name = {COURSE_KERNEL!r}" in config()


def test_vscode_settings_merge_keeps_other_keys(tmp_path):
    wd = tmp_path / "w"
    (wd / ".vscode").mkdir(parents=True)
    f = wd / ".vscode" / "settings.json"
    f.write_text(json.dumps({"editor.fontSize": 15, INTERPRETER_KEY: "/old"}), encoding="utf-8")
    py = tmp_path / "venv" / "bin" / "python"
    assert set_interpreter(wd, py) is True
    assert json.loads(f.read_text(encoding="utf-8")) == {"editor.fontSize": 15, INTERPRETER_KEY: str(py)}
    assert set_interpreter(wd, py) is False  # 이미 같음 — 쓰지 않음


def test_vscode_settings_created_when_missing(tmp_path):
    wd = tmp_path / "w"
    wd.mkdir()
    py = tmp_path / "py"
    assert set_interpreter(wd, py) is True
    assert json.loads((wd / ".vscode" / "settings.json").read_text(encoding="utf-8")) == {INTERPRETER_KEY: str(py)}


@pytest.mark.parametrize("text", ['{\n  // 내 설정\n  "editor.fontSize": 15\n}', "{broken", "[1, 2]"])
def test_vscode_broken_settings_not_overwritten(tmp_path, caplog, text):
    wd = tmp_path / "w"
    (wd / ".vscode").mkdir(parents=True)
    f = wd / ".vscode" / "settings.json"
    f.write_text(text, encoding="utf-8")
    with caplog.at_level(logging.WARNING, logger="axlab.client"):
        assert set_interpreter(wd, tmp_path / "py") is None
    assert f.read_text(encoding="utf-8") == text
    assert any("settings.json" in r.getMessage() for r in caplog.records)


# ── 자리(SeatIde) — IDE 를 붙들지 않음·커널 다시 잇기·stats ─────────────


class NoSync:
    """.env·자료 적용은 이 시험의 관심 밖"""

    async def apply(self, s, workdir, f):
        return None


def frame(packages, env=None, preset="base"):
    practice = None if packages is None else {"preset": preset, "packages": packages}
    return {"t": "course", "env": env if env is not None else {}, "materials": None, "practice": practice}


def make_seat_ide(tmp_path, uv, ide_name="jupyter", course=None, course_retry=(0.05,)):
    return SeatIde(
        lambda: FakeIde(uuid.uuid4().hex), "lab1", root=tmp_path / "ws", course=course or NoSync(), course_wait=5, course_retry=course_retry,
        settle=0.01, check_interval=0.1, ide_name=ide_name, uv=uv,
    )


async def test_ide_starts_while_installing_then_kernel_relinked(tmp_path, fake_uv):
    gate = tmp_path / "gate"
    fake_uv.configure(gate=str(gate))
    sid = make_seat_ide(tmp_path, fake_uv.path)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE, env={"COURSE_KEY": "abc-123"}))
        await until(sid.target)  # 설치가 끝나지 않았는데도 IDE 가 뜬다
        assert sid.course_report() == {"practice": {"state": "installing"}}
        wd = workspace_for(seat("A"), tmp_path / "ws")
        spec = json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))
        assert spec["argv"][0] == sys.executable and spec["display_name"] == "과정 환경"  # 아직 venv 없음 — client Python
        assert spec["env"] == {"COURSE_KEY": "abc-123"}
        assert spec["metadata"]["axlab"] == {"courseVenv": True}  # 묶음이 있는 과정 — Jupyter 는 기본 python3 를 숨긴다

        gate.write_text("go", encoding="utf-8")
        cdir = wd.parent
        await until(lambda: sid.course_report().get("practice") == {"state": "ready"})
        venv_py = str(pe.venv_python(cdir / ".venv"))
        await until(lambda: json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))["argv"][0] == venv_py)
        spec = json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))
        assert spec["display_name"] == "과정 환경" and spec["env"] == {"COURSE_KEY": "abc-123"}

        # env 가 바뀐 프레임 — IDE 는 그대로, 커널 spec 의 env 만 새 값
        before = sid.running
        await sid.on_course(frame(BASE, env={"COURSE_KEY": "new-456"}))
        await until(lambda: json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))["env"] == {"COURSE_KEY": "new-456"})
        assert sid.running is before
        assert fake_uv.commands() == ["venv", "pip"]  # 같은 목록 — 다시 설치 안 함
    finally:
        await sid.close()


async def test_report_listener_called_on_install_start_and_end(tmp_path, fake_uv):
    # 설치 시작('설치 중')과 끝('준비됨')에 report_listener 를 불러 TunnelClient 가 stats 를 바로 보내게(QA 2026-11-02)
    gate = tmp_path / "gate"
    fake_uv.configure(gate=str(gate))
    sid = make_seat_ide(tmp_path, fake_uv.path)
    seen: list = []
    sid.report_listener = lambda: seen.append((sid.course_report().get("practice") or {}).get("state"))
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: "installing" in seen)
        gate.write_text("go", encoding="utf-8")
        await until(lambda: "ready" in seen)
    finally:
        await sid.close()


async def test_failed_install_still_opens_ide_and_reports(tmp_path, fake_uv):
    fake_uv.configure(fail=True, output=OFFLINE_OUTPUT)
    sid = make_seat_ide(tmp_path, fake_uv.path)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(sid.target)
        await until(lambda: sid.course_report().get("practice", {}).get("state") == "failed")
        assert sid.course_report()["practice"] == {"state": "failed", "error": pe.OFFLINE_ERROR}
        wd = workspace_for(seat("A"), tmp_path / "ws")
        spec = json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))
        assert spec["argv"][0] == sys.executable and spec["display_name"] == "과정 환경"
        assert sid.target() is not None
    finally:
        await sid.close()


async def test_none_preset_and_practice_off(tmp_path, fake_uv):
    sid = make_seat_ide(tmp_path, fake_uv.path)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame([], preset="none"))
        await until(sid.target)
        await until(lambda: sid.course_report() == {"practice": {"state": "none"}})
        wd = workspace_for(seat("A"), tmp_path / "ws")
        assert not (wd.parent / ".venv").exists()
        spec = json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))
        assert spec["argv"][0] == sys.executable
        assert spec["metadata"]["axlab"] == {"courseVenv": False}  # 묶음 없음 — 기본 python3 도 그대로 보인다
        await sid.on_course(frame(None))  # 실습 기능 꺼짐 — 상태를 보고하지 않는다
        await until(lambda: sid.course_report() == {})
        assert fake_uv.calls() == []
    finally:
        await sid.close()


async def test_vscode_interpreter_set_when_ready(tmp_path, fake_uv):
    sid = make_seat_ide(tmp_path, fake_uv.path, ide_name="vscode")
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(sid.target)
        wd = workspace_for(seat("A"), tmp_path / "ws")
        f = wd / ".vscode" / "settings.json"
        await until(f.exists)
        assert json.loads(f.read_text(encoding="utf-8")) == {INTERPRETER_KEY: str(pe.venv_python(wd.parent / ".venv"))}
        assert not course_kernel_file(wd).exists()  # Jupyter 가 아니면 커널 spec 은 쓰지 않는다
    finally:
        await sid.close()


async def test_seat_change_drops_previous_report(tmp_path, fake_uv):
    sid = make_seat_ide(tmp_path, fake_uv.path)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: sid.course_report().get("practice") == {"state": "ready"})
        await sid.on_seat(seat("B", course="course2"))
        assert sid.course_report() == {}
    finally:
        await sid.close()


async def test_close_stops_running_install(tmp_path, fake_uv):
    fake_uv.configure(gate=str(tmp_path / "never"))
    sid = make_seat_ide(tmp_path, fake_uv.path)
    await sid.on_config({"labOrigin": ORIGIN})
    await sid.on_seat(seat("A"))
    await sid.on_course(frame(BASE))
    await until(lambda: fake_uv.calls())
    await asyncio.wait_for(sid.close(), 15)
    cdir = workspace_for(seat("A"), tmp_path / "ws").parent
    st = pe.practice_state(cdir)
    assert st is not None and st.state == "failed"
    assert not (cdir / ".venv" / ".axlab-req").exists()


async def test_stats_frame_carries_practice_and_materials(server, tmp_path, fake_uv):
    """터널 끝까지: 앉으면 stats 프레임에 practice 상태가 실리고, 설치가 끝나면 ready 로 다시 보낸다(+ 자료 결과)."""
    from axlab.client.course_apply import MaterialsResult

    dev = register_device(server, paired=True)
    gate = tmp_path / "gate"
    fake_uv.configure(gate=str(gate))
    server.cfg = {"labOrigin": ORIGIN, "ide": None}
    server.seat = seat("A")
    server.course = {"env": {}, "materials": None, "practice": {"preset": "base", "packages": BASE}}

    class MatSync:
        async def apply(self, s, workdir, f):
            return MaterialsResult(version=4, extracted=3, skipped=2, failed=1)

    sid = make_seat_ide(tmp_path, fake_uv.path, course=MatSync())
    client = TunnelClient(make_cfg(server, dev), sid, backoff_min=0.01, backoff_max=0.05, jitter=0, sampler=no_stats, stats_interval=0.05, stats_min_interval=0)
    try:
        async with running(client):
            conn = await server.next_conn()
            first = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "stats" and "practice" in f and "materials" in f, timeout=10)
            assert first["practice"] == {"state": "installing"}
            assert first["materials"] == {"version": 4, "skipped": 2, "failed": 1}
            gate.write_text("go", encoding="utf-8")
            done = await conn.recv_until(lambda f: isinstance(f, dict) and f.get("t") == "stats" and f.get("practice", {}).get("state") == "ready", timeout=10)
            assert done["materials"] == {"version": 4, "skipped": 2, "failed": 1}
    finally:
        await sid.close()


# ── 실제 uv ────────────────────────────────────────────────────────────────


@pytest.mark.slow
async def test_real_uv_installs_base_preset(tmp_path):
    uv = pe.find_uv()
    if uv is None:
        pytest.skip("uv 가 없어요")
    cdir = course_dir(tmp_path)
    assert pe.ensure_course_venv(cdir, BASE, uv).state == "installing"
    st = await settled(cdir, timeout=600)
    assert st.state == "ready", st.error
    py = pe.venv_python(cdir / ".venv")
    assert st.python == py and py.exists()
    proc = await asyncio.create_subprocess_exec(
        str(py), "-c", "import sys, ipykernel; print('%d.%d' % sys.version_info[:2], ipykernel.__version__)", stdout=asyncio.subprocess.PIPE
    )
    out, _ = await proc.communicate()
    assert out.decode().split() == [f"{sys.version_info[0]}.{sys.version_info[1]}", "7.4.0"]
    assert pe.ensure_course_venv(cdir, BASE, uv).state == "ready"  # 해시가 같으면 건너뜀
    shutil.rmtree(cdir / ".venv", ignore_errors=True)


# ── 리뷰 1차 ───────────────────────────────────────────────────────────────


def spec_of(wd: Path) -> dict:
    return json.loads(course_kernel_file(wd).read_text(encoding="utf-8"))


async def test_reinstall_and_failed_reinstall_keep_usable_venv_kernel(tmp_path, fake_uv):
    gate = tmp_path / "gate"
    sid = make_seat_ide(tmp_path, fake_uv.path, course_retry=(60,))
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: sid.course_report().get("practice") == {"state": "ready"})
        wd = workspace_for(seat("A"), tmp_path / "ws")
        venv_py = str(pe.venv_python(wd.parent / ".venv"))
        await until(lambda: course_kernel_file(wd).is_file() and spec_of(wd)["argv"][0] == venv_py)  # 준비 보고가 spec 쓰기보다 먼저일 수 있다

        # 목록이 바뀌어 다시 설치(이번엔 인터넷 실패로 끝남) — 끝나기 전에도, 실패한 뒤에도 커널은 venv
        fake_uv.configure(fail=True, output=OFFLINE_OUTPUT, gate=str(gate))
        await sid.on_course(frame(DATA))
        await until(lambda: sid.course_report().get("practice") == {"state": "installing"})
        await asyncio.sleep(0.1)
        assert spec_of(wd)["argv"][0] == venv_py and spec_of(wd)["display_name"] == "과정 환경"
        gate.write_text("go", encoding="utf-8")
        await until(lambda: sid.course_report().get("practice", {}).get("state") == "failed")
        await asyncio.sleep(0.1)
        assert spec_of(wd)["argv"][0] == venv_py  # 실패해도 쓸 수 있는 venv 그대로
    finally:
        await sid.close()


def test_kernel_python_ignores_venv_without_ipykernel_or_other_version(tmp_path):
    cdir = course_dir(tmp_path)
    venv = cdir / ".venv"
    py = pe.venv_python(venv)
    py.parent.mkdir(parents=True)
    py.write_text("", encoding="utf-8")
    (venv / "pyvenv.cfg").write_text("version_info = %d.%d.0\n" % sys.version_info[:2], encoding="utf-8")
    installing = pe.PracticeState("installing")
    assert pe.kernel_python(installing, cdir) == Path(sys.executable)  # ipykernel 이 아직 없다
    site = venv / ("Lib" if os.name == "nt" else f"lib/python{sys.version_info[0]}.{sys.version_info[1]}") / "site-packages"
    (site / "ipykernel").mkdir(parents=True)
    assert pe.kernel_python(installing, cdir) == py
    (venv / "pyvenv.cfg").write_text("version_info = 3.9.0\n", encoding="utf-8")
    assert pe.kernel_python(installing, cdir) == Path(sys.executable)  # 다른 Python 판 — 곧 지우고 새로 만든다


def _uv_alive(fake_uv: FakeUv) -> bool:
    import psutil

    script = str(fake_uv.path)
    for p in psutil.process_iter(["cmdline"]):
        try:
            if any(script in a for a in (p.info["cmdline"] or [])):
                return True
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return False


async def test_seat_change_to_other_course_stops_install_same_course_keeps(tmp_path, fake_uv):
    gate = tmp_path / "gate"
    fake_uv.configure(gate=str(gate))
    sid = make_seat_ide(tmp_path, fake_uv.path)
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: fake_uv.calls())
        c1 = workspace_for(seat("A"), tmp_path / "ws").parent
        await sid.on_seat(seat("A2"))  # 같은 과정 — 설치 계속
        await asyncio.sleep(0.2)
        assert pe.practice_state(c1).state == "installing" and _uv_alive(fake_uv)
        await sid.on_seat(seat("B", course="course2"))  # 다른 과정 — 앞 과정 설치 멈춤
        await until(lambda: pe.practice_state(c1).state == "failed")
        assert pe.practice_state(c1).error == pe.STOPPED_ERROR
        await until(lambda: not _uv_alive(fake_uv))
        assert not (c1 / ".venv" / ".axlab-req").exists()
    finally:
        gate.write_text("go", encoding="utf-8")
        await sid.close()


async def test_transient_failure_retried_without_new_frame(tmp_path, fake_uv):
    fake_uv.configure(fail=True, output=OFFLINE_OUTPUT)
    sid = make_seat_ide(tmp_path, fake_uv.path, course_retry=(0.3,))
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: sid.course_report().get("practice", {}).get("state") == "failed")
        fake_uv.configure()  # 인터넷이 돌아왔다
        await until(lambda: sid.course_report().get("practice") == {"state": "ready"}, timeout=10)
        assert fake_uv.commands().count("pip") >= 2
    finally:
        await sid.close()


async def test_deterministic_failure_not_retried(tmp_path, fake_uv):
    fake_uv.configure(fail=True, output=RESOLVE_OUTPUT)
    sid = make_seat_ide(tmp_path, fake_uv.path, course_retry=(0.05,))
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(["nonexistpkg-zzzq==1.0"]))
        await until(lambda: sid.course_report().get("practice", {}).get("state") == "failed")
        await asyncio.sleep(0.5)
        assert fake_uv.commands().count("pip") == 1
    finally:
        await sid.close()


async def test_retry_cancelled_on_course_change(tmp_path, fake_uv):
    fake_uv.configure(fail=True, output=OFFLINE_OUTPUT)
    sid = make_seat_ide(tmp_path, fake_uv.path, course_retry=(0.3,))
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: sid.course_report().get("practice", {}).get("state") == "failed")
        n = len(fake_uv.calls())
        await sid.on_seat(seat("B", course="course2"))
        await asyncio.sleep(0.6)
        assert len(fake_uv.calls()) == n
    finally:
        await sid.close()


async def test_list_back_to_current_drops_queued_reinstall(tmp_path, fake_uv):
    cdir = course_dir(tmp_path)
    gate = tmp_path / "gate"
    fake_uv.configure(gate=str(gate))
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    pe.ensure_course_venv(cdir, DATA, fake_uv.path)  # 줄 세움
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)  # 지금 설치하는 목록으로 돌아옴 — 줄 세운 것을 버림
    gate.write_text("go", encoding="utf-8")
    assert (await settled(cdir)).state == "ready"
    assert fake_uv.commands() == ["venv", "pip"]
    assert (cdir / ".venv" / ".axlab-req").read_text(encoding="utf-8").strip() == pe.requirement_hash(BASE)


async def test_lock_file_waits_for_other_process_and_stale_lock_is_cleared(tmp_path, fake_uv, monkeypatch):
    monkeypatch.setattr(pe, "LOCK_POLL", 0.02)
    cdir = course_dir(tmp_path)
    lock = cdir / pe.LOCK_FILE
    lock.write_text("12345\n", encoding="utf-8")  # 다른 client 프로세스가 설치 중
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    await asyncio.sleep(0.3)
    assert pe.practice_state(cdir).state == "installing" and fake_uv.calls() == []
    lock.unlink()
    assert (await settled(cdir)).state == "ready"
    assert not lock.exists()  # 끝나면 놓는다

    cdir2 = tmp_path / "ws" / "c-0000000000000002"
    cdir2.mkdir()
    stale = cdir2 / pe.LOCK_FILE
    stale.write_text("1\n", encoding="utf-8")
    old = stale.stat().st_mtime - pe.LOCK_STALE - 60
    os.utime(stale, (old, old))
    pe.ensure_course_venv(cdir2, BASE, fake_uv.path)
    assert (await settled(cdir2)).state == "ready"


async def test_lock_wait_then_already_installed_skips(tmp_path, fake_uv, monkeypatch):
    monkeypatch.setattr(pe, "LOCK_POLL", 0.02)
    cdir = course_dir(tmp_path)
    lock = cdir / pe.LOCK_FILE
    lock.write_text("1\n", encoding="utf-8")
    pe.ensure_course_venv(cdir, BASE, fake_uv.path)
    await asyncio.sleep(0.1)
    # 그동안 다른 프로세스가 같은 목록을 설치해 두었다
    py = pe.venv_python(cdir / ".venv")
    py.parent.mkdir(parents=True)
    py.write_text("", encoding="utf-8")
    (cdir / ".venv" / ".axlab-req").write_text(pe.requirement_hash(BASE) + "\n", encoding="utf-8")
    lock.unlink()
    assert (await settled(cdir)).state == "ready"
    assert fake_uv.calls() == []


async def test_unreadable_vscode_settings_shows_warning(tmp_path, fake_uv):
    sid = make_seat_ide(tmp_path, fake_uv.path, ide_name="vscode")
    wd = workspace_for(seat("A"), tmp_path / "ws")
    (wd / ".vscode").mkdir()
    (wd / ".vscode" / "settings.json").write_text('{\n  // 내 설정\n}', encoding="utf-8")
    try:
        await sid.on_config({"labOrigin": ORIGIN})
        await sid.on_seat(seat("A"))
        await sid.on_course(frame(BASE))
        await until(lambda: sid.course_report().get("practice") == {"state": "ready", "warning": "VS Code 설정 파일을 읽지 못해 과정 환경을 연결하지 못했어요"})
    finally:
        await sid.close()


def test_stats_changed_detects_removed_keys():
    from axlab.client.stats import changed

    prev = {"cpu": 1, "practice": {"state": "installing"}, "materials": {"version": 1, "skipped": 0, "failed": 0}}
    assert changed(prev, {"cpu": 1})
    assert not changed(prev, dict(prev))
    assert not changed({"cpu": 1, "memUsedMb": 5}, {"cpu": 1, "memUsedMb": 6})


def test_find_uv_windows_exe_only_and_never_cwd(tmp_path, monkeypatch):
    def put(d: Path, name: str) -> Path:
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_text("", encoding="utf-8")
        return d / name

    shim = put(tmp_path / "shim", "uv.cmd")
    exe = put(tmp_path / "bin", "uv.exe")
    put(tmp_path / "shim", "uv.bat")
    cwd = tmp_path / "cwd"
    put(cwd, "uv.exe")
    monkeypatch.chdir(cwd)
    home = tmp_path / "home"
    assert pe.find_uv({"AXLAB_UV": str(shim)}, home=home, windows=True) is None  # .cmd 는 받지 않는다
    assert pe.find_uv({"AXLAB_UV": str(exe)}, home=home, windows=True) == exe
    path = ";".join(["", ".", str(cwd), str(tmp_path / "shim"), f'"{tmp_path / "bin"}"'])
    assert pe.find_uv({"PATH": path}, home=home, windows=True) == exe  # 지금 폴더·.cmd/.bat 은 건너뜀
    assert pe.find_uv({"PATH": ";".join(["", str(cwd)])}, home=home, windows=True) is None
    local = put(home / ".local" / "bin", "uv.exe")
    put(home / ".local" / "bin", "uv.cmd")
    assert pe.find_uv({"PATH": ""}, home=home, windows=True) == local


@posix_only
def test_find_uv_posix_skips_cwd_entries(tmp_path, monkeypatch):
    cwd = tmp_path / "cwd"
    cwd.mkdir()
    (cwd / "uv").write_text("", encoding="utf-8")
    (cwd / "uv").chmod(0o755)
    monkeypatch.chdir(cwd)
    assert pe.find_uv({"PATH": os.pathsep.join(["", ".", str(cwd)])}, home=tmp_path / "nobody", windows=False) is None


# ── 요구사항 문법: 서버(src/lib/course/practice.ts)와 같게 — 주소·경로·옵션을 끼운 프레임을 설치하지 않는다 ──
@pytest.mark.parametrize(
    "line",
    [
        "numpy",
        "pandas==3.0.6",
        "scikit-learn>=1.5,<2",
        "uvicorn[standard]==0.51.0",
        "torch==2.11.0+cpu",
        "ipykernel==7.4.0",  # 묶음의 커널 고정 버전(직접 추가로는 막혀도 최종 목록에는 있다)
        "requests == 2.34.2",
        "A.b_c-d~=1.0",
    ],
)
def test_requirement_grammar_accepts_normal_specs(line):
    assert pe._bad_requirement([line]) is None


@pytest.mark.parametrize(
    "line",
    [
        "pkg @ https://evil.example/x.whl",
        "https://evil.example/x.whl",
        "http://10.0.0.1/pkg",
        "git+https://evil.example/repo.git",
        "git+ssh://git@evil.example/r.git@main",
        "./local-pkg",
        "../up",
        "/abs/path/pkg",
        "~/home/pkg",
        "C:\\Users\\x\\pkg.whl",
        "foo-1.0-py3-none-any.whl",
        "foo.tar.gz",
        "x.ZIP",
        "pkg; python_version < '3.0'",
        "-e .",
        "--index-url=https://evil.example/simple",
        "--find-links https://evil.example",
        "pkg==1.0 --hash=sha256:abc",
        "pkg\nother",
        "pkg\x00",
        "",
        "   ",
        "x" * 201,
    ],
)
def test_requirement_grammar_rejects_urls_paths_options(line):
    assert pe._bad_requirement([line]) == line[:60]


def test_one_bad_line_fails_the_whole_install_and_names_it(tmp_path, fake_uv):
    st = pe.ensure_course_venv(tmp_path / "c", ["numpy==2.4.6", "pkg @ https://evil.example/x.whl"], fake_uv.path)
    assert st.state == "failed"
    assert "pkg @ https://evil.example/x.whl" in (st.error or "")
