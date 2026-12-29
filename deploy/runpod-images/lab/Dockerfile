# syntax=docker/dockerfile:1
# AXLAB 통합 실습 이미지(cpu / gpu): JupyterLab(8888) + code-server(8080)를 한 파드에서 함께 띄운다.
# codeserver 이미지 위에 Jupyter 설정·커널·시작 래퍼만 얹는다(AI 도구는 담지 않는다 — 사용자가 파드에서 직접 설치해 본인 계정으로 쓴다).
#   docker build -f lab/Dockerfile --build-arg BASE=baem1n/lms-runpod-cpu-codeserver:261102b -t baem1n/lms-runpod-cpu-lab:<tag> .
# ENTRYPOINT(tini + lms-start.sh)는 베이스에서 온다. 환경 변수: LMS_ORIGIN, JUPYTER_TOKEN(선택), PASSWORD/HASHED_PASSWORD(선택, code-server).
ARG BASE=baem1n/lms-runpod-cpu-codeserver:261102b
FROM ${BASE}

COPY jupyter/jupyter_server_config.py /etc/jupyter/jupyter_server_config.py
COPY jupyter/overrides.json /opt/venv/share/jupyter/lab/settings/overrides.json
RUN python -m ipykernel install --sys-prefix --name python3 --display-name "Python 3 (AXLAB)" \
 && mkdir -p /workspace

COPY --chmod=755 lab/lab-start.sh /usr/local/lib/lms/lab-start.sh

WORKDIR /workspace
EXPOSE 8888 8080
CMD ["/usr/local/lib/lms/lab-start.sh"]
