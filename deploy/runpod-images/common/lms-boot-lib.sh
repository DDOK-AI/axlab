#!/usr/bin/env bash
# RunPod 실습 파드 부팅 라이브러리. source 전용: 함수 정의와 기본값 외에는 아무것도 하지 않는다.
#
# 환경 계약(LMS 가 파드 env 로 주입):
#   WS_RESTORE_URL    개인 워크스페이스 스냅샷 GET (tar.gz)
#   WS_UPLOAD_URL     개인 워크스페이스 스냅샷 PUT (tar.gz)
#   WS_SHARED_URL     방 공용 실습자료 GET (tar.gz 또는 zip)
#   WS_SHARED_VERSION 공용자료 버전(불투명 문자열). 같은 값이면 seed 를 건너뛴다
#   WS_DIR            워크스페이스 (기본 /workspace)
#   WS_INTERVAL       자동저장 주기(초, 기본 300, 1 이상의 정수)
#   WS_MAX_FILE_MB    스냅샷에 담는 파일 크기 상한(MB, 기본 50, 1 이상의 정수)
#   WS_PYPROJECT_URL  실습 환경 pyproject.toml GET (없으면 404)
#   WS_UVLOCK_URL     실습 환경 uv.lock GET (선택, 없으면 404)
#   LMS_ORIGIN        LMS 도메인(진단 출력용)
#   LMS_ENV_TIMEOUT   env_setup 상한(초, 기본 900, 1 이상의 정수)
#   WS_RESTORE_FRESH_CODES  스냅샷 조회에서 "아직 스냅샷 없음"으로 보는 HTTP 코드(공백 구분, 기본 "404")
#
# 함수 계약: 모든 함수는 실패해도 호출자를 죽이지 않는다(set -e 를 쓰지 않는다).
# 학생 작업물 보호가 최우선이다: 복원이 확실하지 않으면 업로드를 막는다.

: "${WS_DIR:=/workspace}"
case "${WS_INTERVAL:-}" in ''|*[!0-9]*|0*) WS_INTERVAL=300 ;; esac
case "${WS_MAX_FILE_MB:-}" in ''|*[!0-9]*|0*) WS_MAX_FILE_MB=50 ;; esac
case "${LMS_ENV_TIMEOUT:-}" in ''|*[!0-9]*|0*) LMS_ENV_TIMEOUT=900 ;; esac
case "${WS_RESTORE_FRESH_CODES:-}" in ''|*[!0-9\ ]*) WS_RESTORE_FRESH_CODES=404 ;; esac
# 공백뿐인 값(숫자 없음)도 기본값으로 되돌린다(빈 목록이면 404 마저 실패가 된다).
case "$WS_RESTORE_FRESH_CODES" in *[0-9]*) ;; *) WS_RESTORE_FRESH_CODES=404 ;; esac
export WS_DIR WS_INTERVAL WS_MAX_FILE_MB LMS_ENV_TIMEOUT WS_RESTORE_FRESH_CODES

log() { echo "[boot $(date '+%H:%M:%S')] $*"; }

# ── 아카이브 검사 ────────────────────────────────────────────────────────────

# _ws_archive_kind <file> → "tgz" | "zip" | "" (매직 바이트로 판별, 확장자는 보지 않는다)
_ws_archive_kind() {
  case "$(od -An -N4 -tx1 "$1" 2>/dev/null | tr -d ' \n')" in
    1f8b*) echo tgz ;;
    504b0304) echo zip ;;
    *) echo "" ;;
  esac
}

# _ws_archive_ok <kind> <file>: zip 을 풀기 전에 항목 목록을 검사한다(tgz 는 아래 파이썬 추출기가 검사한다).
#   · 목록을 못 읽거나 비었으면 거부
#   · 절대경로(^/) 또는 상위 참조(..)가 있으면 거부
#   · 심볼릭 링크 항목은 거부하지 않는다. 풀 때 그 항목만 건너뛴다(_ws_zip_excludes)
_ws_archive_ok() {
  local kind="$1" f="$2" names
  case "$kind" in
    zip) names="$(unzip -Z1 "$f" 2>/dev/null)" || return 1 ;;
    *) return 1 ;;
  esac
  [ -n "$names" ] || return 1
  if printf '%s\n' "$names" | grep -Eq '^/|(^|/)\.\.(/|$)'; then
    return 1
  fi
  return 0
}

# 파이썬 추출기 (tarfile, filter="data"). 인터프리터는 격리 모드(-I)로 부른다.
#   tar <mode> <archive> <dest>   mode: overwrite(복원) | newer(실패 뒤 복원: 더 새 파일은 두기) | missing(seed: 없는 파일만)
#   zipx <archive> <dest>         unzip -x 에 넘길 제외 패턴을 한 줄에 하나씩 출력(심볼릭 링크 항목, 기존 링크를 지나는 항목)
# 항목 단위로 푼다. 위험한 항목(절대경로, .., 바깥을 가리키는 링크, 장치 파일)과 기존 심볼릭 링크를 지나 바깥에 쓰게 되는
# 항목은 이름만 남기고 건너뛴다. 나머지는 계속 푼다. 아카이브를 읽지 못하거나 비었거나, 푸는 중 I/O 오류가 나면 0 이 아니다.
# 풀기 전에 한 번 끝까지 읽어 손상된 아카이브는 아무것도 쓰지 않고 거부한다.
IFS= read -r -d '' _WS_EXTRACT_PY <<'PY' || true
import os
import sys
import tarfile
import zipfile


def norm(name):
    while name.startswith("./"):
        name = name[2:]
    return name


def unsafe_name(name):
    return name.startswith("/") or ".." in name.split("/")


def inside(dest_real, path):
    rp = os.path.realpath(path)
    return rp == dest_real or rp.startswith(dest_real + os.sep)


