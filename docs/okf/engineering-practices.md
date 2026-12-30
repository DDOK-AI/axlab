---
type: Playbook
title: 개발 관리 규약 — 모듈화·지식·버전·코드
description: AXLP 레포의 모듈 경계, OKF 지식 갱신, 버전·릴리스, 브랜치·커밋·리뷰 규칙
tags: [axlp, conventions, versioning, git, modularity]
timestamp: 2026-11-01
---

# 모듈화

| 경계 | 규칙 |
|---|---|
| 서버 도메인 `src/server/<도메인>.ts` | 도메인 하나 = 파일 하나(courses·roster·quizzes·files·chat·ink·devices·tunnel…). 다른 도메인은 **export 된 함수로만** 부른다. DB 접근은 도메인 안에서만 |
| 전송 계층 `src/app/api/**`·`socket.ts`·`lab-proxy.ts` | 얇게: 입력 검증 → 도메인 함수 → 응답. 권한 판단은 도메인 함수가 하고 전송 계층은 재구현하지 않는다(HTTP·소켓·SSR 이 같은 규칙) |
| 공통 유틸 | `sliding-window.ts`(제한기), `errors`(도메인 오류 분류), `time.ts`(KST), `peer.ts`(IP) — 중복 구현 금지 |
| 화면 상태 `src/lib/course/store.ts` + `actions/<도메인>.ts` | 공개 상태·액션 이름은 스냅샷 테스트로 고정. 요청→토스트는 `apiAction`, 연타 방지는 `busyGuard` |
| client(Python) `cli/python/src/axlp/client/*` | 터널·로컬 프록시·IDE 어댑터·작업 폴더를 모듈로 분리. 서버와 공유하는 프로토콜 상수·문자열 모양(작업 폴더 이름·페어 주소)은 **양쪽 골든 픽스처 테스트**(`tests/fixtures/tunnel-frames.json`)로 묶는다 |
| 파일 크기 | 400줄 넘으면 분리 검토, 800줄 넘으면 분리 |

# 지식 관리 (OKF)

- 정본은 이 번들(`docs/okf/`). 기능·구조·운영이 바뀌는 작업은 **같은 브랜치에서** 해당 개념 문서를 갱신하고 `log.md` 에 한 줄.
- 결정은 `decisions.md`, 원본 디자인 이상점·새 문구는 `docs/design-notes.md`.

# 버전 관리

- **SemVer**: 1.0.0 부터 MAJOR = 호환되지 않는 변화(설정·데이터·client 규약), MINOR = 호환되는 기능, PATCH = 수정. (0.x 동안은 MINOR 가 호환성 변화도 담았다.)
- 배포 단위와 이름: PyPI `axlp`(실행기·client, 순수 Python — extras `client`·`server`·`all`)·`axlp-server`(서버 번들, OS·아키텍처별 wheel — `axlp[server]` 가 끌어옴), npm `@axlp/cli`(안내만 — v1 은 게시하지 않음, `"private": true`). 서버·client·CLI 는 **같은 버전 번호를 함께 올린다**(한 레포 한 버전 — `cli/python/tests/test_install.py` 가 확인, 올릴 파일 목록은 `operations.md` "설치 패키지 빌드").
- 호환성: 서버가 `/api/version` 으로 `{ version, protocol, minClient }` 를 알려 주고, client 는 터널 연결 시 `protocol` 을 맞춘다. 수강생 설치 스크립트는 서버 버전과 같은 client 버전을 고정 설치.
- **릴리스 체크리스트**: ① 버전을 한 번에 — `package.json`·`cli/python/pyproject.toml`·`cli/python-server/pyproject.toml`·`cli/npm/package.json`(+ lock·`/join` 고정 목록) ② 터널 규약이 바뀌었으면 `src/server/version.ts` `MIN_CLIENT_VERSION` ③ CHANGELOG `[Unreleased]` → 새 번호와 날짜 ④ `docker build -f deploy/Dockerfile .` 뒤 `/login`·HEALTHCHECK ⑤ `node scripts/third-party-notices.mjs --check`·`pnpm export:public` 유출 검사 ⑥ Mac 에서 `scripts/ci/mac-arm64.sh` → 그 wheel 을 붙여 GitHub 릴리스(태그) 만들기 → `release.yml` 승인(`operations.md` "릴리스 게시").
- 릴리스: `CHANGELOG.md`(Keep a Changelog 형식) 갱신 → 플랫폼마다 `node scripts/build-server-bundle.mjs`(기동 시험 포함) → 태그 `vX.Y.Z` → 패키지 게시(게시 전 사용자 확인). Node: 개발·Docker 22, 설치 패키지 24(engines `22.x || 24.x`, 두 버전에서 TS 스위트). DB 마이그레이션은 앞으로만, 릴리스 노트에 명시.

# 라이선스

