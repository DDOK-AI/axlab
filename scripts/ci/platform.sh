#!/bin/bash
# macOS·Linux 에서 플랫폼 시험을 모두 돌리고 wheel 을 만든다(docs/okf/operations.md).
#   bash scripts/ci/platform.sh                       # 깨끗한 체크아웃에서. 약 1~4분. 하나라도 실패하면 0 이 아닌 값으로 끝난다
#   arch -x86_64 /bin/bash scripts/ci/platform.sh     # Apple Silicon Mac(Rosetta)에서 Intel Mac 용
# 순서: client pytest 3.11·3.14 → 번들·wheel → 설치 시험. Node·uv·캐시는 모두 작업 폴더 안에만 둔다.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
case "$(uname -sm)" in
  "Darwin arm64") NODE_P=darwin-arm64 UV_P=aarch64-apple-darwin ;;
  "Darwin x86_64") NODE_P=darwin-x64 UV_P=x86_64-apple-darwin ;;
  "Linux aarch64") NODE_P=linux-arm64 UV_P=aarch64-unknown-linux-gnu ;;
  "Linux x86_64") NODE_P=linux-x64 UV_P=x86_64-unknown-linux-gnu ;;
  *) echo "macOS·Linux(x64·arm64)에서만 돌린다"; exit 2 ;;
esac
B=${AXLP_CI_DIR:-$HOME/.cache/axlp-ci}/$NODE_P # 플랫폼마다 따로 — 한 Mac 에서 arm64·x64 를 다 돌려도 섞이지 않게
sha256() { if command -v sha256sum > /dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
mkdir -p "$B"/{home,tools,log,tmp} && cd "$B" || exit 1
chmod g-s tmp # 상위 폴더에 setgid 가 있으면(k8s 볼륨 등) 물려받아 0700 권한 시험이 어긋난다
: > log/result
UV_VERSION=0.11.0 # 수강생 스크립트(src/server/join-script.ts UV_VERSION)와 같게
export HOME=$B/home TMPDIR=$B/tmp/ NEXT_TELEMETRY_DISABLED=1 CI=true
if [ ! -x tools/node/bin/node ]; then # Node 22 중 올라온 지 14일이 지난 최신판
  V=$(curl -fsS https://nodejs.org/dist/index.json | /usr/bin/python3 -c "
import datetime as d, json, sys
lim = (d.date.today() - d.timedelta(14)).isoformat()
print(next(x['version'] for x in json.load(sys.stdin) if x['version'].startswith('v22.') and x['date'] <= lim))")
  F=node-$V-$NODE_P.tar.gz
  curl -fsSLO "https://nodejs.org/dist/$V/$F" && curl -fsS "https://nodejs.org/dist/$V/SHASUMS256.txt" | grep " $F\$" | sha256 -c - || exit 1
  mkdir -p tools/node && tar xzf "$F" -C tools/node --strip-components 1 && rm "$F"
fi
if [ "$(tools/uv/uv --version 2>/dev/null | cut -d' ' -f2)" != "$UV_VERSION" ]; then
  F=uv-$UV_P.tar.gz; U=https://github.com/astral-sh/uv/releases/download/$UV_VERSION
  curl -fsSLO "$U/$F" && curl -fsSLO "$U/$F.sha256" && sha256 -c "$F.sha256" || exit 1
  mkdir -p tools/uv && tar xzf "$F" -C tools/uv --strip-components 1 && rm "$F" "$F.sha256"
fi
export PATH=$B/tools/node/bin:$B/tools/uv:/usr/bin:/bin:/usr/sbin:/sbin
PNPM=$(node -p "require('$ROOT/package.json').packageManager.split('+')[0]")
[ "pnpm@$(pnpm -v 2>/dev/null)" = "$PNPM" ] || npm i -g "$PNPM" > log/pnpm.log 2>&1 || exit 1
step() { local n=$1 s r; shift; s=$(date +%s); "$@" > "$B/log/$n.log" 2>&1; r=$?; echo "$n rc=$r $(($(date +%s) - s))s" | tee -a "$B/log/result"; return $r; }
# 백그라운드(&) 프로세스는 SIGINT 를 무시한 채 시작한다 — Ctrl+C 로 끝내는 시험이 멈추지 않게 되돌린다
py() { cd "$ROOT/cli/python" && UV_PROJECT_ENVIRONMENT=$B/tools/venv-$1 /usr/bin/python3 -c 'import os, signal, sys; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execvp(sys.argv[1], sys.argv[1:])' uv run --frozen --extra client --python "$1" pytest -q -rs; }
build() { cd "$ROOT" && rm -rf dist/wheels && step install pnpm install --frozen-lockfile && step bundle node scripts/build-server-bundle.mjs && step install-e2e node scripts/ci/install-e2e.mjs --wheels dist/wheels; }
step py311 py 3.11 & P1=$!
step py314 py 3.14 & P2=$!
build & P3=$!
fail=0; for p in $P1 $P2 $P3; do wait "$p" || fail=1; done
if [ $fail = 0 ]; then echo "통과"; sha256 "$ROOT"/dist/wheels/axlp_server-*.whl; else echo "실패 — 기록: $B/log"; fi
exit $fail