def do_tar(mode, archive, dest):
    dest_real = os.path.realpath(dest)
    count = 0
    with tarfile.open(archive, "r:gz") as t:
        for _ in t:
            count += 1
    if count == 0:
        print("archive is empty")
        return 2
    errors = 0
    with tarfile.open(archive, "r:gz") as t:
        for m in t:
            name = norm(m.name)
            if name in ("", "."):
                continue
            if unsafe_name(name):
                print("skip %s: unsafe path" % m.name)
                continue
            try:
                fm = tarfile.data_filter(m, dest_real)
            except tarfile.FilterError as e:
                print("skip %s: %s" % (m.name, e))
                continue
            target = os.path.join(dest_real, fm.name)
            if not inside(dest_real, os.path.dirname(target)):
                print("skip %s: parent resolves outside the workspace" % m.name)
                continue
            exists = os.path.lexists(target)
            if exists and mode == "missing":
                continue
            if exists and mode == "newer":
                if m.isdir():
                    continue
                try:
                    if os.lstat(target).st_mtime >= m.mtime:
                        continue
                except OSError:
                    pass
            try:
                if exists and os.path.islink(target) and not m.isdir():
                    # never write through an existing symlink: replace the link itself
                    os.unlink(target)
                t.extract(m, dest_real, filter="data")
            except tarfile.FilterError as e:
                print("skip %s: %s" % (m.name, e))
            except (OSError, tarfile.TarError) as e:
                print("error %s: %s" % (m.name, e))
                errors += 1
    return 1 if errors else 0


def esc(name):
    out = ""
    for ch in name:
        if ch in "[]*?\\":
            out += "\\"
        out += ch
    return out


def do_zipx(archive, dest):
    dest_real = os.path.realpath(dest)
    with zipfile.ZipFile(archive) as z:
        for i in z.infolist():
            name = norm(i.filename)
            mode = (i.external_attr >> 16) & 0o170000
            target = os.path.join(dest_real, name)
            if mode == 0o120000:
                print(esc(i.filename))
                sys.stderr.write("skip %s: symlink entry\n" % i.filename)
            elif os.path.islink(target) or not inside(dest_real, os.path.dirname(target)):
                print(esc(i.filename))
                sys.stderr.write("skip %s: would write through a symlink\n" % i.filename)
    return 0


try:
    if sys.argv[1] == "tar":
        rc = do_tar(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        rc = do_zipx(sys.argv[2], sys.argv[3])
except (OSError, EOFError, tarfile.TarError, zipfile.BadZipFile) as e:
    print("archive error: %s" % e)
    rc = 3
sys.exit(rc)
PY

_ws_py() {
  local py=/usr/bin/python3.12
  [ -x "$py" ] || py=/opt/venv/bin/python
  [ -x "$py" ] || py="$(command -v python3)"
  "$py" -I -c "$_WS_EXTRACT_PY" "$@"
}

# _ws_extract_tgz <overwrite|newer|missing> <archive>: 건너뛴 항목은 로그에 남긴다.
_ws_extract_tgz() {
  local out rc l
  out="$(_ws_py tar "$1" "$2" "$WS_DIR" 2>&1)"
  rc=$?
  if [ -n "$out" ]; then
    while IFS= read -r l; do log "추출: $l"; done <<<"$out"
  fi
  return "$rc"
}

# ── 1. 개인 워크스페이스 복원 ────────────────────────────────────────────────
# 스냅샷을 기존 워크스페이스 위에 덮어쓴다. wipe 는 하지 않는다. 위험한 항목(절대경로·..·바깥 링크)만 건너뛴다.
# 200 이면 복원, WS_RESTORE_FRESH_CODES(기본 404)에 든 코드면 새 워크스페이스다. 그 밖의 실패(네트워크·5xx)는
# 3회 재시도(2초, 4초 간격)한 뒤에도 실패하면 WS_RESTORE_FAILED=1 로 표시하고 업로드를 막는다. 그렇지 않으면
# 일시 장애 때 빈 워크스페이스가 실제 스냅샷을 덮어쓴다.
# 복원이 실패한 부팅은 $WS_DIR/.lms-restore-failed 를 남긴다. 컨테이너가 다시 뜨면 이 표시가 있는 동안
# 복원은 더 새 파일을 덮지 않는다(실패한 세션에서 고친 파일 보호). 복원이 성공하면 표시를 지운다.
_ws_code_fresh() {
  local c
  for c in $WS_RESTORE_FRESH_CODES; do
    [ "$c" = "$1" ] && return 0
  done
  return 1
}

_ws_restore_failed() {
  export WS_RESTORE_FAILED=1
  touch "$WS_DIR/.lms-restore-failed" 2>/dev/null
}

ws_restore() {
  [ -z "${WS_RESTORE_URL:-}" ] && { log "WS_RESTORE_URL 없음 — 복원 건너뜀"; return 0; }
  if [ -f "$WS_DIR/.lms-synced" ]; then
    log "이미 동기화된 볼륨 — 복원 건너뜀(볼륨이 진실)"
    return 0
  fi
  mkdir -p "$WS_DIR"
  local tmp code rc attempt=1 delay=2
  tmp="$(mktemp /tmp/ws-restore.XXXXXX)" || {
    log "⚠ 임시 파일 생성 실패 — 자동저장 차단(기존 스냅샷 보호)"
    _ws_restore_failed
    return 1
  }
  while :; do
    code="$(curl -sS --connect-timeout 10 --max-time 180 -o "$tmp" -w '%{http_code}' "$WS_RESTORE_URL" 2>/dev/null)"
    rc=$?
    if [ "$rc" -eq 0 ] && { [ "$code" = "200" ] || _ws_code_fresh "$code"; }; then
      break
    fi
    if [ "$attempt" -ge 3 ]; then
      break
    fi
    log "스냅샷 조회 실패(curl rc=$rc, http=$code) — ${delay}초 후 재시도 ($attempt/3)"
    sleep "$delay"
    delay=$((delay * 2))
    attempt=$((attempt + 1))
  done
  if [ "$rc" -eq 0 ] && [ "$code" = "200" ]; then
    local mode=overwrite
    [ -f "$WS_DIR/.lms-restore-failed" ] && mode=newer
    if [ "$(_ws_archive_kind "$tmp")" = "tgz" ] && _ws_extract_tgz "$mode" "$tmp"; then
      log "스냅샷 복원 완료 ($mode)"
      rm -f "$WS_DIR/.lms-restore-failed"
      touch "$WS_DIR/.lms-synced" 2>/dev/null
    else
      log "⚠ 스냅샷 검사/풀기 실패 — 자동저장 차단(기존 스냅샷 보호)"
      _ws_restore_failed
    fi
  elif [ "$rc" -eq 0 ] && _ws_code_fresh "$code"; then
    log "스냅샷 없음(첫 실행, http $code) — 새 워크스페이스"
    rm -f "$WS_DIR/.lms-restore-failed"
    touch "$WS_DIR/.lms-synced" 2>/dev/null
  else
    log "⚠ 스냅샷 조회 실패(curl rc=$rc, http=$code, ${attempt}회) — 자동저장 차단(기존 스냅샷 보호)"
    _ws_restore_failed
  fi
  rm -f "$tmp"
}

# ── 2. 방 공용 실습자료 seed ─────────────────────────────────────────────────
# 버전 규칙:
#   · 마커($WS_DIR/.lms-seed-version)가 WS_SHARED_VERSION 과 같으면 아무것도 하지 않는다
#     (학생이 지운 파일이 되살아나지 않는다).
#   · 그 밖(마커 없음·다른 버전)에는 로컬에 없는 파일만 추가한다. 기존 파일은 절대 덮지 않는다.
#   · 적용에 성공하고 WS_SHARED_VERSION 이 비어 있지 않을 때만 마커를 쓴다.
#   · 거부된 아카이브(형식·항목 검사 실패)는 마커를 갱신하지 않는다.
#   · 위험한 항목(절대경로·..·바깥 링크·장치 파일)과 심볼릭 링크 항목(zip)만 건너뛰고 나머지는 푼다.
#     학생이 만든 심볼릭 링크 디렉터리를 지나 워크스페이스 밖에 쓰는 항목도 건너뛴다.
_ws_extract_add_missing() {
  case "$1" in
    tgz) _ws_extract_tgz missing "$2" ;;
    zip)
      local ex=() l
      while IFS= read -r l; do
        [ -n "$l" ] && ex+=("$l")
      done < <(_ws_py zipx "$2" "$WS_DIR" 2> >(while IFS= read -r e; do log "추출: $e"; done))
      if [ "${#ex[@]}" -gt 0 ]; then
        unzip -n -q "$2" -d "$WS_DIR" -x "${ex[@]}"
      else
        unzip -n -q "$2" -d "$WS_DIR"
      fi ;;
    *) return 1 ;;
  esac
}

