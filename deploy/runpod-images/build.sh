#!/usr/bin/env bash
# RunPod 통합 실습 이미지(JupyterLab + code-server) 빌드. 올리기(push)는 하지 않는다.
#   bash deploy/runpod-images/build.sh <cpu|gpu> <이미지 이름:태그>
#   예: bash deploy/runpod-images/build.sh cpu docker.io/me/axlab-lab-cpu:1
set -euo pipefail
cd "$(dirname "$0")"

FLAVOR="${1:-}"
IMAGE="${2:-}"
if { [ "$FLAVOR" != cpu ] && [ "$FLAVOR" != gpu ]; } || [ -z "$IMAGE" ]; then
  echo "사용법: build.sh <cpu|gpu> <이미지 이름:태그>" >&2
  exit 2
fi

# RunPod 파드는 linux/amd64 다(Apple Silicon 에서도 같은 결과가 나오게 고정).
build() { docker build --platform linux/amd64 "$@" .; }
build -f base/Dockerfile --build-arg "FLAVOR=$FLAVOR" -t "axlab-lab-base:$FLAVOR"
build -f codeserver/Dockerfile --build-arg "BASE=axlab-lab-base:$FLAVOR" -t "axlab-lab-codeserver:$FLAVOR"
build -f lab/Dockerfile --build-arg "BASE=axlab-lab-codeserver:$FLAVOR" -t "$IMAGE"
echo "만들었어요: $IMAGE"
