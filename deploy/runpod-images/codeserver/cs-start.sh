#!/bin/sh
# code-server 기동 래퍼 (CMD). lms-start.sh 의 자식으로 돌고, exec 로 code-server 가 서비스 PID 가 된다.
#   PASSWORD 또는 HASHED_PASSWORD 가 비어 있지 않으면 --auth password, 아니면 --auth none.
#   CS_TRUSTED_ORIGINS 가 비어 있지 않으면 --trusted-origins 로 넘긴다(기본값: 없음).
set -eu

if [ -n "${PASSWORD:-}" ] || [ -n "${HASHED_PASSWORD:-}" ]; then
  auth=password
else
  auth=none
fi

set -- code-server --bind-addr 0.0.0.0:8080 --auth "$auth" --locale ko --disable-telemetry
if [ -n "${CS_TRUSTED_ORIGINS:-}" ]; then
  set -- "$@" --trusted-origins "$CS_TRUSTED_ORIGINS"
fi

exec "$@" /workspace