ws_seed() {
  [ -z "${WS_SHARED_URL:-}" ] && { log "WS_SHARED_URL 없음 — 공용자료 건너뜀"; return 0; }
  local ver="${WS_SHARED_VERSION:-}" cur=""
  if [ -f "$WS_DIR/.lms-seed-version" ]; then
    cur="$(cat "$WS_DIR/.lms-seed-version" 2>/dev/null)"
  fi
  if [ -n "$ver" ] && [ "$cur" = "$ver" ]; then
    log "공용자료 버전 $ver 이미 적용됨 — 건너뜀"
    return 0
  fi
  mkdir -p "$WS_DIR"
  local tmp kind
  tmp="$(mktemp /tmp/shared.XXXXXX)" || return 0
  if ! curl -fsSL --connect-timeout 10 --max-time 180 -o "$tmp" "$WS_SHARED_URL" 2>/dev/null; then
    log "공용자료 없음 또는 조회 실패 — 건너뜀"
    rm -f "$tmp"
    return 0
  fi
  kind="$(_ws_archive_kind "$tmp")"
  if [ -z "$kind" ] || { [ "$kind" = zip ] && ! _ws_archive_ok "$kind" "$tmp"; }; then
    log "⚠ 공용자료 거부(형식 또는 항목 검사 실패) — 마커 미갱신"
    rm -f "$tmp"
    return 0
  fi
  if _ws_extract_add_missing "$kind" "$tmp"; then
    if [ -n "$ver" ]; then
      printf '%s' "$ver" >"$WS_DIR/.lms-seed-version"
    fi
    log "공용 실습자료 적용(버전 ${ver:-미지정}, 기존 파일 보존)"
  else
    log "⚠ 공용자료 풀기 실패 — 마커 미갱신"
  fi
  rm -f "$tmp"
}

# ── 2.1 실습 환경 구성(env_setup) ────────────────────────────────────────────
# 강사가 올린 pyproject.toml(+uv.lock) 또는 옛 requirements.txt 로 파드 환경을 맞춘다.
# 우선순위: ① WS_PYPROJECT_URL(별도 칸) ② $WS_DIR/pyproject.toml ③ $WS_DIR/requirements.txt ④ 없으면 skip.
#   · ①②가 선택되면 같은 출처의 uv.lock 을 함께 쓴다(① → WS_UVLOCK_URL, ② → $WS_DIR/uv.lock). 있으면 --frozen.
#   · ① 의 404·403(없는 키에 403 을 주는 백엔드, 만료된 서명 URL)은 "없음"으로 보고 다음 출처로 넘어간다. 그 밖의 조회 실패는 다른 출처로 넘기지 않고 fail 로 끝낸다
#     (강사 환경 대신 엉뚱한 환경이 깔리는 것을 막는다).
#   · 실행(pyproject): uv.lock 이 없으면 cd /opt/lms-env 에서 uv lock 으로 먼저 풀고, 그다음
#       UV_PROJECT_ENVIRONMENT=/opt/venv uv sync --frozen --inexact --no-install-project --python /opt/venv/bin/python
#         --no-install-package torch --no-install-package triton [--no-install-package <락의 nvidia-*·cuda-* 이름>...]
#     · --python 으로 인터프리터를 못 박는다(UV_PYTHON_DOWNLOADS=never 는 이미지 ENV). requires-python 이 3.12 를 빼면
#       /opt/venv 를 새로 만들지 않고 실패한다(Jupyter·torch 보호).
#     · 이미지의 torch(+cpu/+cu128)·triton 과 nvidia-* 휠은 절대 바꾸지도 더하지도 않는다.
#     requirements 는 uv pip install --python /opt/venv/bin/python -r requirements.txt
# 항상 return 0 이다(서비스 기동을 막지 않는다). 결과 한 줄은 ENV_SETUP_RESULT 에 남기고 diag 가 적는다:
#   env_setup: <ok|fail|skip> <url|workspace-pyproject|requirements|none> <seconds>s
# uv 출력 전체는 $WS_DIR/.lms-env.log 에 쓴다(매 부팅 덮어씀, 스냅샷 제외).

