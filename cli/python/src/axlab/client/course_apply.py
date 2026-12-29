"""course 프레임 적용 — 사람 폴더의 `.env` 쓰기와 실습 자료 받기·풀기(spec F3·F4).

.env
- 교육생이 만든 `.env`(첫 줄이 관리 안내가 아님 — 링크 포함)가 있으면 건드리지 않고 같은 꼴로 `.env.axlab` 에 쓴다(managed_env_path).
  그 사람 대시보드 자리 카드에 한 줄로 알린다(SeatIde.course_report → stats env.file). IDE·커널 환경은 늘 프레임 값.
  관리 `.env` 를 다시 쓸 수 있게 되면(교육생 .env 가 없어짐) 남은 `.env.axlab` 은 지운다(비밀값이 두 곳에 남지 않게).
- 착석이 끝나면(사람 바뀜·아무도 없음·client 종료) 그 사람의 관리 `.env`·`.env.axlab` 을 지우고 과정 커널 spec 의 env 를 뺀다
  (scrub_person — SeatIde). 한 OS 계정을 여러 교육생이 차례로 쓰는 자리에서 다음 사람이 앞사람 키를 읽지 못하게.
  WriteGate: 끝난 사람 폴더에는 늦게 끝난 쓰기(스레드)도 더 쓰지 않는다 — 쓰기·지우기를 한 잠금 아래에서.
- 첫 줄 ENV_HEADER(관리 안내). 값에 `'`·`\\`·CR·LF 가 없으면 `NAME='값'`(작은따옴표 — python-dotenv 는 그대로 읽고 `${…}` 도
  바꾸지 않는다), 있으면 `NAME="값"`(큰따옴표 안에서 `\\`·`"`·`\\n`·`\\r` 이스케이프 — python-dotenv 가 같은 값으로 읽는다.
  단 큰따옴표 값 안의 `${…}` 는 python-dotenv 가 다른 변수로 바꿀 수 있다 — 막을 이스케이프가 없다).
- 원자적 쓰기(같은 폴더 임시 파일 → fsync → os.replace — `.env` 가 링크여도 링크 자리만 바뀐다), POSIX 0600. Windows 는 사용자 프로필 기본 ACL.
- env 가 None(server 가 지금 줄 수 없음)이면 부르는 쪽이 쓰지 않는다 — 있는 .env 를 그대로 둔다. {} 는 헤더만 있는 빈 관리 .env.
- 이름이 환경 변수 이름이 아니거나 IDE·인터프리터를 바꾸는 이름(PATH·PYTHON*·LD_* …, usable_env)은 .env·IDE 환경 둘 다에서 뺀다
  (server 가 이미 거부한다 — client 도 한 번 더).

실습 자료
- `GET /api/seat/materials?course=<과정 id>`(device 토큰 Bearer — 터널과 같은 토큰, 리다이렉트·프록시 안 씀) → 사람 폴더 `.axlab/` 안
  임시 파일로 받으며 크기(프레임의 size 를 넘으면 끊음)·sha256 확인.
- 풀기 전에 모든 항목을 먼저 검사하고 하나라도 걸리면 아무것도 쓰지 않는다: 자체 검사(check_member_name: `..`·절대 경로·드라이브·
  `\\`·제어 문자·Windows 금지 이름, 링크·장치·FIFO 항목 거부, UTF-8 아닌 이름 거부, 파일 5,000개·풀린 합계 1GB — server 와 같은 상한)
  + tarfile `data_filter`(표준 'data' 필터 — Python 3.11.4 미만엔 없다: 그때는 자체 검사만. 권한은 어차피 우리가 정한다 — 0644, 실행 비트가
  있던 파일만 0755).
- **없는 파일만** 만든다(O_CREAT|O_EXCL — 이미 있으면 건너뛰고 센다. 교육생이 고친 파일을 덮지 않는다). 가는 길에 파일·링크가
  있거나, client 가 쓰는 자리(`.axlab/…`·`.env`)면 그 파일도 건너뛴다. 한 파일을 못 만들면(경로가 너무 김 등) 그 파일만 실패로 세고 계속.
- 받은 버전·sha256·실패 목록을 `.axlab/materials.json` 에 적어 같은 버전은 다시 받지 않는다(실패가 있었어도 — 끝없이 다시 받지 않게).
- 멈춤(stop): 착석이 바뀌거나 client 가 끝나면 받기·풀기를 멈춘다(풀기 스레드는 항목·조각마다 확인, 반쯤 쓴 파일과 받은 임시 파일은 지움).
  지난번에 남은 임시 파일(`materials-*.tar.gz.part` — 강제 종료)은 다음 적용 때 치운다.
"""

