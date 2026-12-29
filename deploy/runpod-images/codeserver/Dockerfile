# syntax=docker/dockerfile:1
# code-server (plain) image for the RunPod lab (cpu / gpu flavors). Built FROM the base image.
#   docker build -f codeserver/Dockerfile --build-arg BASE=lms-runpod-base:cpu-dev -t lms-runpod-codeserver:cpu-dev .
#   docker build -f codeserver/Dockerfile --build-arg BASE=lms-runpod-base:gpu-dev -t lms-runpod-codeserver:gpu-dev .
# Context is deploy/runpod-images. ENTRYPOINT (tini + lms-start.sh) comes from the base; this file sets CMD only.
# code-server is the official standalone tarball (own bundled node), pinned and sha256-checked.
# Extensions come from Open VSX (code-server's default marketplace).
# Serves on 8080 for the LMS iframe through the RunPod proxy. Auth: --auth password when PASSWORD or
# HASHED_PASSWORD is set, otherwise --auth none (access control is then the URL secrecy). CS_TRUSTED_ORIGINS
# (optional, comma-free single value) adds --trusted-origins. Both are read by cs-start.sh (CMD), never baked in.

ARG BASE=lms-runpod-base:cpu-dev
FROM ${BASE}

ARG CODE_SERVER_VERSION=4.141.1
ARG CODE_SERVER_SHA256=45fd3cfbff9fd0c36fe37105859b0f4f7a0544341ca4e322657f5b3caeca1cbe
# Any code-server run (even --version) writes a config.yaml with a random password on first use. During the build
# it goes to this throwaway path (build arg, so it is not an image ENV), and every RUN that calls code-server deletes
# it, the default ~/.config/code-server and coder-logs in the same step, so no layer keeps a password. At runtime
# cs-start.sh passes --bind-addr/--auth itself and PASSWORD/HASHED_PASSWORD come from the pod env.
ARG CODE_SERVER_CONFIG=/tmp/cs-build-config.yaml

RUN set -eux; \
    curl -fsSL -o /tmp/code-server.tar.gz \
      "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-linux-amd64.tar.gz"; \
    echo "${CODE_SERVER_SHA256}  /tmp/code-server.tar.gz" | sha256sum -c -; \
    mkdir -p /usr/lib/code-server; \
    tar -xzf /tmp/code-server.tar.gz -C /usr/lib/code-server --strip-components=1; \
    rm -f /tmp/code-server.tar.gz; \
    ln -s /usr/lib/code-server/bin/code-server /usr/local/bin/code-server; \
    code-server --version; \
    rm -rf "$CODE_SERVER_CONFIG" /root/.config/code-server /root/.local/share/code-server/coder-logs

# Extensions for Python and Jupyter work plus the Korean UI pack, pinned in codeserver/extensions.lock (name@version,
# dependencies included). Dependencies go in first so the parent installs do not pull a newer copy, and the build
# fails if the resolved list differs from the lock (a rebuild must not drift). Bump by editing the lock.
# The language pack is registered through gen-languagepacks.js, because the CLI install does not write
# languagepacks.json and --locale ko would be ignored.
COPY codeserver/extensions.lock /usr/local/share/lms/extensions.lock
COPY codeserver/gen-languagepacks.js /usr/local/lib/lms/gen-languagepacks.js
RUN set -eux; \
    for e in $(grep -v '^ms-python.python@\|^ms-toolsai.jupyter@\|^ms-ceintl' /usr/local/share/lms/extensions.lock) \
             $(grep '^ms-python.python@\|^ms-toolsai.jupyter@\|^ms-ceintl' /usr/local/share/lms/extensions.lock); do \
      code-server --install-extension "$e"; \
    done; \
    LC_ALL=C sort /usr/local/share/lms/extensions.lock > /tmp/ext.want; \
    code-server --list-extensions --show-versions | LC_ALL=C sort > /tmp/ext.got; \
    diff -u /tmp/ext.want /tmp/ext.got; \
    rm -f /tmp/ext.want /tmp/ext.got; \
    /usr/lib/code-server/lib/node /usr/local/lib/lms/gen-languagepacks.js; \
    rm -rf "$CODE_SERVER_CONFIG" /root/.config/code-server /root/.local/share/code-server/coder-logs

# Resolved extension versions, recorded at build time (the AI image overwrites this with its full list).
RUN code-server --list-extensions --show-versions > /usr/local/share/lms/extensions.txt \
 && cat /usr/local/share/lms/extensions.txt \
 && rm -rf "$CODE_SERVER_CONFIG" /root/.config/code-server /root/.local/share/code-server/coder-logs

# User settings. python.defaultInterpreterPath points at the base venv. files.exclude hides the boot-state
# files the lab keeps in /workspace (the .lms-home login folder, the seed and sync markers, the restore-failure
# marker, the boot diagnostics and the Python setup log). The secondary side bar (chat) starts closed.
RUN mkdir -p /root/.local/share/code-server/User && cat > /root/.local/share/code-server/User/settings.json <<'EOF'
{
  "python.defaultInterpreterPath": "/opt/venv/bin/python",
  "security.workspace.trust.enabled": false,
  "files.exclude": {
    "**/.lms-home": true,
    "**/.lms-seed-version": true,
    "**/.boot-diag.txt": true,
    "**/.lms-env.log": true,
    "**/.lms-synced": true,
    "**/.lms-restore-failed": true
  },
  "workbench.secondarySideBar.defaultVisibility": "hidden"
}
EOF

COPY --chmod=755 codeserver/cs-start.sh /usr/local/lib/lms/cs-start.sh

WORKDIR /workspace
EXPOSE 8080
CMD ["/usr/local/lib/lms/cs-start.sh"]