# _env_say <msg>: 파드 로그와 .lms-env.log 에 함께 남긴다.
_env_say() {
  log "env_setup: $*"
  echo "[env_setup $(date '+%H:%M:%S')] $*" >>"$WS_DIR/.lms-env.log" 2>/dev/null
}

# _env_fetch <url> <dest>: GET 한 뒤 HTTP 코드를 출력한다(네트워크 실패는 000). 200 이 아니면 dest 를 지운다.
_env_fetch() {
  local code
  code="$(curl -sS --connect-timeout 10 --max-time 30 -o "$2" -w '%{http_code}' "$1" 2>>"$WS_DIR/.lms-env.log")" || true
  [ "$code" = 200 ] || rm -f "$2"
  printf '%s' "$code"
}

# 이미지 torch 고정(N1/N2): env_setup 시작 때 /opt/venv 의 torch(·triton) 버전을 읽어 constraints 를 만든다.
#   _env_pins <out>        → torch==<설치 버전 전체, +cpu/+cu128 포함>[ , triton==...] 을 out 에 쓴다.
#                            torch 가 없으면 out 을 만들지 않는다. 표준출력으로 "이름=전체버전" 줄을 낸다(전후 비교용).
#   _env_inject_pins <pyproject> <pins>   복사본 pyproject 의 tool.uv.constraint-dependencies 에 핀을 넣는다.
#                            0=넣음 · 4=핀만 넣음(강사가 index/sources 를 이미 둠) · 3=강사가 이미 constraint-dependencies 를 정의(그대로 둠) · 1=실패(원본 복원)
IFS= read -r -d '' _ENV_PINS_PY <<'PY' || true
import sys
from importlib import metadata

out = sys.argv[1]
lines, full = [], []
try:
    tv = metadata.version("torch")
except metadata.PackageNotFoundError:
    tv = ""
if "+" in tv:
    # 로컬 세그먼트(+cpu, +cu128)가 PyTorch 휠 인덱스 이름이다. PyPI 기본 torchvision/torchaudio 는 CUDA 13 빌드라
    # CPU·cu128 torch 와 짝이 맞지 않으므로(import 때 C 확장이 안 올라온다) 같은 인덱스를 추가로 쓴다.
    with open(out + ".index", "w") as f:
        f.write("https://download.pytorch.org/whl/%s\n" % tv.split("+", 1)[1])
for name in ("torch", "triton"):
    try:
        v = metadata.version(name)
    except metadata.PackageNotFoundError:
        continue
    # 로컬 세그먼트까지 그대로 고정한다(torch==2.11.0+cpu). 그래야 +cu130 같은 다른 빌드가 제약을 만족하지 못한다.
    lines.append("%s==%s" % (name, v))
    full.append("%s=%s" % (name, v))
if "torch" in [l.split("==")[0] for l in lines]:
    with open(out, "w") as f:
        f.write("\n".join(lines) + "\n")
    print("\n".join(full))
PY

IFS= read -r -d '' _ENV_INJECT_PY <<'PY' || true
import re
import sys
import tomllib

path, pins_path = sys.argv[1], sys.argv[2]
pins = [l.strip() for l in open(pins_path) if l.strip()]
try:
    index = open(pins_path + ".index").read().strip()
except OSError:
    index = ""
FAMILY = ("torch", "torchvision", "torchaudio", "triton")
arr = "constraint-dependencies = [%s]" % ", ".join('"%s"' % p for p in pins)
text = open(path, encoding="utf-8").read()
try:
    data = tomllib.loads(text)
except tomllib.TOMLDecodeError:
    sys.exit(1)
uv = data.get("tool", {}).get("uv", {})
if "constraint-dependencies" in uv:
    sys.exit(3)
HDR = re.compile(r"^\[tool\.uv\][ \t]*(?:#.*)?$", re.M)
SRC = re.compile(r"^\[tool\.uv\.sources\][ \t]*(?:#.*)?$", re.M)
src_lines = "".join('%s = { index = "lms-pytorch" }\n' % n for n in FAMILY)
idx_tab = '\n[[tool.uv.index]]\nname = "lms-pytorch"\nurl = "%s"\nexplicit = true\n' % index


def build(with_index):
    t = text
    tail = ""
    if with_index:
        srcs = uv.get("sources")
        if srcs is None:
            tail = idx_tab + "\n[tool.uv.sources]\n" + src_lines
        else:
            m = SRC.search(t)
            if m is None:
                return None
            t = t[: m.end()] + "\n" + src_lines.rstrip("\n") + t[m.end():]
            tail = idx_tab
    m = HDR.search(t)
    if m:
        return t[: m.end()] + "\n" + arr + t[m.end():].rstrip("\n") + "\n" + tail
    return t.rstrip("\n") + "\n\n[tool.uv]\n" + arr + "\n" + tail


def ok(t, with_index=False):
    # 다시 읽어 우리가 넣은 값이 실제로 tool.uv 에 들어갔는지 확인한다(여러 줄 문자열 안에 들어가는 경우 등을 거른다).
    try:
        u = tomllib.loads(t).get("tool", {}).get("uv", {})
    except tomllib.TOMLDecodeError:
        return False
    if u.get("constraint-dependencies") != pins:
        return False
    if with_index:
        if "lms-pytorch" not in [i.get("name") for i in u.get("index", [])]:
            return False
        if any(u.get("sources", {}).get(n) != {"index": "lms-pytorch"} for n in FAMILY):
            return False
    return True


# 인덱스는 강사가 sources/index 에서 torch 계열 이름을 이미 정했거나 index 설정이 있으면 넣지 않는다(핀만).
# torch 계열 이름만 explicit 인덱스(lms-pytorch)로 보낸다. 다른 패키지는 PyPI 그대로다.
rc = 0
use_index = bool(index) and "index" not in uv and "index-strategy" not in uv and "extra-index-url" not in uv \
    and not any(n in uv.get("sources", {}) for n in FAMILY)
