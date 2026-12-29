# 공급망 보안 (AXLAB)

두 방향을 막는다.
1. 배포 패키지(PyPI `axlab`·`axlab-server`)를 탈취해 악성 버전을 올리는 공격
2. 우리가 쓰는 의존성을 통해 악성 코드가 들어오는 공격

## 현재 적용된 것 (2026-11-01)

| 항목 | 상태 |
|---|---|
| 의존성 고정 | npm·Python 모두 정확한 버전. `pnpm install --frozen-lockfile`, Python 은 `uv.lock` |
| 설치 스크립트 | pnpm 10 기본값으로 의존성 설치 스크립트 차단, 허용 목록 없음. better-sqlite3 13 은 OS별 바이너리를 패키지에 담아 `ignoredBuiltDependencies` 로 빌드를 건너뛴다(컴파일러 불필요) |
| 공개 직후 버전 회피 | `pnpm-workspace.yaml` 의 `minimumReleaseAge: 20160`(14일), 예외는 버전 단위로만. Python 은 `exclude-newer` 를 갱신일 14일 전으로(보안 수정은 `exclude-newer-package` 로 패키지 단위 예외 — 지금: tornado 6.6·certifi 2026.10.18, 2026-11-05 이후 제거). npm 보안 수정은 `pnpm.overrides`(지금: esbuild 0.25.12, drizzle-kit 경유). `packageManager` 로 pnpm 버전 고정 |
| Docker 베이스 | `node:22.<패치>-alpine<버전>@sha256:…` 태그 + digest 고정(`deploy/Dockerfile`) |
| 교육장 한 줄 설치 | 강사 줄은 버전 고정(`"axlab[server]==<버전>"`), 수강생 `/join` 은 서버와 같은 client 버전 + 의존성 고정 목록(`--constraints`) + uv 고정 버전 |
| 배포 CLI 의존성 | `axlab`·`axlab-server` 런타임 의존성 0(server extra 는 전이 의존성 없는 두 패키지를 정확한 버전으로) |
| 서드파티 고지 | `THIRD_PARTY_NOTICES.md` 를 lock 에서 생성, 테스트가 어긋남을 잡음 |
| 공개 트리 유출 검사 | `pnpm export:public` 이 사내 주소·토큰 모양 등을 찾으면 실패 |

## 계획

### 배포 패키지 보호
- **토큰**: 프로젝트 전용(project-scoped) 토큰 또는 PyPI Trusted Publishing(OIDC). 장기 토큰을 로컬(`~/.pypirc` 등)에 두지 않는다.
- **계정**: PyPI 2FA 를 하드웨어 키/패스키로. 소유자는 최소 2인(분실 대비), 그 이상은 두지 않는다.
- **배포 경로**: 사람이 손으로 올리지 않는다. 공개 저장소의 보호 태그(`v*`)에서만 CI 가 게시하고, Trusted Publishing·출처 증명(attestation)을 쓴다.
- **이름 선점**: PyPI 는 `axlab`/`ax-lab`/`ax_lab`/`ax.lab` 을 같은 이름으로 정규화한다. npm `@axlab/cli` 는 v1 에서 게시하지 않는다.

### 의존성 유입 차단
- lock 파일 고정 설치 유지(`pnpm --frozen-lockfile`, `uv sync --locked`).
- Docker 베이스 이미지 digest 갱신은 공개 후 14일 지난 것으로(Renovate 등 자동화를 쓰면 지연을 둔다).
- CI 에 이미지·lock 파일 취약점 스캔(Trivy 등) + `pnpm audit` / `pip-audit`.

### 교육장 한 줄 설치
- 안내 명령은 늘 버전 고정 — 악성 버전이 올라와도 수업 중 자동 확산을 막는다.
- 오프라인 강의장은 미러·캐시에서 받게 하는 안을 검토.
