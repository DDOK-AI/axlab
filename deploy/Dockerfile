# AXLAB — Next 빌드(.next) + 커스텀 서버(server.ts: Next + socket.io 같은 포트)
# 빌드: 레포 루트에서 `docker compose -f deploy/compose.yml build` 또는 `docker build -f deploy/Dockerfile -t axlab:local .`
# 베이스 이미지는 태그 + digest 로 고정한다(공급망 — 2026-10-21 게시본, 2026-11-01 확인). 올릴 때:
#   docker buildx imagetools inspect node:22-alpine   → 버전(NODE_VERSION)·Digest 를 세 FROM 에 함께(prod-deps 는 deps 를 잇는다)
FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS deps
WORKDIR /app
# better-sqlite3 13 은 OS별 바이너리(musl 포함)를 패키지에 담는다 — 컴파일러 불필요(package.json ignoredBuiltDependencies)
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS build
WORKDIR /app
RUN corepack enable
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

# 운영 의존성만: 개발 의존성을 지우고(pnpm prune --prod) 선택 peer 로만 닿는 패키지(next → @playwright/test 등 — lock 에 풀려 있어
# --prod 에도 깔린다)도 지운다(scripts/prod-tree.mjs — THIRD_PARTY_NOTICES 의 npm 목록과 같은 규칙).
FROM deps AS prod-deps
COPY scripts/prod-tree.mjs ./scripts/prod-tree.mjs
RUN pnpm prune --prod && node scripts/prod-tree.mjs --prune

FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOST=0.0.0.0 AXLAB_DATA_DIR=/app/data TZ=Asia/Seoul
# 앱 시각은 TZ 와 무관하게 KST(src/lib/time.ts) — TZ·tzdata 는 로그 시각용(덮어쓰기: docker run -e TZ=...)
RUN apk add --no-cache tzdata && addgroup -S app && adduser -S app -G app
# server.ts 는 src/server/* 를 tsx 로 바로 읽는다 — 소스·tsconfig(경로 별칭)·drizzle(마이그레이션)도 담는다
COPY --from=prod-deps --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/.next ./.next
COPY --from=build --chown=app:app /app/public ./public
COPY --from=build --chown=app:app /app/drizzle ./drizzle
COPY --from=build --chown=app:app /app/src ./src
COPY --from=build --chown=app:app /app/server.ts /app/package.json /app/tsconfig.json /app/next.config.ts ./
# 라이선스·서드파티 고지("오픈소스 라이선스" 화면)·axlab.yaml 예시(처음 실행 때 데이터 폴더에 만든다)
COPY --from=build --chown=app:app /app/LICENSE /app/NOTICE /app/THIRD_PARTY_NOTICES.md /app/axlab.example.yaml ./
# 데이터 폴더(axlab.db·files/·secret) — compose 가 볼륨으로 붙인다
RUN mkdir -p /app/data && chown app:app /app/data
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/login >/dev/null || exit 1
CMD ["node", "--import", "tsx", "server.ts"]