new = build(True) if use_index else None
if new is None or not ok(new, True):
    if index:
        rc = 4
    new = build(False)
if new is None or not ok(new):
    sys.exit(1)
with open(path, "w", encoding="utf-8") as f:
    f.write(new)
sys.exit(rc)
PY

_env_pins() { /opt/venv/bin/python -I -c "$_ENV_PINS_PY" "$1" 2>>"$WS_DIR/.lms-env.log"; }

_env_inject_pins() {
  local bak rc
  bak="$(mktemp /tmp/pyproject-bak.XXXXXX)" || return 1
  cp "$1" "$bak"
  /opt/venv/bin/python -I -c "$_ENV_INJECT_PY" "$1" "$2" 2>>"$WS_DIR/.lms-env.log"
  rc=$?
  case "$rc" in 0|4) ;; *) cp "$bak" "$1" ;; esac
  rm -f "$bak"
  return "$rc"
}

# _env_lock_torch <uv.lock> → 락의 torch 버전(로컬 세그먼트 제거). 없으면 빈 문자열.
_env_lock_torch() {
  /opt/venv/bin/python -I -c '
import sys, tomllib
for p in tomllib.load(open(sys.argv[1], "rb")).get("package", []):
    if p.get("name") == "torch":
        print(p.get("version", "").split("+")[0])
        break' "$1" 2>/dev/null
}

# _env_lock_pair_sources <uv.lock> → torchvision/torchaudio 중 락의 출처가 download.pytorch.org 가 아닌 이름(쉼표 구분).
_env_lock_pair_sources() {
  /opt/venv/bin/python -I -c '
import sys, tomllib
tag = sys.argv[2]
want = "download.pytorch.org/whl/" + tag if tag else "download.pytorch.org"
bad = []
for p in tomllib.load(open(sys.argv[1], "rb")).get("package", []):
    if p.get("name") in ("torchvision", "torchaudio"):
        reg = p.get("source", {}).get("registry", "").rstrip("/")
        if not (reg.endswith(want) or (want + "/") in reg + "/"):
            bad.append(p["name"])
print(",".join(bad))' "$1" "$2" 2>/dev/null
}

