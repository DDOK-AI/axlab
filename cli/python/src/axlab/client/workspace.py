"""사람별 작업 폴더 — `~/axlab/<courseSlug>/<userSlug>/`(AXLAB_WORKSPACE 로 바꿀 수 있다).

- 이름은 server 가 seat 프레임에 준 slug(id 의 해시, `c-…`·`u-…` 16자리 hex)만 쓴다 — 이름(한글)이나 id 를 경로로 쓰지
  않는다. 형식이 다르면 거부(경로 넘어가기 방지).
- 폴더는 0700. 과정·사람 폴더 단계가 심볼릭 링크면 거부 — 다음 사람 IDE 의 루트가 앞사람 폴더나
  바깥으로 이어지지 않게.
- 실습 자료("없는 파일만")·.env 는 course 프레임으로 이 폴더에 반영한다(course_apply.py — SeatIde 가 IDE 시작 전 한 번 + 이후 갱신).
"""

from __future__ import annotations

import os
import re
import stat
from collections.abc import Mapping
from pathlib import Path

SLUG_RE = re.compile(r"[cu]-[0-9a-f]{16}")


class WorkspaceError(Exception):
    pass


def workspace_root() -> Path:
    base = os.environ.get("AXLAB_WORKSPACE")
    return Path(base).expanduser() if base else Path.home() / "axlab"


def _check_slug(value: str, kind: str) -> str:
    if not isinstance(value, str) or not SLUG_RE.fullmatch(value) or not value.startswith(kind):
        raise WorkspaceError(f"작업 폴더 이름 형식이 아니에요: {value!r}")
    return value


def _mkdir_no_link(path: Path) -> None:
    try:
        st = path.lstat()
    except FileNotFoundError:
        path.mkdir(mode=0o700)
        st = path.lstat()
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise WorkspaceError(f"작업 폴더 자리에 폴더가 아닌 것(링크 등)이 있어요: {path}")


def workspace_path(seat: Mapping[str, str], root: Path | None = None) -> Path | None:
    """착석의 작업 폴더 경로 — 만들지 않는다(형식이 다르면 None). 착석이 끝난 사람 폴더 정리용."""
    try:
        course = _check_slug(seat.get("courseSlug", ""), "c-")
        user = _check_slug(seat.get("userSlug", ""), "u-")
    except WorkspaceError:
        return None
    root = root or workspace_root()
    try:
        root = root.resolve()
    except OSError:
        return None
    return root / course / user


def workspace_for(seat: Mapping[str, str], root: Path | None = None) -> Path:
    """착석(seat 프레임)의 작업 폴더를 만들고(없으면) 돌려준다."""
    course = _check_slug(seat.get("courseSlug", ""), "c-")
    user = _check_slug(seat.get("userSlug", ""), "u-")
    root = root or workspace_root()
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = root.resolve()  # 기준 폴더 자체는 PC 주인이 다른 디스크로 링크해 둘 수 있다 — 그 아래 단계만 링크를 막는다
    course_dir = root / course
    _mkdir_no_link(course_dir)
    user_dir = course_dir / user
    _mkdir_no_link(user_dir)
    try:
        os.chmod(user_dir, 0o700)
    except OSError:
        pass
    return user_dir
