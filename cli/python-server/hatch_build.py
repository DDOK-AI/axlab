"""axlab-server wheel: 번들이 OS·아키텍처별(better-sqlite3 네이티브 모듈)이므로 py3-none-<플랫폼> 태그로.

scripts/build-server-bundle.mjs 가 AXLAB_SERVER_PLATFORM_TAG(예 macosx_13_0_arm64)를 넘긴다. 번들이나 태그가 없으면 빌드를 멈춘다
(번들 없는 wheel·잘못된 태그의 wheel 이 나가지 않게).
"""

from __future__ import annotations

import os
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface

ALLOWED = {
    "macosx_13_0_arm64",
    "macosx_13_0_x86_64",
    "manylinux_2_28_x86_64",
    "manylinux_2_28_aarch64",
    "win_amd64",
}


class CustomBuildHook(BuildHookInterface):
    def initialize(self, version, build_data):
        if self.target_name != "wheel":
            return
        bundle = Path(self.root) / "src" / "axlab_server" / "bundle"
        if not (bundle / "server.mjs").is_file() or not (bundle / "platform.json").is_file():
            raise RuntimeError("서버 번들이 없어요 — 레포 루트에서 node scripts/build-server-bundle.mjs 로 만드세요")
        tag = os.environ.get("AXLAB_SERVER_PLATFORM_TAG", "")
        if tag not in ALLOWED:
            raise RuntimeError(f"AXLAB_SERVER_PLATFORM_TAG 가 필요해요({sorted(ALLOWED)}) — scripts/build-server-bundle.mjs 가 넘깁니다")
        build_data["pure_python"] = False
        build_data["tag"] = f"py3-none-{tag}"