env_setup() {
  local envdir=/opt/lms-env t0 t1 code lockcode src=none st=skip bad=0 frozen="" rc=0 pins_before="" pinned=""
  t0="$(date +%s)"
  mkdir -p "$WS_DIR" 2>/dev/null
  : >"$WS_DIR/.lms-env.log" 2>/dev/null
  rm -rf "$envdir" 2>/dev/null
  mkdir -p "$envdir" 2>/dev/null
  # 이미지 torch(·triton) 버전을 기록하고 constraints 파일을 만든다. torch 가 없으면 보호 로직을 건너뛴다.
  pins_before="$(_env_pins "$envdir/lms-constraints.txt")"
  [ -s "$envdir/lms-constraints.txt" ] && pinned=1

  # ① 별도 칸의 URL
  if [ -n "${WS_PYPROJECT_URL:-}" ]; then
    code="$(_env_fetch "$WS_PYPROJECT_URL" "$envdir/pyproject.toml")"
    case "$code" in
      200) src=url ;;
      404) _env_say "WS_PYPROJECT_URL 없음(404) — 자료 루트를 확인" ;;
      403) _env_say "WS_PYPROJECT_URL 조회 403 — 없음으로 보고 다음 출처로" ;;
      *)   _env_say "WS_PYPROJECT_URL 조회 실패(http $code) — 실패로 기록"; src=url; bad=1 ;;
    esac
  fi
  # ② 자료 루트 pyproject.toml, ③ 자료 루트 requirements.txt
  if [ "$src" = none ] && [ -f "$WS_DIR/pyproject.toml" ]; then
    src=workspace-pyproject
    cp "$WS_DIR/pyproject.toml" "$envdir/pyproject.toml" || bad=1
  fi
  if [ "$src" = none ] && [ -f "$WS_DIR/requirements.txt" ]; then
    src=requirements
    cp "$WS_DIR/requirements.txt" "$envdir/requirements.txt" || bad=1
  fi
  # uv.lock: ① 은 WS_UVLOCK_URL(404 면 없음), ② 는 자료 루트 uv.lock
  if [ "$src" = url ] && [ "$bad" = 0 ] && [ -n "${WS_UVLOCK_URL:-}" ]; then
    lockcode="$(_env_fetch "$WS_UVLOCK_URL" "$envdir/uv.lock")"
    case "$lockcode" in
      200) ;;
      404) _env_say "WS_UVLOCK_URL 없음(404) — 락 없이 sync" ;;
      403) _env_say "WS_UVLOCK_URL 조회 403 — 없음으로 보고 다음 출처로(락 없이 sync)" ;;
      *)   _env_say "WS_UVLOCK_URL 조회 실패(http $lockcode) — 실패로 기록"; bad=1 ;;
    esac
  fi
  if [ "$src" = workspace-pyproject ] && [ -f "$WS_DIR/uv.lock" ]; then
    cp "$WS_DIR/uv.lock" "$envdir/uv.lock" || bad=1
  fi

  if [ "$bad" = 1 ]; then
    st=fail
  elif [ "$src" = none ]; then
    st=skip
    _env_say "설치할 파일 없음(pyproject.toml·requirements.txt 없음) — 건너뜀"
  elif [ "$src" = requirements ]; then
    _env_say "requirements.txt 설치 시작(상한 ${LMS_ENV_TIMEOUT}초)"
    local cflag=()
    if [ -n "$pinned" ]; then
      cflag=(-c lms-constraints.txt)
      # requirements.txt 가 torch 계열 이름을 직접 적을 때만 PyTorch 인덱스를 더한다. 그 인덱스는 numpy·pillow·requests 같은
      # 일반 패키지도 (PyPI 보다 낡은 버전으로) 미러하고 uv 는 먼저 찾은 인덱스만 쓰므로, 그 밖의 파일은 PyPI 만 쓴다.
      if grep -qiE '^[[:space:]]*(torch|torchvision|torchaudio|triton)[[:space:]]*([][<>=!~;@,(#]|$)' "$envdir/requirements.txt"; then
      # 이미지 torch 와 같은 PyTorch 인덱스(+cpu/+cu128)에서 torchvision 등이 짝 빌드로 풀린다
      # uv 기본(first-index) 그대로: --extra-index-url 은 기본 인덱스(PyPI)보다 우선한다. 그래서 PyTorch 인덱스가
      # 가진 패키지(torch 계열과 몇몇 일반 패키지 미러)는 그쪽에서, 나머지는 PyPI 에서 온다. 인덱스 전략은 바꾸지 않는다.
        [ -s "$envdir/lms-constraints.txt.index" ] && cflag+=(--extra-index-url "$(cat "$envdir/lms-constraints.txt.index")")
      fi
    fi
    (cd "$envdir" && timeout -k 10 "$LMS_ENV_TIMEOUT" uv pip install --python /opt/venv/bin/python "${cflag[@]}" -r requirements.txt) \
      >>"$WS_DIR/.lms-env.log" 2>&1
    rc=$?
    [ "$rc" -eq 0 ] && st=ok || st=fail
  else
    if ! /opt/venv/bin/python -I -c 'import sys, tomllib; sys.exit(0 if "project" in tomllib.load(open(sys.argv[1], "rb")) else 1)' \
         "$envdir/pyproject.toml" 2>>"$WS_DIR/.lms-env.log"; then
      _env_say "pyproject.toml 을 읽을 수 없거나 [project] 표가 없음 — uv sync 불가"
      st=fail
    else
      local skip=() n
      if [ -f "$envdir/uv.lock" ]; then
        frozen=1
        _env_say "uv.lock 사용 — uv sync 시작(상한 ${LMS_ENV_TIMEOUT}초)"
        if [ -n "$pinned" ]; then
          local lt it
          lt="$(_env_lock_torch "$envdir/uv.lock")"
          it="$(sed -n 's/^torch==//p' "$envdir/lms-constraints.txt")"
          it="${it%%+*}"
          if [ -n "$lt" ] && [ "$lt" != "$it" ]; then
            _env_say "⚠ uv.lock 의 torch ${lt} 가 이미지 torch ${it} 와 다름 — torchvision 등 짝 패키지가 맞지 않을 수 있음"
          fi
          local tag=""
          [ -s "$envdir/lms-constraints.txt.index" ] && tag="$(sed 's#.*/whl/##' "$envdir/lms-constraints.txt.index")"
          lt="$(_env_lock_pair_sources "$envdir/uv.lock" "$tag")"
          [ -n "$lt" ] && _env_say "⚠ uv.lock 의 ${lt} 가 download.pytorch.org/whl/${tag:-...} 가 아닌 곳에서 옴 — 이미지 torch 와 빌드(CUDA) 변형이 맞지 않을 수 있음"
        fi
      else
        _env_say "uv.lock 없음 — uv lock 으로 먼저 푼 뒤 sync(상한 ${LMS_ENV_TIMEOUT}초)"
        if [ -n "$pinned" ]; then
          # uv lock/sync 에는 constraints 옵션이 없다 → 복사본 pyproject 의 tool.uv.constraint-dependencies 로 넣는다.
          _env_inject_pins "$envdir/pyproject.toml" "$envdir/lms-constraints.txt"
          case $? in
            0) ;;
            4) _env_say "⚠ pyproject 가 uv index 설정을 이미 정의함 — 이미지 torch 고정만 넣음(torchvision 빌드 불일치 가능 — 끝의 import 검사가 잡는다)" ;;
            3) _env_say "⚠ pyproject 가 constraint-dependencies 를 이미 정의함 — 이미지 torch 고정을 넣지 못함(짝 패키지 불일치 가능)" ;;
            *) _env_say "⚠ pyproject 에 이미지 torch 고정을 넣지 못함(원본 유지) — 짝 패키지 불일치 가능" ;;
          esac
        fi
        (cd "$envdir" && UV_PROJECT_ENVIRONMENT=/opt/venv timeout -k 10 "$LMS_ENV_TIMEOUT" \
           uv lock --python /opt/venv/bin/python) >>"$WS_DIR/.lms-env.log" 2>&1
        rc=$?
      fi
      if [ "$rc" -eq 0 ]; then
        # 락에 들어 있는 nvidia-*·cuda-* 휠은 설치하지 않는다(이미지의 CUDA 런타임/CPU 이미지 보호).
        while IFS= read -r n; do
          [ -n "$n" ] && skip+=(--no-install-package "$n")
        done < <(/opt/venv/bin/python -I -c '
import sys, tomllib
for p in tomllib.load(open(sys.argv[1], "rb")).get("package", []):
    n = p.get("name", "")
    if n.startswith(("nvidia-", "cuda-")):
        print(n)' "$envdir/uv.lock" 2>>"$WS_DIR/.lms-env.log")
        (cd "$envdir" && UV_PROJECT_ENVIRONMENT=/opt/venv timeout -k 10 "$LMS_ENV_TIMEOUT" \
           uv sync --frozen --inexact --no-install-project --python /opt/venv/bin/python \
           --no-install-package torch --no-install-package triton "${skip[@]}") \
          >>"$WS_DIR/.lms-env.log" 2>&1
        rc=$?
      fi
      [ "$rc" -eq 0 ] && st=ok || st=fail
    fi
  fi

  # 설치가 성공으로 끝났어도 이미지 torch 가 바뀌었다면 실패로 본다.
  if [ "$st" = ok ] && [ -n "$pinned" ]; then
    local pins_after tb ta
    pins_after="$(/opt/venv/bin/python -I -c 'from importlib import metadata as m
print(m.version("torch"))' 2>/dev/null)"
    tb="$(printf '%s\n' "$pins_before" | sed -n 's/^torch=//p')"
    ta="$pins_after"
    if [ "$tb" != "$ta" ]; then
      _env_say "이미지 torch 가 바뀜(${tb} → ${ta})"
      st=fail
    fi
  fi
  # torchvision/torchaudio 가 깔려 있으면 import 가 되는지 본다(PyPI 기본 CUDA 13 빌드는 설치돼도 C 확장이 안 올라온다).
  if [ "$st" = ok ]; then
    local pkg
    for pkg in torchvision torchaudio; do
      if /opt/venv/bin/python -I -c "from importlib import metadata as m; m.version('$pkg')" >/dev/null 2>&1 \
         && ! timeout -k 5 120 /opt/venv/bin/python -I -c "import $pkg" >>"$WS_DIR/.lms-env.log" 2>&1; then
        _env_say "$pkg 가 이미지 torch 와 맞지 않아 import 되지 않음(CUDA 빌드 불일치로 추정) — pyproject 에 torch 계열을 직접 의존성으로 두거나 download.pytorch.org 의 짝 빌드를 쓰세요"
        st=fail
      fi
    done
  fi
  if [ "$st" = fail ]; then
    _env_say "실패 — 자세한 내용은 .lms-env.log (rc=${rc}; 124 는 시간 초과). 서비스는 계속 기동한다"
  elif [ "$st" = ok ]; then
    _env_say "완료 ($src)"
  fi
  t1="$(date +%s)"
  if [ "$st" = skip ]; then
    ENV_SETUP_RESULT="env_setup: skip none 0s"
  else
    ENV_SETUP_RESULT="env_setup: $st $src $((t1 - t0))s"
  fi
  return 0
}