- AXLP OSS = **Apache-2.0**(Copyright 2026 주식회사 똑똑한청년들 / DDOK Inc.). 정본은 레포 루트 `LICENSE`(원문)·`NOTICE`. 메타데이터: 루트·`cli/npm` package.json `"license": "Apache-2.0"`, `cli/python`·`cli/python-server` pyproject `license = "Apache-2.0"` + `license-files`(PEP 639 — wheel 의 `dist-info/licenses/`).
- **SPDX 머리글 정책**: 파일마다 `SPDX-License-Identifier` 를 붙이지 않는다 — 레포 전체가 한 라이선스이고 루트 `LICENSE`·`NOTICE` 와 패키지 메타데이터가 근거다. 다른 라이선스의 코드를 옮겨 올 때만 그 파일 맨 위에 출처·SPDX 식별자·저작권을 적고 `NOTICE` 에 한 줄 더한다.
- **서드파티 고지**: `THIRD_PARTY_NOTICES.md` 는 `node scripts/third-party-notices.mjs` 가 만든다(손으로 고치지 않음) — npm 배포 트리(`pnpm licenses list --prod` 중 `scripts/prod-tree.mjs` 규칙에 드는 것 — 선택 peer 로만 닿는 패키지는 뺌, Docker 이미지가 같은 규칙으로 지운 node_modules 를 담음)·Python `axlp[client]`·`axlp[server]`(uv.lock)·글꼴·pdf.js 자산, 이름·버전·라이선스·주소·원문(패키지 파일, 없으면 SPDX 표준 문구), copyleft·알 수 없음·주의 표시. 사본을 `cli/python`·`cli/python-server`(wheel)·`cli/npm`(LICENSE·NOTICE)에 둔다. 서버 번들·Docker 이미지에 담기고 앱 `/licenses` 가 보여 준다.
- **의존성을 바꾸면** 다시 만들어 같은 커밋에 넣는다. `pnpm test`(`tests/third-party-notices.test.ts` — npm 목록·사본, uv 가 있으면 Python 도)와 pytest(`cli/python/tests/test_licenses.py`)가 lock 과 어긋나면 실패. 확인만: `node scripts/third-party-notices.mjs --check`(네트워크 없음). 만들기는 Python wheel 메타데이터를 uv 캐시/PyPI 에서 읽는다(플랫폼 표식 패키지는 macOS·Linux·Windows × Python 3.11·3.14).
- 새 의존성이 **copyleft(GPL·LGPL·AGPL·MPL…)·알 수 없음**으로 표시되면 넣기 전에 검토한다(서버 번들에 GPL·AGPL 금지, MPL·LGPL 은 고치지 않고 동적으로만, 원문 고지).

# 코드 관리

- 브랜치: `main` 은 리뷰 통과분만. 작업은 계획(기능) 단위 브랜치에서, 끝나면 최종 리뷰 후 `main` 병합.
- 커밋: `type(scope): 한국어 요약` + 본문, 작은 단위.
- 리뷰: 작업마다 명세·품질 리뷰 → 수정 라운드 → 브랜치 전체 최종 리뷰(subagent-driven-development). 보안 민감 작업은 최상위 모델 리뷰.
- 테스트: 전체 스위트가 **종료 코드 0**이어야 커밋(경고·누수 타이머 포함). 리팩토링은 특성화 테스트 먼저. 사용자 흐름을 바꾸면 `pnpm e2e`(브라우저 스모크 — `operations.md` "E2E 스모크")도 통과시킨다.
- 의존성: 정확한 버전 고정, `pnpm install --frozen-lockfile` 통과, pnpm 공개 기간 검사(공급망 계획 `docs/supply-chain-security.md`).

# 공개 배포 (GitHub)

- 공개 저장소는 **릴리스만** 받는다. 개발 저장소의 기록을 그대로 올리지 않고, 릴리스 커밋에서 깨끗한 트리를 만들어 새 기록으로 올린다.
- 만들기: `pnpm export:public <빈 폴더>`(`scripts/export-public.mjs`, 기본 `--ref HEAD` — 커밋된 내용만). 순서: `git ls-tree` → `.publicignore`(gitignore 모양) 경로 빼기 → 텍스트 파일의 내부 구간 지우기 → 유출 검사 → 깨끗할 때만 쓰기.
- 내부 구간 표시: 한 줄에 표시만 — Markdown `<!-- axlp-internal:begin -->` … `<!-- axlp-internal:end -->`, YAML·셸·Dockerfile `# axlp-internal:begin` … `# axlp-internal:end`, JS·TS `// …`. 짝이 안 맞으면 실패한다. 문서 전체가 내부면 `docs/okf/internal/`·`docs/internal/`·`deploy/internal/` 에 둔다(통째로 빠짐).
- 유출 검사 규칙(걸리면 아무것도 쓰지 않고 실패): 사내망 `10.10.x.x`, 사내 GitLab·레지스트리 호스트, 사내 서버·라우터 이름, 개발 PC 홈 경로, 개인·사내 계정 이메일, PEM 개인 키·키 파일 이름, 토큰 모양(GitLab·PyPI·GitHub·OpenRouter·Anthropic·AWS). 출력은 값을 가린다. 의도한 예외는 `.publicleak-allow`(`<경로 glob> <규칙 id>  # 이유`) — 좁게, 리뷰에서 확인.
- 첫 공개는 내보낸 폴더에서 `git init` 한 새 기록. 이후 릴리스는 내보낸 트리로 공개 저장소 작업 사본을 덮어써(`.git` 제외) 릴리스 커밋 하나로 올린다. 공개 저장소에서 받은 PR 은 개발 저장소에 옮겨 적용한다.
