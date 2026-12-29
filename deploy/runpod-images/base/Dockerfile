# syntax=docker/dockerfile:1
# Base image for the RunPod lab images (cpu / gpu flavors).
#   docker build -f base/Dockerfile --build-arg FLAVOR=cpu -t lms-runpod-base:cpu-dev deploy/runpod-images
#   docker build -f base/Dockerfile --build-arg FLAVOR=gpu -t lms-runpod-base:gpu-dev deploy/runpod-images
# FLAVOR picks a named stage below; the FROM line of the final stage resolves it.
# Every Python package is pinned: requirements.lock (base) + requirements-torch-{cpu,gpu}.lock (torch and its deps).

ARG FLAVOR=cpu

FROM ubuntu:24.04 AS cpu
FROM nvidia/cuda:12.8.1-base-ubuntu24.04 AS gpu

FROM ${FLAVOR} AS base
ARG FLAVOR

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    PYTHONUNBUFFERED=1 \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    UV_LINK_MODE=copy \
    UV_CACHE_DIR=/opt/cache/uv \
    PIP_CACHE_DIR=/opt/cache/pip \
    HF_HOME=/opt/cache/huggingface \
    TORCH_HOME=/opt/cache/torch \
    XDG_CACHE_HOME=/opt/cache/xdg

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl tar unzip git tini python3.12 \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /opt/cache/uv /opt/cache/pip /opt/cache/huggingface /opt/cache/torch /opt/cache/xdg

COPY --from=ghcr.io/astral-sh/uv:0.11.0 /uv /uvx /usr/local/bin/

RUN uv venv --python /usr/bin/python3.12 /opt/venv

# Base deps (includes pip, numpy, Jupyter pins). Bind mounts keep the requirement files out of the layers.
RUN --mount=type=cache,target=/opt/cache/uv \
    --mount=type=bind,source=base/requirements.lock,target=/tmp/req/requirements.lock \
    uv pip install --python /opt/venv/bin/python --require-hashes -r /tmp/req/requirements.lock

# torch 2.11.0 from the per-flavor lock: +cu128 for gpu, +cpu for cpu. Lock files pin torch's
# transitive deps too, so rebuilds resolve the same set. The PyTorch index serves the local
# versions; PyPI is the extra index for deps. unsafe-best-match is needed because PyPI never
# hosts local versions, so the explicit +tag pins keep this from picking PyPI's cu130 torch.
# It is acceptable at build time ONLY because the locks carry hashes and the install uses --require-hashes:
# every file must match a recorded sha256, so no index can substitute a different artifact.
RUN --mount=type=cache,target=/opt/cache/uv \
    --mount=type=bind,source=base/requirements-torch-cpu.lock,target=/tmp/req/torch-cpu.lock \
    --mount=type=bind,source=base/requirements-torch-gpu.lock,target=/tmp/req/torch-gpu.lock \
    if [ "$FLAVOR" = "gpu" ]; then \
      TORCH_INDEX=https://download.pytorch.org/whl/cu128; TORCH_LOCK=/tmp/req/torch-gpu.lock; \
    else \
      TORCH_INDEX=https://download.pytorch.org/whl/cpu; TORCH_LOCK=/tmp/req/torch-cpu.lock; \
    fi \
 && uv pip install --python /opt/venv/bin/python \
      --index-strategy unsafe-best-match --require-hashes \
      --index-url "$TORCH_INDEX" --extra-index-url https://pypi.org/simple \
      -r "$TORCH_LOCK"

# uv must never fetch an interpreter at pod time: env_setup pins /opt/venv/bin/python, and a requires-python the
# venv cannot satisfy has to fail instead of downloading another Python and replacing the venv.
# (Declared late on purpose: ENV order does not matter, and the heavy layers above stay cached.)
ENV UV_PYTHON_DOWNLOADS=never

# Boot scripts. Copied last so the layers above stay cached.
COPY --chmod=755 common/lms-boot-lib.sh common/lms-start.sh /usr/local/bin/
ENTRYPOINT ["tini","--","/usr/local/bin/lms-start.sh"]
CMD ["bash"]
