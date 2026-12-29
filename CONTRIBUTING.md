# 기여 안내 (Contributing)

AXLAB 에 관심 가져 주셔서 고맙습니다. 버그 신고·기능 제안은 GitHub 이슈로, 코드 기여는 풀 리퀘스트로 받습니다. 보안 문제는 이슈에 올리지 말고 [SECURITY.md](SECURITY.md) 의 방법으로 알려 주세요. 모든 참여자는 [행동 강령](CODE_OF_CONDUCT.md)을 따릅니다.

English is welcome in issues and pull requests; the UI and most docs are Korean for now.

## 개발 환경

| 도구 | 버전 |
|---|---|
| Node.js | 22.x 또는 24.x(`package.json` engines) — [fnm](https://github.com/Schniz/fnm) 권장 |
| pnpm | `package.json` 의 `packageManager`(corepack 또는 `pnpm` 직접 설치) |
| uv | Python client·설치 패키지 시험용([uv](https://docs.astral.sh/uv/)) — Python 은 uv 가 받습니다 |

```bash
fnm use 22                          # 22.x 또는 24.x
pnpm install --frozen-lockfile
pnpm dev                            # http://localhost:3000 — 처음이면 /setup 으로
```

- 빈 데이터로 시작합니다(예시 데이터 없음). 데이터 폴더는 기본 `./data`(`AXLAB_DATA_DIR`).
- 프로덕션처럼 실행: `pnpm build && pnpm start`.
- 수강생 client 를 로컬 코드로 시험: `cd cli/python && uv run --extra client axlab join http://127.0.0.1:3000`.
- 설치 패키지(서버 번들 wheel) 빌드: `node scripts/build-server-bundle.mjs` — [`docs/okf/operations.md`](docs/okf/operations.md) "설치 패키지 빌드".

## 테스트

풀 리퀘스트 전에 둘 다 종료 코드 0 이어야 합니다(경고·누수 타이머 포함).

```bash
pnpm test                                   # TypeScript(vitest)
pnpm lint
cd cli/python && uv run --extra client pytest -q   # Python client·설치 실행기
pnpm e2e                                    # 브라우저 스모크(Playwright — 처음 한 번 pnpm exec playwright install chromium)
```

`pnpm e2e` 는 빈 임시 데이터 폴더로 운영 빌드(`.next/e2e`)를 `127.0.0.1:39170` 에 띄워 강사·수강생 두 브라우저로 첫 설정 → 교안·판서 → PIN 입장 → 퀴즈 제출을 지나고, 끝나면 폴더를 지웁니다(`e2e/serve.mjs`, `E2E_PORT` 로 포트 바꾸기). 같은 폴더에서 `pnpm dev` 가 돌아도 됩니다.

- 리팩토링은 동작을 고정하는 테스트를 먼저 씁니다.
- 의존성은 정확한 버전으로 고정하고, 바꾸면 `node scripts/third-party-notices.mjs` 로 `THIRD_PARTY_NOTICES.md` 를 다시 만들어 같은 커밋에 넣습니다(테스트가 lock 과 맞는지 확인). 올라온 지 14일이 안 된 버전은 pnpm 이 고르지 않습니다(`pnpm-workspace.yaml` `minimumReleaseAge`).
- 서버·client·설치 패키지는 같은 버전 번호를 씁니다(`cli/python/tests/test_install.py` 가 확인).

## 구조

| 경로 | 내용 |
|---|---|
| `server.ts` | 커스텀 서버: Next.js + socket.io + 실습 터널·실습 프록시가 한 포트 |
| `src/server/` | 서버 도메인 모듈(과정·명단·퀴즈·자료·소통·자리·터널…) — 도메인 하나 = 파일 하나, DB 접근은 도메인 안에서만 |
| `src/app/` | 라우트·API(얇게: 입력 검증 → 도메인 함수 → 응답) |
| `src/components/`, `src/lib/course/` | 화면 컴포넌트, 과정 화면 상태(zustand) |
| `drizzle/` | SQLite 마이그레이션(앞으로만) |
| `cli/python/` | PyPI `axlab` — 실행기·수강생 client(터널·로컬 IDE 중계) |
| `cli/python-server/` | PyPI `axlab-server` — OS·아키텍처별 서버 번들 wheel |
| `docs/okf/` | 설계·운영 지식 문서([index](docs/okf/index.md)): 아키텍처, 인증·접근, 보안 통제, 운영, 결정, 알려진 제약 |
| `deploy/` | Dockerfile·compose 예시, RunPod 실습 이미지 빌드 소스 |

모듈 경계·버전·라이선스 규칙: [`docs/okf/engineering-practices.md`](docs/okf/engineering-practices.md).

## 커밋·풀 리퀘스트

- 커밋 메시지: `type(scope): 요약` + 필요하면 본문. type 은 `feat`·`fix`·`docs`·`refactor`·`test`·`build`·`chore`·`security` 등. 요약은 한국어 또는 영어.
- 작은 단위로 나누고, 동작이 바뀌면 `CHANGELOG.md` 의 `[Unreleased]` 와 관련 `docs/okf/` 문서를 같은 PR 에서 고칩니다.
- 보안에 민감한 변경(인증·권한·쿠키·터널·실습 프록시)은 PR 설명에 위협과 막는 방법을 적어 주세요.

## 라이선스

AXLAB 은 [Apache License 2.0](LICENSE) 입니다. 기여한 코드는 Apache-2.0 제5조에 따라 같은 라이선스로 제공되는 것으로 봅니다(inbound = outbound). 별도 CLA·DCO 서명은 받지 않습니다. 다른 라이선스의 코드를 가져올 때는 그 파일 맨 위에 출처·SPDX 식별자·저작권을 적고 PR 에서 알려 주세요.
