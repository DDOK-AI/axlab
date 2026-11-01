"""client 로그 — 화면(stderr)과 회전 파일 `~/axlab/.logs/client.log`(AXLAB_WORKSPACE 를 따름), 비밀값 가림.

- 가림은 출력 직전 한 곳(RedactingFormatter): 값 모양(`sk-…`·`sk-or-…`·`glpat-…`·`Bearer …`·`token=…`·64자 hex)과
  알려 둔 비밀값(register_secret — device 토큰, course 프레임의 env 값: 학습자 키·AXLAB_EVAL_TOKEN·.env 값)을 `[가림]` 으로.
  메시지·인자·예외 추적까지 합친 최종 문자열을 가린다(로그를 부르는 쪽이 실수로 값을 넣어도 남지 않게).
- 알려 둔 값이 너무 짧으면(SECRET_MIN_LEN=4 미만 — 예: "1"·"on") 가리지 않는다: 로그의 아무 글자나 지우게 되고, 그런 값은
  비밀일 수 없다. 개수는 MAX_SECRETS 까지(오래된 것부터 잊는다 — 앉는 사람이 바뀌어도 늘기만 하지 않게).
- 파일: 폴더 0700·파일 0600(POSIX), 2MB × 3개 회전. 만들 수 없으면(권한·디스크) 화면 로그만 쓰고 계속한다.
"""

from __future__ import annotations

import logging
import logging.handlers
import os
import re
import threading
from pathlib import Path
from typing import Optional

from .workspace import workspace_root

MASK = "[가림]"
SECRET_MIN_LEN = 4
MAX_SECRETS = 1024
LOG_MAX_BYTES = 2 * 1024 * 1024
LOG_BACKUPS = 3

# 값 모양 — server 의 src/server/log.ts 와 같은 갈래
_SHAPES = [
    re.compile(r"sk-or-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"sk-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"glpat-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=\-]+"),
    re.compile(r"(?i)((?:token|tkn|key|secret|password)=)[^&\s\"']+"),
    re.compile(r"\b[0-9a-fA-F]{64}\b"),
]

_lock = threading.Lock()
_secrets: dict[str, None] = {}  # 넣은 순서 = 잊는 순서


def register_secret(value: Optional[str]) -> None:
    """이 값을 앞으로 모든 로그 줄에서 가린다"""
    if not isinstance(value, str) or len(value) < SECRET_MIN_LEN:
        return
    with _lock:
        _secrets.pop(value, None)
        _secrets[value] = None
        while len(_secrets) > MAX_SECRETS:
            _secrets.pop(next(iter(_secrets)))


def redact(text: str) -> str:
    with _lock:
        known = sorted(_secrets, key=len, reverse=True)  # 긴 것부터(한 값이 다른 값을 품을 때)
    for s in known:
        if s in text:
            text = text.replace(s, MASK)
    for rx in _SHAPES:
        if rx.groups:
            text = rx.sub(lambda m: m.group(1) + MASK, text)
        else:
            text = rx.sub(MASK, text)
    return text


class RedactingFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return redact(super().format(record))


class _PrivateRotatingFileHandler(logging.handlers.RotatingFileHandler):
    """새로 여는 파일(처음·회전 뒤)을 0600 으로"""

    def _open(self):  # type: ignore[override]
        if os.name == "posix":
            fd = os.open(self.baseFilename, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            os.close(fd)
            try:
                os.chmod(self.baseFilename, 0o600)
            except OSError:
                pass
        return super()._open()


def log_path(root: Optional[Path] = None) -> Path:
    return (root or workspace_root()) / ".logs" / "client.log"


def add_file_log(root: Optional[Path] = None, level: int = logging.INFO, logger: Optional[logging.Logger] = None) -> Optional[Path]:
    """회전 파일 로그를 logger(기본 root)에 붙인다. 만들지 못하면 None(화면 로그만)."""
    path = log_path(root)
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if os.name == "posix":
            os.chmod(path.parent, 0o700)
        h = _PrivateRotatingFileHandler(path, maxBytes=LOG_MAX_BYTES, backupCount=LOG_BACKUPS, encoding="utf-8")
    except OSError as e:
        logging.getLogger("axlab.client").warning("로그 파일을 만들지 못했어요(%s) — 화면에만 남겨요", type(e).__name__)
        return None
    h.setLevel(level)
    h.setFormatter(RedactingFormatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    (logger or logging.getLogger()).addHandler(h)
    return path


def redact_handlers(logger: Optional[logging.Logger] = None) -> None:
    """이미 붙은 처리기(basicConfig 의 stderr)도 가림 포매터로"""
    for h in (logger or logging.getLogger()).handlers:
        if not isinstance(h.formatter, RedactingFormatter):
            fmt = h.formatter._fmt if h.formatter is not None else "%(message)s"  # noqa: SLF001
            h.setFormatter(RedactingFormatter(fmt))