# ── 2.5 .env 생성 ────────────────────────────────────────────────────────────
# LMS 가 파드 env 로 넣은 API 키를 $WS_DIR/.env 로도 떨군다(python-dotenv 용).
# 복원·seed 다음에 불러야 한다. 옛 스냅샷의 키가 되살아나면 안 되기 때문이다.
# 스냅샷에는 넣지 않는다(ws_snapshot_upload 의 제외 목록). 인프라 변수(WS_* 등)는 쓰지 않는다.
write_dotenv() {
  local f="$WS_DIR/.env" old_umask
  mkdir -p "$WS_DIR"
  old_umask="$(umask)"
  umask 077
  {
    echo "# 이 파일은 파드가 부팅할 때마다 자동 생성됩니다(LMS 가 발급한 키)."
    echo "# 직접 수정해도 다음 기동 때 덮어써집니다. 개인 설정은 .env.local 을 쓰세요."
    echo "# generated: $(date '+%F %T %Z')"
    env | while IFS='=' read -r k v; do
      case "$k" in
        # 인프라·런타임 변수는 절대 파일로 내보내지 않는다
        WS_*|JUPYTER_*|LMS_*|OLLAMA_*|RUNPOD_*|NVIDIA_*|CUDA_*|LD_*|PUBLIC_KEY|\
        HF_HOME|XDG_*|PIP_*|UV_*|TORCH_HOME|TRITON_*|MODELS_DIR|PATH|HOME|PWD|SHLVL|_|\
        VIRTUAL_ENV|PYTHON*|DEBIAN_*|HOSTNAME|TERM) ;;
        # 학생 노트북이 쓰는 키 계열만
        *_API_KEY|*_TOKEN|*_BASE_URL|*_API_BASE|*_ENDPOINT|*_PROJECT|*_ORG*)
          [ -n "$v" ] && echo "$k=$v" ;;
      esac
    done
  } >"$f" 2>/dev/null
  umask "$old_umask"
  chmod 600 "$f" 2>/dev/null || true
  local n
  n="$(grep -cvE '^#|^$' "$f" 2>/dev/null)"
  log ".env 생성 — 키 ${n:-0}개 (매 부팅 갱신)"
}

# ── 3. 자동저장 ──────────────────────────────────────────────────────────────
# 스냅샷은 수강생 작업물(주로 ipynb)만 담는다. 모델·캐시·체크포인트·가상환경은 담지 않는다.
# 파일 크기 상한(WS_MAX_FILE_MB)으로 이름과 무관하게 큰 바이너리가 섞이는 것을 막는다.
# 단일 PUT 은 CloudFlare 요청 상한(100MB)에 걸리므로, 큰 파일 하나가 섞이면 그 뒤로 영원히 실패한다.