from __future__ import annotations

import asyncio
import dataclasses
import gzip
import hashlib
import json
import logging
import os
import re
import secrets
import stat
import tarfile
import tempfile
import threading
import zlib
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path, PurePath, PurePosixPath, PureWindowsPath
from typing import Any, Optional
from urllib.parse import quote

import aiohttp

from .ide_base import ENV_NAME, _ENV_ALLOW, _ENV_ALLOW_NT
from .log import register_secret

log = logging.getLogger("axlab.client")

ENV_FILE = ".env"
ENV_FALLBACK = ".env.axlab"  # 교육생 .env 가 있을 때 관리 값을 쓰는 곳
ENV_HEADER = "# AXLAB 이 관리하는 파일이에요 — 직접 고친 내용은 다음에 덮어써져요"
STATE_FILE = "materials.json"
MATERIALS_PATH = "/api/seat/materials"
MAX_FILES = 5000
MAX_UNPACKED = 1024 * 1024 * 1024
MAX_ARCHIVE = MAX_UNPACKED + 64 * 1024 * 1024
CHUNK = 64 * 1024
TIMEOUT = aiohttp.ClientTimeout(total=None, connect=15, sock_connect=15, sock_read=60)

# IDE·인터프리터·설치기 동작을 바꾸는 이름 — server RESERVED_ENV(src/lib/course/env.ts)에서 server 가 직접 넣는
# OPENROUTER_API_KEY·AXLAB_* 만 뺀 것(자식 환경 허용 목록(ide_base) + 사람별 상태(IPYTHONDIR·HISTFILE) 포함).
# 두 목록은 tests/fixtures/reserved-env.json 과 같아야 한다(TS·Python 시험) — server 가 저장 단계에서 거부하므로 여기서 조용히 빠지는 이름이 없다.
# RunPod 실습 이미지 예약 이름(PASSWORD·HASHED_PASSWORD·CS_TRUSTED_ORIGINS, WS_·LMS_·RUNPOD_)도 server 가 저장을 거부하므로 같은 목록에 둔다.
_BLOCKED = (
    frozenset({"PWD", "VIRTUAL_ENV", "NODE_OPTIONS", "IPYTHONDIR", "HISTFILE", "PASSWORD", "HASHED_PASSWORD", "CS_TRUSTED_ORIGINS"})
    | _ENV_ALLOW
    | _ENV_ALLOW_NT
)
_BLOCKED_PREFIXES = ("UV_", "PIP_", "PYTHON", "LD_", "DYLD_", "JUPYTER_", "CONDA_", "LC_", "WS_", "LMS_", "RUNPOD_")


MAX_FAILED_LISTED = 50


class MaterialsError(Exception):
    """자료를 받지 못했다·검사에 걸렸다(메시지에 비밀값 없음). transient = 잠시 뒤 같은 프레임으로 다시 해 볼 만하다(네트워크·5xx)."""

    def __init__(self, msg: str, *, transient: bool = False):
        super().__init__(msg)
        self.transient = transient


class UnsafeArchive(MaterialsError):
    pass


class Stopped(MaterialsError):
    """멈춤 요청(착석 바뀜·종료)으로 그만뒀다"""


@dataclasses.dataclass(frozen=True)
class MaterialsResult:
    version: int
    extracted: int
    skipped: int
    already: bool = False  # 같은 버전을 이미 풀었다(extracted·skipped·failed 는 그때 값)
    failed: int = 0  # 만들지 못한 파일 수(경로가 너무 김 등)


# ── .env ──────────────────────────────────────────────────────────────────


def usable_env(env: Mapping[str, str]) -> dict[str, str]:
    """.env·IDE 환경에 넣을 것만: 이름 형식이 맞고, 막는 이름이 아니고, 값에 NUL 이 없는 것"""
    out = {}
    for k, v in env.items():
        up = k.upper()
        if not ENV_NAME.fullmatch(k) or up in _BLOCKED or up.startswith(_BLOCKED_PREFIXES) or not isinstance(v, str) or "\0" in v:
            log.warning("환경 변수 %s 는 넣지 않았어요(쓸 수 없는 이름·값)", k[:64])
            continue
        out[k] = v
    return out


