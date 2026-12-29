"""한 줄 설치: 버전 일치·고정 목록·서버 실행기(Node 런타임 + 서버 번들)·버전 불일치 안내."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

import axlab
from axlab import cli as top
from axlab import server as srv
from axlab.client.register import IncompatibleServer, check_version

ROOT = Path(__file__).resolve().parents[3]
PYPROJECT = tomllib.loads((ROOT / "cli" / "python" / "pyproject.toml").read_text(encoding="utf-8"))
SERVER_PYPROJECT = tomllib.loads((ROOT / "cli" / "python-server" / "pyproject.toml").read_text(encoding="utf-8"))


# ── 한 레포 한 버전 ────────────────────────────────────────────────────────────


def test_all_packages_share_one_version():
    v = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    assert axlab.__version__ == v
    assert PYPROJECT["project"]["version"] == v
    assert SERVER_PYPROJECT["project"]["version"] == v
    assert json.loads((ROOT / "cli" / "npm" / "package.json").read_text(encoding="utf-8"))["version"] == v
    server_init = (ROOT / "cli" / "python-server" / "src" / "axlab_server" / "__init__.py").read_text(encoding="utf-8")
    assert f'__version__ = "{v}"' in server_init
    # 강사 한 줄(README·운영 문서)이 지금 버전을 가리킨다
    for doc in (ROOT / "README.md", ROOT / "docs" / "okf" / "operations.md"):
        text = doc.read_text(encoding="utf-8")
        assert f'"axlab[server]=={v}"' in text, doc
        assert not re.search(r'axlab\[server\]==(?!' + re.escape(v) + r'")', text), doc
    # CHANGELOG 에 이 버전 항목 — 아직 게시하지 않은 버전이면 [Unreleased] 에 모아 두고 릴리스 때 번호를 붙인다
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    assert f"## [{v}]" in changelog or "## [Unreleased]" in changelog
    assert changelog.count("## [Unreleased]") <= 1
    for block in re.split(r"\n## ", changelog):
        heads = re.findall(r"^### (\w+)", block, flags=re.M)
        assert len(heads) == len(set(heads)), f"CHANGELOG 의 한 버전 안에 같은 ### 제목이 두 번: {heads}"


def test_server_extra_pins_exact_versions():
    # uvx 는 uv.lock 을 읽지 않는다 — server extra 는 전이 의존성이 없는 두 패키지를 정확한 버전으로
    extra = PYPROJECT["project"]["optional-dependencies"]["server"]
    assert f"axlab-server=={axlab.__version__}" in extra
    node = [d for d in extra if d.startswith("nodejs-wheel-binaries")]
    assert len(node) == 1 and re.fullmatch(r"nodejs-wheel-binaries==\d+\.\d+\.\d+", node[0])
    assert SERVER_PYPROJECT["project"].get("dependencies", []) == []
    assert PYPROJECT["project"].get("dependencies", []) == []
    # 서버 package.json engines 와 같은 Node 주 버전
    engines = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["engines"]["node"]
    major = node[0].split("==")[1].split(".")[0]
    assert f"{major}.x" in engines


def test_client_constraints_match_lock():
    # 수강생 스크립트(/join)에 박는 고정 목록 = uv.lock 의 client extra(어긋나면 node scripts/gen-client-constraints.mjs)
    uv = shutil.which("uv")
    if uv is None:
        pytest.skip("uv 없음")
    out = subprocess.run(
        [uv, "export", "--frozen", "--extra", "client", "--no-dev", "--no-emit-project", "--no-hashes", "--no-header", "--no-annotate"],
        cwd=ROOT / "cli" / "python",
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    ).stdout
    want = [l.strip() for l in out.splitlines() if l.strip()]
    got = json.loads((ROOT / "src" / "server" / "client-constraints.json").read_text(encoding="utf-8"))["lines"]
    assert got == want
    assert any(l.startswith("jupyterlab==") for l in got)


def test_no_managed_platform_domain_in_oss_packages():
    # axlab.run 은 관리형 플랫폼 이름 — OSS 패키지 기본값·홈페이지에 넣지 않는다
    files = [
        ROOT / "cli" / "python" / "pyproject.toml",
        ROOT / "cli" / "python-server" / "pyproject.toml",
        ROOT / "cli" / "npm" / "package.json",
        ROOT / "cli" / "npm" / "bin" / "axlab.js",
        ROOT / "cli" / "npm" / "README.md",
        ROOT / "cli" / "python" / "README.md",
        *(ROOT / "cli" / "python" / "src").rglob("*.py"),
        *(ROOT / "cli" / "python-server" / "src").glob("*.py"),
    ]
    for f in files:
        assert "axlab.run" not in f.read_text(encoding="utf-8"), f


# ── 버전 불일치 안내: 강사 화면의 한 줄을 다시 ─────────────────────────────────


def test_server_wheel_platform_tags_match_build_script_and_node_runtime():
    # nodejs-wheel-binaries(서버 extra 의 Node 런타임)는 macOS 13 이상 wheel 만 낸다 — axlab-server 태그도 13 으로 맞춘다.
    hook = (ROOT / "cli" / "python-server" / "hatch_build.py").read_text(encoding="utf-8")
    allowed = set(re.findall(r'"((?:macosx|manylinux|win)_[a-z0-9_]+)"', hook))
    script = (ROOT / "scripts" / "build-server-bundle.mjs").read_text(encoding="utf-8")
    block = script.split("const PLATFORM_TAGS = {", 1)[1].split("};", 1)[0]
    tags = set(re.findall(r"'((?:macosx|manylinux|win)_[a-z0-9_]+)'", block))
    assert tags == allowed
    mac = {t for t in allowed if t.startswith("macosx_")}
    assert mac == {"macosx_13_0_arm64", "macosx_13_0_x86_64"}


def test_incompatible_server_tells_to_rerun_join_line():
    s = "http://192.168.0.10:3000"
    with pytest.raises(IncompatibleServer) as e:
        check_version({"version": "9.0.0", "protocol": 3, "minClient": "9.0.0"}, server=s)
    msg = str(e.value)
    assert f"curl -fsSL {s}/join | sh" in msg and f"irm {s}/join.ps1 | iex" in msg and "9.0.0" in msg
    with pytest.raises(IncompatibleServer) as e:
        check_version({"version": "9.0.0", "protocol": 99, "minClient": "0.1.0"}, server=s)
    assert f"curl -fsSL {s}/join | sh" in str(e.value)
    warn = check_version({"version": "9.9.9", "protocol": 3, "minClient": "0.1.0"}, server=s)
    assert "버전이 달라요" in warn and f"{s}/join" in warn


# ── 서버 실행기 ────────────────────────────────────────────────────────────────


def test_server_env_defaults_data_dir_under_home_and_binds_all(tmp_path, monkeypatch):
    monkeypatch.delenv("AXLAB_DATA_DIR", raising=False)
    monkeypatch.delenv("PORT", raising=False)
    monkeypatch.delenv("HOST", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    env = srv.server_env(dict(os.environ))
    assert env["AXLAB_DATA_DIR"] == str(tmp_path / "axlab-data")
    assert env["HOST"] == "0.0.0.0" and env["PORT"] == "3000"
    assert env["NODE_ENV"] == "production" and env["NEXT_TELEMETRY_DISABLED"] == "1"


def test_server_env_respects_env_then_flags(tmp_path):
    base = {"AXLAB_DATA_DIR": str(tmp_path / "e"), "PORT": "4000", "HOST": "127.0.0.1", "NODE_ENV": "development"}
    env = srv.server_env(base)
    assert (env["AXLAB_DATA_DIR"], env["PORT"], env["HOST"], env["NODE_ENV"]) == (str(tmp_path / "e"), "4000", "127.0.0.1", "production")
    env = srv.server_env(base, data_dir=tmp_path / "f", port=5000, host="0.0.0.0")
    assert (env["AXLAB_DATA_DIR"], env["PORT"], env["HOST"]) == (str((tmp_path / "f").resolve()), "5000", "0.0.0.0")


def test_prepare_data_dir_is_private(tmp_path):
    d = srv.prepare_data_dir(tmp_path / "axlab-data")
    assert d.is_dir()
    if os.name == "posix":
        assert d.stat().st_mode & 0o777 == 0o700


@pytest.mark.skipif(os.name != "posix", reason="POSIX 권한")
def test_prepare_data_dir_tightens_existing_loose_dir(tmp_path, capsys):
    d = tmp_path / "loose"
    d.mkdir()
    d.chmod(0o755)
    srv.prepare_data_dir(d)
    assert d.stat().st_mode & 0o777 == 0o700
    assert "0700" in capsys.readouterr().err


@pytest.mark.skipif(os.name != "posix", reason="POSIX 권한")
def test_prepare_data_dir_warns_when_not_owner(tmp_path, capsys, monkeypatch):
    d = tmp_path / "other"
    d.mkdir()
    d.chmod(0o750)
    monkeypatch.setattr(srv.os, "getuid", lambda: d.stat().st_uid + 1)
    srv.prepare_data_dir(d)
    assert d.stat().st_mode & 0o777 == 0o750
    err = capsys.readouterr().err
    assert "chmod 700" in err and str(d) in err


@pytest.mark.skipif(os.name != "posix", reason="POSIX 권한")
def test_prepare_data_dir_leaves_private_dir_quiet(tmp_path, capsys):
    d = tmp_path / "ok"
    d.mkdir()
    d.chmod(0o700)
    srv.prepare_data_dir(d)
    assert d.stat().st_mode & 0o777 == 0o700
    assert capsys.readouterr().err == ""


def test_node_runtime_is_pinned_major(tmp_path):
    node = srv.node_executable()
    assert node.is_file()
    v = subprocess.run([str(node), "-p", "process.versions.node"], capture_output=True, text=True, encoding="utf-8", check=True).stdout.strip()
    pinned = next(d for d in PYPROJECT["project"]["optional-dependencies"]["server"] if d.startswith("nodejs-wheel-binaries")).split("==")[1]
    assert v == pinned


def test_launcher_runs_bundle_entry_with_node_and_env(tmp_path, monkeypatch, capfd):
    # 가짜 번들(server.mjs 가 받은 환경을 출력) — 실제 Node 런타임으로 실행
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    (bundle / "server.mjs").write_text(
        "console.log(JSON.stringify({node: process.versions.node, env: process.env.NODE_ENV, data: process.env.AXLAB_DATA_DIR, port: process.env.PORT, argv: process.argv.slice(2)}))\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(srv, "bundle_dir", lambda: bundle)
    data = tmp_path / "data"
    base_env = {"PATH": os.environ.get("PATH", "")}
    if os.name == "nt":
        base_env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]  # Windows 의 Node 는 SystemRoot 없이 난수 초기화(CSPRNG)에서 멈춘다
    code = srv.run(port=3999, data_dir=data, exec_=False, base_env=base_env)
    assert code == 0
    out = json.loads(capfd.readouterr().out.strip().splitlines()[-1])
    assert out["env"] == "production" and out["data"] == str(data.resolve()) and out["port"] == "3999" and out["argv"] == []
    assert data.is_dir()


def test_launcher_without_server_extra_explains(monkeypatch, capsys):
    monkeypatch.setattr(srv, "available", lambda: False)
    assert top.main(["server"]) == 1
    assert f'"axlab[server]=={axlab.__version__}"' in capsys.readouterr().out


def test_bare_axlab_starts_server_when_extra_installed(monkeypatch):
    # 강사 한 줄 `uvx "axlab[server]==<버전>"` 은 명령 없이 axlab 을 부른다
    seen = {}
    monkeypatch.setattr(srv, "available", lambda: True)
    monkeypatch.setattr(srv, "run", lambda **kw: seen.setdefault("kw", kw) and 0)
    assert top.main([]) == 0
    assert seen["kw"] == {"port": None, "host": None, "data_dir": None}
    seen.clear()
    top.main(["server", "--port", "4100", "--data-dir", "/tmp/x"])
    assert seen["kw"] == {"port": 4100, "host": None, "data_dir": Path("/tmp/x")}


def test_bare_axlab_without_server_extra_prints_hints(monkeypatch, capsys):
    monkeypatch.setattr(srv, "available", lambda: False)
    assert top.main([]) == 0
    out = capsys.readouterr().out
    assert axlab.__version__ in out and "/join" in out and "axlab[server]" in out


def test_open_command_removed():
    with pytest.raises(SystemExit):
        top.main(["open"])


def _client_python() -> str:
    m = re.search(r"export const CLIENT_PYTHON = '([^']+)'", (ROOT / "src" / "server" / "join-script.ts").read_text(encoding="utf-8"))
    assert m
    return m[1]


def test_python_range_is_bounded_and_same_everywhere():
    # 강사·수강생 한 줄의 --python 범위는 고정 목록이 덮는 버전까지(위 한계) — 문서·안내·스크립트가 같은 값
    rng = _client_python()
    assert re.fullmatch(r">=3\.11,<3\.\d+", rng)
    want = f'--python "{rng}"'
    for f in (ROOT / "README.md", ROOT / "docs" / "okf" / "operations.md", ROOT / "cli" / "npm" / "bin" / "axlab.js", ROOT / "cli" / "python-server" / "README.md"):
        text = f.read_text(encoding="utf-8")
        assert want in text, f
        assert not re.search(r'--python "(?!' + re.escape(rng) + r'")', text), f
    hints = top._HINTS + top._NEED_SERVER
    assert hints.count(want) == 2 and '">=3.11"' not in hints


def test_launcher_without_node_runtime_explains(tmp_path, monkeypatch, capsys):
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    (bundle / "server.mjs").write_text("", encoding="utf-8")
    monkeypatch.setattr(srv, "bundle_dir", lambda: bundle)
    monkeypatch.setattr(srv, "node_executable", lambda: tmp_path / "missing" / "node")
    assert srv.run(data_dir=tmp_path / "d", exec_=False, base_env={}) == 1
    err = capsys.readouterr().err
    assert "Node 런타임" in err and "nodejs-wheel-binaries" in err