# ws_snapshot_upload: 스냅샷 1회 생성·업로드. 자동저장 루프와 종료 시 최종 업로드가 같이 쓴다.
#   · WS_UPLOAD_URL 이 없으면 아무것도 하지 않는다
#   · WS_RESTORE_FAILED=1 이면 업로드를 막는다(복원 실패 상태에서 빈 스냅샷으로 덮어쓰지 않는다)
#   · 파일 목록이 비었으면 PUT 하지 않는다
#   · tar 가 0 이면 정상, 1("읽는 중 파일이 바뀜")이면 아카이브를 검사해 유효할 때만 올린다.
#     그 밖의 비정상 종료는 PUT 하지 않는다.
#   · WS_PUT_MAX_TIME(기본 600초)이 PUT 의 curl 상한이다
ws_snapshot_upload() {
  [ -z "${WS_UPLOAD_URL:-}" ] && { log "WS_UPLOAD_URL 없음 — 자동저장 비활성"; return 0; }
  if [ "${WS_RESTORE_FAILED:-0}" = "1" ]; then
    log "⚠ 복원 실패 상태 — 스냅샷 업로드 차단(기존 스냅샷 보호)"
    return 1
  fi
  local list archive frc trc
  list="$(mktemp /tmp/ws-list.XXXXXX)" || return 1
  archive="$(mktemp /tmp/ws-snap.XXXXXX)" || { rm -f "$list"; return 1; }
  # 제외 디렉터리는 -prune 으로 내려가지 않는다(이름·경로 기준). 제외 이름은 디렉터리에만 적용한다
  # (-type d): checkpoint-notes.ipynb 같은 일반 파일이 이름 때문에 빠지면 안 된다.
  # 파일 조건은 -prune 뒤에 온다.
  ( cd "$WS_DIR" && find . \
      \( \( -path ./.ipynb_checkpoints -o -path ./__pycache__ -o -path ./.local -o -path ./.cache \
         -o -path ./.jupyter -o -path ./.config -o -path ./.npm -o -path ./node_modules \
         -o -path ./.venv -o -path ./venv -o -path ./.git -o -path ./.nv -o -path ./.triton \
         -o -path ./wandb -o -path ./checkpoints -o -path ./output -o -path ./outputs -o -path ./results \
         -o -name .ipynb_checkpoints -o -name __pycache__ -o -name node_modules -o -name .git \
         -o -name .venv -o -name venv \
         -o -name 'checkpoint-*' \
         -o -name ollama-models -o -name .ollama-models -o -name .ollama \
         -o -name hf-cache -o -name .hf-cache -o -name huggingface -o -name .huggingface \) -type d \) -prune \
      -o -type f \
      ! -name '.env' ! -name '.boot-diag.txt' ! -name '.lms-env.log' ! -name '.lms-restore-failed' \
      ! -name '*.pyc' ! -name '*.log' ! -name '*.egg-info' \
      ! -name '*.safetensors' ! -name '*.bin' ! -name '*.pt' ! -name '*.pth' \
      ! -name '*.gguf' ! -name '*.onnx' ! -name '*.zst' \
      ! -name 'sha256-*' \
      -size -"${WS_MAX_FILE_MB}"M \
      -print0 >"$list" ) 2>/dev/null
  frc=$?
  if [ ! -s "$list" ]; then
    rm -f "$list" "$archive"
    if [ "$frc" -ne 0 ]; then
      log "⚠ 파일 목록 생성 실패(find rc=$frc) — 업로드 안 함"
      return 1
    fi
    log "자동저장 건너뜀 — 담을 파일 없음"
    return 0
  fi
  if [ "$frc" -ne 0 ]; then
    # find 는 목록을 만드는 도중 사라진 파일(저장 중인 임시 파일 등)에 대해 1을 반환한다.
    log "파일 목록 경고(find rc=$frc) — 남은 목록으로 계속"
  fi
  # -C 는 반드시 -T 보다 앞에 온다(GNU tar 는 인자를 순서대로 처리한다).
  # --hard-dereference: 하드링크도 일반 파일로 담는다(h 항목은 복원 검사에서 영원히 거부되던 문제).
  tar -czf "$archive" --hard-dereference -C "$WS_DIR" --null -T "$list" 2>/dev/null
  trc=$?
  rm -f "$list"
  if [ "$trc" -ne 0 ]; then
    if [ "$trc" -eq 1 ] && tar -tzf "$archive" >/dev/null 2>&1; then
      log "tar 경고(rc=1, 읽는 중 변경) — 아카이브 검사 통과, 계속"
    else
      log "⚠ 스냅샷 생성 실패(tar rc=$trc) — 업로드 안 함"
      rm -f "$archive"
      return 1
    fi
  fi
  local sz
  sz="$(stat -c%s "$archive" 2>/dev/null || echo 0)"
  if curl -fsS --connect-timeout 10 --max-time "${WS_PUT_MAX_TIME:-600}" -X PUT -T "$archive" "$WS_UPLOAD_URL" >/dev/null 2>&1; then
    log "자동저장 완료 (${sz}B)"
  else
    log "⚠ 자동저장 실패 (${sz}B)"
  fi
  rm -f "$archive"
  return 0
}

# 루프는 TERM 을 받으면 멈출 준비만 한다(WS_STOP=1). 진행 중인 PUT 은 끝까지 두고, 쉬는 중이면
# 바로 빠져나간다. 그래서 lms-start.sh 가 기다린 뒤에 최종 업로드를 해도 순서가 뒤집히지 않는다.
ws_autocommit_loop() {
  local sp
  WS_STOP=""
  trap 'WS_STOP=1' TERM INT
  while [ -z "$WS_STOP" ]; do
    sleep "$WS_INTERVAL" &
    sp=$!
    wait "$sp"
    if [ -n "$WS_STOP" ]; then
      kill "$sp" 2>/dev/null
      break
    fi
    ws_snapshot_upload || true
  done
}

# ws_autocommit: 자동저장 루프를 setsid 로 띄운다(부모 프로세스 그룹과 분리).
# setsid 는 프로세스 그룹 리더가 아니면 fork 없이 exec 하므로 $! 가 루프 PID 이고 그룹 리더다.
# 루프 PID 는 WS_LOOP_PID 에 남긴다(종료 시 lms-start.sh 가 그룹째 죽이고 기다린다).
ws_autocommit() {
  [ -z "${WS_UPLOAD_URL:-}" ] && { log "WS_UPLOAD_URL 없음 — 자동저장 비활성"; return 0; }
  setsid bash -c '. "$1"; ws_autocommit_loop' _ "${BASH_SOURCE[0]}" </dev/null &
  WS_LOOP_PID=$!
  export WS_LOOP_PID
  log "자동저장 루프 시작 (${WS_INTERVAL}초 간격, 파일당 ${WS_MAX_FILE_MB}MB 상한)"
}

# ── 4. 진단 ──────────────────────────────────────────────────────────────────
# 드라이버·CUDA·torch 조합은 파드가 떨어진 머신에 따라 달라진다. 부팅 때 한 번 기록한다.
# $WS_DIR/.boot-diag.txt 에 남기고 stdout(파드 로그)에도 찍는다.
diag() {
  local f="$WS_DIR/.boot-diag.txt"
  mkdir -p "$WS_DIR"
  {
    echo "collected_at: $(date '+%F %T %Z')"
    if command -v nvidia-smi >/dev/null 2>&1; then
      echo "gpu: $(nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader 2>&1 | head -1)"
      echo "driver_cuda: $(nvidia-smi 2>/dev/null | grep -o 'CUDA Version: [0-9.]*' | head -1)"
    else
      echo "gpu: (nvidia-smi 없음 — CPU 파드)"
    fi
    python -c "import torch;print(f'torch: {torch.__version__} · cuda빌드 {torch.version.cuda} · 사용가능 {torch.cuda.is_available()}')" 2>&1
    echo "--- storage ---"
    df -hT "$WS_DIR" / 2>/dev/null | sed 's/^/  /'
    echo "HF_HOME=${HF_HOME:-(미설정)}"
    echo "XDG_CACHE_HOME=${XDG_CACHE_HOME:-(미설정)}"
    [ -n "${ENV_SETUP_RESULT:-}" ] && echo "$ENV_SETUP_RESULT"
    echo "LMS_ORIGIN=${LMS_ORIGIN:-(미주입)}"
  } >"$f" 2>&1
  while read -r l; do log "$l"; done <"$f"
}
