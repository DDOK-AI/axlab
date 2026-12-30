"""화면 출력(stdout·stderr)이 한국어·상자 글자에서 죽지 않게 — client·server 진입점이 맨 먼저 부른다.

- 터미널이 아닌 곳(파이프·파일 — Windows 에서 기본 cp1252·cp949)으로 가고 utf-8 이 아니면 utf-8 로 바꾼다
  (errors='replace'). 파이프를 읽는 쪽(CI·설치 스크립트·다른 도구)은 거의 utf-8 을 기대하고, cp1252 로 두면 한국어가 모두 '?' 가 된다.
- 터미널이면 인코딩은 그대로 두고 errors='replace' 만(콘솔이 보여 줄 수 있는 대로). utf-8 이어도 errors 는 replace 로 —
  짝 없는 서로게이트(잘못 디코딩된 파일 이름 등)도 죽이지 않는다.
"""

from __future__ import annotations

import sys


def _is_tty(stream) -> bool:
    try:
        return bool(stream.isatty())
    except (AttributeError, ValueError, OSError):
        return False


def safe_console() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        enc = (getattr(stream, "encoding", None) or "").lower().replace("-", "").replace("_", "")
        try:
            if not _is_tty(stream) and enc not in ("utf8", "utf8sig"):
                stream.flush()
                reconfigure(encoding="utf-8", errors="replace")
            else:
                reconfigure(errors="replace")
        except (ValueError, OSError, AttributeError):
            pass
