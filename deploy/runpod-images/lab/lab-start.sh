#!/bin/bash
# AXLAB 실습 파드 통합 서비스 래퍼(CMD). lms-start.sh 의 자식으로 돌며 JupyterLab(8888)과 code-server(8080)를 함께 띄운다.
# 화면(AXLAB)이 두 포트를 탭으로 오간다. 둘 중 하나가 죽어도 다른 하나는 계속 돈다(둘 다 끝나면 종료).
# TERM/INT: 두 서비스에 TERM 을 보내고 기다린 뒤 종료한다(lms-start.sh 가 그 뒤 최종 저장을 한다).
set -u

jupyter lab --ip=0.0.0.0 --port=8888 --no-browser --allow-root --ServerApp.root_dir=/workspace &
JPID=$!
/usr/local/lib/lms/cs-start.sh &
CPID=$!
echo "[lab-start] jupyter pid $JPID, code-server pid $CPID"

stop() {
  trap : TERM INT
  kill -TERM "$JPID" "$CPID" 2>/dev/null
  wait "$JPID" "$CPID" 2>/dev/null
  exit 0
}
trap stop TERM INT

# 하나씩 끝날 때까지 기다린다(wait -n). 하나가 끝났다는 사실만 남기고 나머지는 계속 둔다.
while kill -0 "$JPID" 2>/dev/null || kill -0 "$CPID" 2>/dev/null; do
  wait -n "$JPID" "$CPID" 2>/dev/null
  kill -0 "$JPID" 2>/dev/null || { [ -n "${JDONE:-}" ] || { echo "[lab-start] jupyter 종료"; JDONE=1; }; }
  kill -0 "$CPID" 2>/dev/null || { [ -n "${CDONE:-}" ] || { echo "[lab-start] code-server 종료"; CDONE=1; }; }
  sleep 1
done
exit 1