_ESCAPES = {"\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r"}
_ESCAPE_RE = re.compile(r'[\\"\n\r]')
_NEEDS_DOUBLE = re.compile(r"['\\\r\n]")


def dotenv_quote(value: str) -> str:
    """python-dotenv 가 같은 값으로 읽는 꼴. 작은따옴표 안은 이스케이프가 없다(python-dotenv 는 그 안의 `\\`·`\\'` 만 푼다 — 그래서 둘이 없을 때만)."""
    if not _NEEDS_DOUBLE.search(value):
        return "'" + value + "'"
    return '"' + _ESCAPE_RE.sub(lambda m: _ESCAPES[m.group(0)], value) + '"'


_UNESCAPES = {v[1]: k for k, v in _ESCAPES.items()}
_LINE_DOUBLE = re.compile(r'([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"')
_LINE_SINGLE = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)='([^'\\\r\n]*)'")


def _unquote(body: str) -> str:
    return re.sub(r"\\(.)", lambda m: _UNESCAPES.get(m.group(1), "\\" + m.group(1)), body)


def _atomic_write(path: Path, text: str, *, private: bool) -> None:
    """같은 폴더 임시 파일 → fsync → os.replace(정전 뒤 빈 파일이 남지 않게)"""
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}-", suffix=".tmp", dir=path.parent)
    try:
        if private and os.name == "posix":
            os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _is_managed(path: Path) -> bool:
    """AXLAB 이 쓴 파일인가 — 링크가 아니고 첫 줄이 관리 안내"""
    try:
        if path.is_symlink():
            return False
        with open(path, encoding="utf-8", newline="") as f:
            first = f.readline()
    except (OSError, UnicodeDecodeError):
        return False
    return first.rstrip("\n") == ENV_HEADER


def learner_env(workdir: Path) -> bool:
    """교육생이 만든 .env 가 있다(있는데 관리 파일이 아님 — 링크 포함). 그때 관리 값은 .env.axlab 으로."""
    path = workdir / ENV_FILE
    return os.path.lexists(path) and not _is_managed(path)


def managed_env_path(workdir: Path) -> Path:
    """관리 값을 쓰고 읽을 파일: .env(없거나 관리 파일) · .env.axlab(교육생 .env 가 있음)"""
    return workdir / (ENV_FALLBACK if learner_env(workdir) else ENV_FILE)


def _unlink_managed(path: Path) -> bool:
    if not _is_managed(path):
        return False
    try:
        path.unlink()
        return True
    except FileNotFoundError:
        return False


def write_env(workdir: Path, env: Mapping[str, str]) -> Path:
    """사람 폴더에 관리 .env 를 쓴다(통째로 바꿈). POSIX 0600. 교육생 .env 가 있으면 그 파일은 그대로 두고 .env.axlab 에."""
    lines = [ENV_HEADER] + [f"{k}={dotenv_quote(v)}" for k, v in usable_env(env).items()]
    path = managed_env_path(workdir)
    _atomic_write(path, "\n".join(lines) + "\n", private=True)
    if path.name == ENV_FILE:
        _unlink_managed(workdir / ENV_FALLBACK)  # 예전에 비켜 쓴 값 — 이제 .env 에 있다
    return path


def read_env(workdir: Path) -> Optional[dict[str, str]]:
    """AXLAB 이 쓴 .env(교육생 .env 가 있으면 .env.axlab)를 다시 읽는다 — 첫 줄이 관리 안내일 때만, 아니면 None"""
    path = managed_env_path(workdir)
    try:
        if path.is_symlink():
            return None
        with open(path, encoding="utf-8", newline="") as f:  # CR 을 줄바꿈으로 바꾸지 않는다
            text = f.read()
    except (OSError, UnicodeDecodeError):
        return None
    lines = text.split("\n")
    if not lines or lines[0] != ENV_HEADER:
        return None
    out = {}
    for line in lines[1:]:
        m = _LINE_SINGLE.fullmatch(line)
        if m:
            out[m.group(1)] = m.group(2)
            continue
        m = _LINE_DOUBLE.fullmatch(line)
        if m:
            out[m.group(1)] = _unquote(m.group(2))
    return out


