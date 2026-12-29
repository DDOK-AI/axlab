"""AXLAB 서버 번들 — `axlab server`(axlab[server])가 Node 로 bundle/server.mjs 를 실행한다."""

from __future__ import annotations

import json
from pathlib import Path

__version__ = "1.0.0"


def bundle_dir() -> Path:
    """번들 폴더(server.mjs·.next·node_modules·public·drizzle·platform.json)"""
    return Path(__file__).resolve().parent / "bundle"


def platform_info() -> dict:
    """번들을 만든 플랫폼(예 {"platform": "darwin-arm64", "node": "24.19.0", "version": "1.0.0"})"""
    return json.loads((bundle_dir() / "platform.json").read_text(encoding="utf-8"))
