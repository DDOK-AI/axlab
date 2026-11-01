"""라이선스: Apache-2.0 메타데이터·wheel 에 담을 고지 파일·서드파티 고지가 uv.lock 과 맞는지."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
FILES = ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]


@pytest.mark.parametrize("pkg", ["cli/python", "cli/python-server"])
def test_license_metadata_and_files(pkg):
    project = tomllib.loads((ROOT / pkg / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    assert project["license"] == "Apache-2.0"
    assert project["license-files"] == FILES
    for f in FILES:
        # wheel 에 담기는 사본은 루트 정본과 같아야 한다(node scripts/third-party-notices.mjs 가 맞춘다)
        assert (ROOT / pkg / f).read_bytes() == (ROOT / f).read_bytes(), f"{pkg}/{f} 가 루트와 달라요"


def _manifest() -> dict:
    text = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    m = re.search(r"<!-- axlab-third-party-manifest\n(.*?)\n-->", text, re.S)
    assert m, "THIRD_PARTY_NOTICES.md 에 목록이 없어요"
    return json.loads(m.group(1))


def test_third_party_notices_match_lock():
    # Python 쪽 목록 = uv.lock 의 client·server extra(우리 axlab-server 제외). 어긋나면 node scripts/third-party-notices.mjs
    uv = shutil.which("uv")
    if uv is None:
        pytest.skip("uv 없음")
    out = subprocess.run(
        [uv, "export", "--frozen", "--extra", "client", "--extra", "server", "--no-dev", "--no-emit-project",
         "--no-emit-package", "axlab-server", "--no-hashes", "--no-header", "--no-annotate"],
        cwd=ROOT / "cli" / "python",
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    ).stdout
    want = set()
    for line in out.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "-")):
            continue
        name, ver = line.split(";")[0].strip().split("==")
        want.add(f"{re.sub(r'[-_.]+', '-', name.lower())}=={ver}")
    assert set(_manifest()["python"]) == want


def test_installed_wheel_carries_license_files():
    # 편집 설치(uv run)에도 PEP 639 라이선스 파일이 dist-info 에 실린다
    from importlib.metadata import distribution

    dist = distribution("axlab")
    assert dist.metadata["License-Expression"] == "Apache-2.0"
    names = {Path(str(p)).name for p in (dist.files or []) if "licenses" in str(p)}
    assert set(FILES) <= names