def scrub_env_files(workdir: Path) -> int:
    """착석이 끝난 사람 폴더: 관리 .env·.env.axlab 을 지운다(교육생 .env 는 그대로). 지운 파일 수."""
    return sum(_unlink_managed(workdir / name) for name in (ENV_FILE, ENV_FALLBACK))


class WriteGate:
    """사람 폴더 비밀 파일(.env·.env.axlab·과정 커널) 쓰기·지우기 문. 열린 폴더(지금 앉은 사람)에만 쓴다 — 착석이 끝난 뒤
    늦게 끝난 쓰기 스레드가 지운 파일을 되살리지 못하게. 쓰기·지우기는 한 잠금 아래에서(작은 파일이라 짧다)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._open: Optional[Path] = None

    def open_for(self, workdir: Optional[Path]) -> None:
        with self._lock:
            self._open = workdir

    @contextmanager
    def writing(self, workdir: Path) -> Iterator[bool]:
        """잠금을 쥔 채 이 폴더에 써도 되는지(True) — False 면 쓰지 않는다"""
        with self._lock:
            yield self._open == workdir

    @contextmanager
    def scrubbing(self, workdir: Path) -> Iterator[bool]:
        """잠금을 쥔 채 이 폴더를 정리해도 되는지(True) — 그새 같은 사람이 다시 앉아 문이 열렸으면 False"""
        with self._lock:
            yield self._open != workdir


# ── 묶음 이름 검사 ────────────────────────────────────────────────────────

_WIN_BAD_CHAR = re.compile(r'[<>:"\\|?*\x00-\x1f]')
_WIN_RESERVED = re.compile(r"(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?", re.IGNORECASE)
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def windows_bad_segment(seg: str) -> bool:
    """경로 조각이 Windows 에서 쓸 수 없는 이름(금지 글자·예약 장치 이름·끝의 점/공백) — server safe-zip.ts windowsBadSegment 와 같다"""
    return bool(_WIN_BAD_CHAR.search(seg)) or bool(_WIN_RESERVED.fullmatch(seg)) or seg.endswith((".", " "))


def check_member_name(name: str, flavor: type[PurePath] = PurePosixPath) -> tuple[str, ...]:
    """묶음 안 이름 → 안전한 상대 경로 조각들. 걸리면 UnsafeArchive.
    flavor = 이 PC 의 경로 규칙(시험은 PureWindowsPath 로 Windows 해석도 본다) — 어느 OS 든 Windows 규칙까지 함께 본다."""
    if not name or name.startswith(("/", "\\")) or "\\" in name or _CONTROL.search(name) or re.match(r"[A-Za-z]:", name):
        raise UnsafeArchive("unsafe path in archive")
    parts = tuple(p for p in name.split("/") if p not in ("", "."))
    if not parts or any(p == ".." or windows_bad_segment(p) for p in parts):
        raise UnsafeArchive("unsafe path in archive")
    pure = flavor(*parts)
    if pure.is_absolute() or pure.anchor or pure.parts != parts:
        raise UnsafeArchive("unsafe path in archive")
    return parts


def _scan(tf: tarfile.TarFile, dest: str) -> list[tuple[tarfile.TarInfo, tuple[str, ...]]]:
    """모든 항목 검사(쓰기 전) — 하나라도 걸리면 UnsafeArchive"""
    out = []
    total = 0
    flavor = PureWindowsPath if os.name == "nt" else PurePosixPath
    # 표준 'data' 필터 — 3.11.4 미만엔 없다(그때는 아래 자체 검사만: 링크·장치·절대·..·금지 이름 거부, 권한은 _file_mode 가 정함)
    data_filter = getattr(tarfile, "data_filter", None)
    filter_error = getattr(tarfile, "FilterError", tarfile.TarError)
    for m in tf:
        if not (m.isfile() or m.isdir()):  # 링크·하드 링크·장치·FIFO
            raise UnsafeArchive("link or special file in archive")
        parts = check_member_name(m.name, flavor)
        if data_filter is not None:
            try:
                data_filter(m, dest)
            except filter_error as e:
                raise UnsafeArchive("unsafe member in archive") from e
        if m.isfile():
            total += m.size
            if total > MAX_UNPACKED:
                raise UnsafeArchive("archive too large")
        out.append((m, parts))
        if len(out) > MAX_FILES * 2:  # 폴더 항목 몫까지 넉넉히
            raise UnsafeArchive("too many entries")
    if sum(1 for m, _ in out if m.isfile()) > MAX_FILES:
        raise UnsafeArchive("too many files")
    return out


# ── 풀기 ──────────────────────────────────────────────────────────────────

_REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


def _is_link(st: os.stat_result) -> bool:
    # Windows 정션(디렉터리 재분석 지점)은 S_ISLNK 로 보이지 않는다 — 속성으로 본다
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & _REPARSE)


def _ensure_dirs(root: Path, parts: tuple[str, ...]) -> Optional[Path]:
    """root 아래 parts 폴더들을 (없으면) 만든다. 가는 길에 파일·링크가 있으면 None(그 자리는 교육생 것)."""
    cur = root
    for p in parts:
        cur = cur / p
        try:
            st = cur.lstat()
        except FileNotFoundError:
            try:
                cur.mkdir()
            except FileExistsError:
                pass
            st = cur.lstat()
        if _is_link(st) or not stat.S_ISDIR(st.st_mode):
            return None
    return cur


_O_NEW = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)


def _file_mode(m: tarfile.TarInfo) -> int:
    """실행 비트가 하나라도 있던 파일만 0755, 나머지 0644(setuid·쓰기 권한 등은 묶음 값을 쓰지 않는다)"""
    return 0o755 if m.mode & 0o111 else 0o644


def client_owned(parts: tuple[str, ...]) -> bool:
    """client 가 쓰는 자리 — 묶음이 심지 못한다(`.axlab/…`: IPython 시작 파일·materials.json, `.env`·`.env.axlab`). 대소문자 무시(macOS·Windows)."""
    first = parts[0].lower()
    return first == ".axlab" or (len(parts) == 1 and first in (ENV_FILE, ENV_FALLBACK))


@dataclasses.dataclass
class ExtractResult:
    extracted: int = 0
    skipped: int = 0
    failed: list[str] = dataclasses.field(default_factory=list)


def _check_stop(stop: Optional[threading.Event]) -> None:
    if stop is not None and stop.is_set():
        raise Stopped("stopped")


def extract_new_files(archive: Path, workdir: Path, stop: Optional[threading.Event] = None) -> ExtractResult:
    """tar.gz 를 workdir 에 푼다 — 없는 파일만. stop 이 켜지면 다음 항목·조각에서 Stopped(반쯤 쓴 파일은 지움)."""
    root = workdir.resolve()
    res = ExtractResult()
    reserved = 0
    try:
        with tarfile.open(archive, "r:gz", encoding="utf-8", errors="strict") as tf:
            # data_filter 는 realpath 로 본다 — 사람 폴더 안 교육생 링크를 따라가 묶음 전체를 거부하지 않게, 아무것도 없는(만들지 않는)
            # 자리를 기준으로 이름만 검사한다. 교육생 링크·파일이 가는 길에 있으면 아래에서 그 파일만 건너뛴다.
            members = _scan(tf, str(root / ".axlab" / f"check-{secrets.token_hex(8)}"))
            for m, parts in members:
                _check_stop(stop)
                rel = "/".join(parts)
                if client_owned(parts):
                    if m.isfile():
                        res.skipped += 1
                        reserved += 1
                    continue
                try:
                    if m.isdir():
                        _ensure_dirs(root, parts)
                        continue
                    parent = _ensure_dirs(root, parts[:-1])
                except OSError:
                    if m.isfile():
                        res.failed.append(rel)
                    continue
                if parent is None:
                    res.skipped += 1
                    continue
                target = parent / parts[-1]
                try:
                    fd = os.open(target, _O_NEW, _file_mode(m))
                except FileExistsError:
                    res.skipped += 1
                    continue
                except OSError:
                    if os.path.lexists(target):  # 링크(O_NOFOLLOW → ELOOP)·폴더(Windows EACCES) — 그 자리는 교육생 것
                        res.skipped += 1
                    else:  # 경로가 너무 김·권한 등 — 이 파일만 실패
                        res.failed.append(rel)
                    continue
                try:
                    src = tf.extractfile(m)
                    assert src is not None
                    with os.fdopen(fd, "wb") as out:
                        left = m.size
                        while left > 0:
                            _check_stop(stop)
                            try:
                                chunk = src.read(min(CHUNK, left))
                            except (OSError, EOFError, zlib.error, tarfile.TarError) as re_:  # 읽기 쪽 — 묶음이 깨짐(쓰기 실패와 구분)
                                raise UnsafeArchive("broken archive") from re_
                            if not chunk:
                                raise UnsafeArchive("truncated archive")
                            out.write(chunk)
                            left -= len(chunk)
                except BaseException as e:
                    try:
                        os.unlink(target)  # 우리가 방금 만든 파일 — 반쯤 쓴 것을 남기지 않는다
                    except OSError:
                        pass
                    if isinstance(e, OSError):
                        res.failed.append(rel)  # 쓰기·닫기 실패(디스크 가득 등) — 이 파일만
                        continue
                    raise
                res.extracted += 1
    except (tarfile.TarError, UnicodeError, EOFError, zlib.error, gzip.BadGzipFile) as e:  # 깨진 gzip·tar, UTF-8 아닌 이름
        raise UnsafeArchive("broken archive") from e
    if reserved:
        log.warning("실습 자료의 client 전용 자리(.axlab·.env) %d개는 풀지 않았어요", reserved)
    return res


def _state_dir(workdir: Path) -> Path:
    d = workdir / ".axlab"
    d.mkdir(mode=0o700, exist_ok=True)
    return d


def read_state(workdir: Path) -> Optional[dict[str, Any]]:
    try:
        d = json.loads((workdir / ".axlab" / STATE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return d if isinstance(d, dict) else None


def _write_state(workdir: Path, state: dict[str, Any]) -> None:
    _atomic_write(_state_dir(workdir) / STATE_FILE, json.dumps(state, ensure_ascii=False), private=False)


def sweep_parts(workdir: Path) -> None:
    """지난번 강제 종료로 남은 받은 임시 파일을 지운다"""
    d = workdir / ".axlab"
    try:
        for f in d.glob("materials-*.tar.gz.part"):
            try:
                f.unlink()
            except OSError:
                pass
    except OSError:
        pass


async def download_materials(server: str, token: str, info: Mapping[str, Any], dest: Path, *, course_id: Optional[str] = None, session: Optional[aiohttp.ClientSession] = None) -> None:
    """자료 묶음을 dest 로 받는다 — 크기·sha256 이 프레임과 같아야 한다(아니면 MaterialsError, dest 는 지운다)"""
    if info["size"] > MAX_ARCHIVE:
        raise MaterialsError("materials too large")
    url = server + MATERIALS_PATH + (f"?course={quote(course_id, safe='')}" if course_id else "")
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/gzip"}
    own = session is None
    http = session or aiohttp.ClientSession(timeout=TIMEOUT, cookie_jar=aiohttp.DummyCookieJar())
    h = hashlib.sha256()
    n = 0
    try:
        async with http.get(url, headers=headers, allow_redirects=False) as r:
            if r.status != 200:
                raise MaterialsError(f"server answered {r.status}", transient=r.status >= 500 or r.status in (408, 429))
            sha = r.headers.get("x-axlab-materials-sha256")
            if sha and sha != info["sha256"]:
                raise MaterialsError("materials changed on server")  # 새 버전 — 곧 새 course 프레임이 온다
            with open(dest, "wb") as f:
                async for chunk in r.content.iter_chunked(CHUNK):
                    n += len(chunk)
                    if n > info["size"]:
                        raise MaterialsError("materials larger than announced")
                    h.update(chunk)
                    f.write(chunk)
        if n != info["size"] or h.hexdigest() != info["sha256"]:
            raise MaterialsError("materials checksum mismatch")
    except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
        try:
            dest.unlink()
        except OSError:
            pass
        raise MaterialsError(f"download failed ({type(e).__name__})", transient=True) from e
    except BaseException:
        try:
            dest.unlink()
        except OSError:
            pass
        raise
    finally:
        if own:
            await http.close()


async def apply_materials(
    workdir: Path,
    server: str,
    token: str,
    info: Mapping[str, Any],
    *,
    course_id: Optional[str] = None,
    session: Optional[aiohttp.ClientSession] = None,
) -> MaterialsResult:
    """프레임의 materials({version, sha256, size})를 사람 폴더에 반영. 같은 버전이면 받지 않는다.
    취소되면(착석 바뀜·종료) 풀기 스레드에 멈춤을 알리고 그 스레드가 끝난 뒤 임시 파일을 지우고 나간다."""
    sweep_parts(workdir)
    state = read_state(workdir)
    if state and state.get("version") == info["version"] and state.get("sha256") == info["sha256"]:
        return MaterialsResult(info["version"], int(state.get("extracted", 0)), int(state.get("skipped", 0)), already=True, failed=int(state.get("failedCount", 0)))
    tmp = _state_dir(workdir) / f"materials-{secrets.token_hex(8)}.tar.gz.part"
    stop = threading.Event()
    try:
        await download_materials(server, token, info, tmp, course_id=course_id, session=session)
        job = asyncio.ensure_future(asyncio.to_thread(extract_new_files, tmp, workdir, stop))
        try:
            res = await asyncio.shield(job)
        except asyncio.CancelledError:
            stop.set()  # 스레드는 다음 항목·조각에서 멈춘다 — 끝날 때까지 기다려야 임시 파일을 지울 수 있다(Windows)
            await asyncio.wait([job])
            raise
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass
    _write_state(
        workdir,
        {"version": info["version"], "sha256": info["sha256"], "extracted": res.extracted, "skipped": res.skipped, "failedCount": len(res.failed), "failed": res.failed[:MAX_FAILED_LISTED]},
    )
    log.info("실습 자료 v%s 를 풀었어요 — 새 파일 %d개, 이미 있어 건너뛴 파일 %d개", info["version"], res.extracted, res.skipped)
    if res.failed:
        log.warning("실습 자료 중 %d개 파일은 만들지 못했어요(경로가 너무 길거나 권한 문제) — 예: %s", len(res.failed), ", ".join(res.failed[:5]))
    return MaterialsResult(info["version"], res.extracted, res.skipped, failed=len(res.failed))


# ── 프레임 하나 적용 ──────────────────────────────────────────────────────


def frame_env(frame: Mapping[str, Any], workdir: Path) -> dict[str, str]:
    """IDE 환경에 넣을 변수: 프레임 env(없으면 — 지금 줄 수 없음 — 이 사람 폴더의 관리 .env)"""
    env = frame.get("env")
    if env is None:
        env = read_env(workdir) or {}
    return usable_env(env)


class CourseSync:
    """course 프레임 → 사람 폴더(.env·실습 자료). 과정 venv·패키지는 Task 9."""

    def __init__(self, server: str, token: Callable[[], str], *, session_factory: Optional[Callable[[], aiohttp.ClientSession]] = None):
        self.gate: Optional[WriteGate] = None  # SeatIde 가 정한다(없으면 늘 쓴다 — 혼자 쓸 때·시험)
        self.server = server
        self.token = token  # 다시 등록하면 바뀐다 — 부를 때마다 지금 값
        self.session_factory = session_factory

    async def apply(self, seat: Mapping[str, str], workdir: Path, frame: Mapping[str, Any]) -> Optional[MaterialsResult]:
        """적용하고 자료 결과를 돌려준다. 실패하면 MaterialsError(transient 면 부르는 쪽이 잠시 뒤 같은 프레임으로 다시)."""
        env = frame.get("env")
        env_failed = False
        if env is not None:
            for v in env.values():
                register_secret(v)
            try:
                path = await asyncio.to_thread(self._write_env, workdir, env)
                if path is not None:
                    log.info("%s 를 썼어요(변수 %d개)", path.name, len(env))
            except OSError as e:
                env_failed = True  # 다른 프로그램이 잡고 있음(Windows) 등 — 다시 해 본다
                log.warning(".env 를 쓰지 못했어요(%s)", type(e).__name__)
        info = frame.get("materials")
        result = None
        if info is not None:
            session = self.session_factory() if self.session_factory else None
            try:
                result = await apply_materials(workdir, self.server, self.token(), info, course_id=seat.get("courseId"), session=session)
            except MaterialsError as e:
                if env_failed and not e.transient:
                    raise MaterialsError(str(e), transient=True) from e
                raise
            finally:
                if session is not None:
                    await session.close()
        if env_failed:
            raise MaterialsError(".env write failed", transient=True)
        return result

    def _write_env(self, workdir: Path, env: Mapping[str, str]) -> Optional[Path]:
        """(스레드) 문이 열린 폴더에만 — 착석이 끝난 사람 폴더면 None(쓰지 않음)"""
        if self.gate is None:
            return write_env(workdir, env)
        with self.gate.writing(workdir) as ok:
            return write_env(workdir, env) if ok else None
