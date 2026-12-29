#!/usr/bin/env bash
# RunPod 실습 파드 entrypoint. PID 1 은 tini(ENTRYPOINT: tini -- lms-start.sh), 이 스크립트는 그 자식이다.
# tini 는 -g 없이 실행한다. 신호는 이 스크립트만 받고, 서비스에는 이 스크립트가 직접 보낸다.
#   사용: lms-start.sh <서비스 명령...>      예: lms-start.sh jupyter lab --ip=0.0.0.0 ...
# 순서: 복원 → 공용자료 seed → 실습 환경(env_setup) → 진단 → .env → 자동저장 시작 → 서비스 기동 → wait
# TERM/INT: 자동저장 루프(그룹째)를 멈추고 기다린다 → 최종 스냅샷 업로드(PUT 20초 상한, 전체 25초 상한)
#           → 서비스에 TERM → 서비스 종료코드로 종료.
# set -e 를 쓰지 않는다. 선택적 단계가 실패해도 서비스 기동까지 반드시 도달해야 한다.

if [ "$#" -eq 0 ]; then
  echo "usage: lms-start.sh <command...>" >&2
  exit 2
fi

LIB=/usr/local/bin/lms-boot-lib.sh
# shellcheck source=common/lms-boot-lib.sh
. "$LIB"

log "=== LMS 실습 파드 기동 ==="
log "WS_DIR=$WS_DIR  LMS_ORIGIN=${LMS_ORIGIN:-(미주입)}"
mkdir -p "$WS_DIR"

ws_restore   # 개인 작업물 복원(덮어쓰기). 실패하면 WS_RESTORE_FAILED=1 로 업로드를 막는다
ws_seed      # 공용 실습자료 seed(버전 마커 규칙은 lib 참고)

env_setup    # 실습 환경 구성(pyproject/uv.lock/requirements). 실패해도 0 을 돌려 기동을 막지 않는다

diag         # 파드 진단(GPU·드라이버·torch·스토리지, env_setup 결과 줄 포함)
write_dotenv # LMS 가 주입한 최신 API 키(복원 뒤에 써야 옛 키가 되살아나지 않는다)
ws_autocommit

# 이미지 계층이 붙이는 선택 훅: /usr/local/lib/lms/pre-service.d/*.sh 를 읽고, pre_service 가 정의돼 있으면
# 서비스 기동 직전에 한 번 부른다. 훅 안의 export 는 서비스(자식 프로세스)에 그대로 전달된다.
# 훅이 실패해도 기동은 막지 않는다.
for _hook in /usr/local/lib/lms/pre-service.d/*.sh; do
  [ -f "$_hook" ] && . "$_hook"
done
if declare -F pre_service >/dev/null 2>&1; then
  pre_service || log "⚠ pre_service 훅 실패 — 기동은 계속"
fi
unset _hook

"$@" &
CHILD=$!
log "서비스 기동: $* (pid $CHILD)"

# 프로세스가 살아 있는지(좀비 제외). wait 로 거두기 전의 좀비는 kill -0 으로 보이므로 /proc 을 본다.
_pid_alive() {
  local st
  st="$(sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -c1)"
  [ -n "$st" ] && [ "$st" != "Z" ]
}

# 자동저장 루프를 멈추고 끝날 때까지 기다린다.
#   1) TERM → 루프는 진행 중인 PUT 을 끝내고 나간다(최대 3초 유예)
#   2) 유예가 지나도 살아 있으면 그룹째 죽인다(진행 중 PUT 도 중단)
# 최종 업로드는 이 뒤에만 한다. 그래서 옛 스냅샷이 최종본 뒤에 덮어쓰는 일이 없다.
stop_loop() {
  local pid="${WS_LOOP_PID:-}" i
  [ -n "$pid" ] || return 0
  kill -TERM "$pid" 2>/dev/null
  for i in $(seq 30); do
    _pid_alive "$pid" || break
    sleep 0.1
  done
  if _pid_alive "$pid"; then
    log "진행 중 자동저장 중단(유예 초과)"
    kill -TERM -- "-$pid" 2>/dev/null
  fi
  wait "$pid" 2>/dev/null
  WS_LOOP_PID=""
}

final_upload() {
  stop_loop
  log "최종 스냅샷 업로드(최대 25초)"
  WS_PUT_MAX_TIME=20 timeout 25 bash -c '. "$1"; ws_snapshot_upload' _ "$LIB" \
    || log "⚠ 최종 업로드 미완료 또는 실패"
}

# 신호 처리 중에는 추가 신호를 무시하되, ignore(SIG_IGN) 대신 no-op 트랩을 쓴다.
# SIG_IGN 은 자식(timeout·bash·서비스)에 그대로 상속되어 timeout 의 신호가 막힐 수 있다.
on_signal() {
  trap : TERM INT
  final_upload
  kill -TERM "$CHILD" 2>/dev/null
  wait "$CHILD"
  exit $?
}
trap on_signal TERM INT

wait "$CHILD"
rc=$?
trap : TERM INT
final_upload
exit "$rc"
