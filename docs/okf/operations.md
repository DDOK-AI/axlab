---
type: Playbook
title: 운영 플레이북 — 실행·설정·배포·백업
description: 한 줄 설치(강사 uvx·수강생 /join), 설치 패키지 빌드, 운영 설정 파일(axlp.yaml), 강사 PC 로컬 실행, 실습 화면 출처(LAN 포트·자기 도메인), 환경 변수, RunPod 실습 운영·이미지 digest, Docker 배포, 첫 설정, 로그·감사 기록, E2E 스모크, 백업·업그레이드·삭제 절차
tags: [axlp, operations, docker, deploy, playbook]
timestamp: 2026-11-02
---

# 한 줄 설치 (강사 PC → 수강생 PC)

정본 문구는 레포 `README.md` 의 "한 줄 설치". 요약:

| 누가 | 명령 |
|---|---|
| 강사(uv 있음) | `uvx --python ">=3.11,<3.15" "axlp[server]==1.0.0"` |
| 강사 macOS·Linux(uv 없음) | `curl -LsSf https://astral.sh/uv/install.sh \| sh && ~/.local/bin/uvx --python ">=3.11,<3.15" "axlp[server]==1.0.0"` |
| 강사 Windows(uv 없음, PowerShell) | `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 \| iex"; & "$env:USERPROFILE\.local\bin\uvx.exe" --python ">=3.11,<3.15" "axlp[server]==1.0.0"` |
| 수강생 macOS·Linux | `curl -fsSL http://<강사IP>:<포트>/join \| sh` (강사 배너에 그대로 나옴) |
| 수강생 Windows(PowerShell) | `irm http://<강사IP>:<포트>/join.ps1 \| iex` |
| 수강생 IDE 고르기 | `curl … /join \| AXLP_IDE=vscode sh` / `$env:AXLP_IDE='vscode'; irm … \| iex` (jupyter·vscode·code-server, 고정 설치 그대로) |

**평문 LAN 주의**: 기본 LAN 모드는 http 입니다. 같은 Wi-Fi 에 있는 누구나(WPA2 비밀번호를 아는 사람 포함) 강사 세션 쿠키(강사 계정 전체), 실습 쿠키(12시간 — 강사가 본 자리의 IDE·터미널), 자리 토큰(그 자리 사칭)을 엿볼 수 있고 `/join` 스크립트를 바꿔칠 수 있습니다. 믿을 수 있는(격리된) 망에서 쓰고, 민감한 수업은 리버스 프록시 뒤 https(`AXLP_PUBLIC_URL`)로 운영하세요. 서버 배너에도 한 줄로 나옵니다.

- 서버(`axlp server`, 명령 없는 `axlp` 도 server extra 가 있으면 서버): Node 런타임 = PyPI `nodejs-wheel-binaries`(고정 버전, 시스템 Node 무관), 서버 번들 = OS·아키텍처별 `axlp-server` wheel. 데이터 `~/axlp-data`(새로 만들면 0700, `AXLP_DATA_DIR`·`--data-dir`), 바인드 `0.0.0.0:3000`(`HOST`·`PORT`·`--host`·`--port`). 배너: LAN 주소·첫 설정 코드·수강생 한 줄 명령(공개 주소가 있으면 `AXLP_PUBLIC_URL`, 아니면 첫 LAN IPv4).
- 서버 지원 플랫폼: macOS 13+ arm64·x64, Linux glibc x64·arm64, Windows 10+ x64(`axlp-server` wheel 과 Node 런타임 wheel 이 함께 있는 곳 — `nodejs-wheel-binaries` 24.19.0 의 macOS wheel 이 `macosx_13_0` 뿐이라 서버 wheel 태그도 `macosx_13_0` 으로 맞췄다). 그 밖(Alpine 등 musl Linux, Windows arm64, 32비트)은 uvx 가 `axlp-server==<버전> has no wheels with a matching platform tag` 로 멈춘다 — 소스 실행(`pnpm build && pnpm start`)이나 Docker 를 쓴다. 수강생 client 는 순수 Python(Python 3.11~3.14 가 되는 곳이면 됨).
- 교육장 주소 고르기(`src/server/lan-address.ts`): 기본 경로(인터넷으로 나가는) 출발 주소(UDP connect, 패킷 없음) → 가상·터널 아닌 사설 → 그 밖, VM 브리지·VPN·컨테이너 브리지(`bridge`·`utun`·`docker`·`vEthernet`… 이름)는 맨 뒤. 고른 주소가 설정 주소·수강생 한 줄·실습 출처 호스트에 쓰이고, 배너는 모든 후보를 인터페이스 이름과 함께 보여 준다(교육생이 다른 망이면 그 주소로 바꿔 알림).
- 수강생 스크립트(`/join`·`/join.ps1`, `src/server/join-script.ts`): 서버 주소 = `AXLP_PUBLIC_URL`(올바를 때), 아니면 요청 Host 가 호스트 이름·IPv4 + 포트 모양일 때만(그 밖은 400). uv 가 없거나 `UV_MIN_VERSION` 보다 오래되면 공식 설치 프로그램(고정 버전 `UV_VERSION`)으로 사용자 폴더에 설치 → `uvx --python ">=3.11,<3.15" --constraints <고정 목록> --from "axlp[client]==<서버 버전>" axlp join <서버>`. 고정 목록은 `cli/python/uv.lock` 의 client extra(`src/server/client-constraints.json`, `node scripts/gen-client-constraints.mjs` — 어긋나면 pytest 실패). `text/plain; charset=utf-8`, `Cache-Control: no-store`.
- `AXLP_CLIENT_SPEC`(개발 전용): **교육생 PC 의 환경 변수**(서버 설정 아님 — 서버는 바꿀 수 없다). 있으면 스크립트가 PyPI 대신 이 spec 으로 client 를 설치(예 `AXLP_CLIENT_SPEC='axlp[client] @ file:///…/axlp-0.2.0-py3-none-any.whl' sh -c 'curl -fsSL http://127.0.0.1:3000/join | sh'`). 운영에서 쓰지 않는다(`security-controls.md` "한 줄 설치·공급망"). 같은 버전 번호로 wheel 을 다시 만들어 시험할 때는 새 `UV_CACHE_DIR` 을 쓴다 — uvx 는 `--refresh` 를 줘도 같은 이름의 로컬 wheel 로 만든 도구 환경을 다시 쓴다(실측).
- client 와 서버 버전이 맞지 않으면 client 가 "강사 화면의 한 줄 명령을 다시 실행하세요: curl -fsSL <서버>/join | sh …" 로 안내(같은 줄을 다시 실행하면 서버 버전의 client 가 설치된다).

## 소스에서 실행 (개발·Docker 와 같은 방식)

```bash
fnm use 22                        # 22.x 또는 24.x(package.json engines)
pnpm install
pnpm build && pnpm start          # 0.0.0.0:3000, 배너에 LAN 주소 출력
# 개발: pnpm dev (tsx watch server.ts)
```

수강생은 같은 Wi-Fi 에서 배너의 `http://<IPv4>:3000` 으로 접속. 실습 화면은 자리마다 포트 하나(기본 3100~3999, 자리가 연결돼 있고 누가 앉아 있는 동안만)로 열리므로, 방화벽은 포트가 아니라 **이 프로그램(node)** 을 허용한다.

## 설치 패키지 빌드 (게시는 사용자 확인 후)

```bash
node scripts/build-server-bundle.mjs     # Node 22·24, uv 필요
```

- Next standalone(`AXLP_STANDALONE=1`) + esbuild 로 묶은 `server.mjs` + `.next/static`·`public`·`drizzle`·`LICENSE`·`NOTICE`·`THIRD_PARTY_NOTICES.md`·`axlp.example.yaml` → `cli/python-server/src/axlp_server/bundle/`. pnpm 링크를 풀어 `node_modules` 를 평평하게(wheel 은 심볼릭 링크를 못 담음), sharp·typescript·빈 소스맵·안 쓰는 Next 기본 SVG 제외. `required-server-files.json` 의 빌드 PC 경로는 번들 기준 상대로 바꾸고(실행 때 번들 위치로 풂), 번들에 빌드 PC 경로·홈 폴더가 남으면 빌드가 멈춘다.
- 기동 시험은 번들과 상관없는 폴더(cwd = 빈 데이터 폴더)에서 돈다.
- 기동 시험: 고정 Node(`nodejs-wheel-binaries`)로 빈 데이터 폴더에서 배너(설정 코드·수강생 한 줄)·`/setup` 200·`/join`·`/api/version` 확인 — 실패하면 wheel 을 만들지 않는다.
- 결과 `dist/wheels/`: `axlp_server-<버전>-py3-none-<플랫폼>.whl`(이 PC 플랫폼만) + `axlp-<버전>-py3-none-any.whl`·`axlp-<버전>.tar.gz`.
- 플랫폼 행렬: OS별 파일은 better-sqlite3 네이티브 모듈 하나(N-API prebuild — Node 주 버전과 무관). 태그 macOS arm64 `macosx_13_0_arm64` · x64 `macosx_13_0_x86_64` · Linux glibc `manylinux_2_28_x86_64`·`manylinux_2_28_aarch64` · Windows `win_amd64`(`cli/python-server/hatch_build.py`). 각 플랫폼 러너(CI 행렬, macOS arm64 는 관리자 Mac)에서 같은 명령을 돌린다 — 기동 시험이 그 플랫폼의 Node 로 돌아야 하므로 교차 빌드는 하지 않는다. Linux 태그의 glibc 하한(2.28)은 better-sqlite3·Node 공식 바이너리 기준 **추정**이며 미검증(CI 러너는 Ubuntu 24.04 — glibc 2.39).
- **CI**(`.github/workflows/ci.yml`, 공개 저장소 GitHub Actions — 게시는 `release.yml`): `checks`(ubuntu, Node 22·24 — `pnpm install --frozen-lockfile`·tsc·lint·vitest, Node 22 에서 `third-party-notices --check`·공개 내보내기 유출 검사) + `platform` 행렬(macOS x64 `macos-15-intel`, Linux x64 `ubuntu-24.04`·arm64 `ubuntu-24.04-arm`, Windows x64 `windows-2022`): client pytest(Python 3.11·3.14, 실제 Jupyter 포함 — VS Code 실제 시험은 러너에 VS Code 가 없어 건너뜀) → `node scripts/build-server-bundle.mjs` → `node scripts/ci/install-e2e.mjs` → wheel 아티팩트(`wheels-<플랫폼>`, 14일). 액션은 커밋 SHA 고정, uv 는 수강생 스크립트와 같은 0.11.0.
- **macOS arm64** 는 CI 에 걸지 않는다(GitHub 의 arm64 러너가 모자라 잡이 자주 취소된다). 관리자의 Apple Silicon Mac 에서 `bash scripts/ci/mac-arm64.sh` 로 같은 항목을 돌린다. 공개 저장소이므로 그 Mac 을 자체 러너로 등록하지 않는다(외부 PR 의 코드가 돌 수 있다).
- 설치 시험(`scripts/ci/install-e2e.mjs`, 로컬에서도 같은 명령): 강사 한 줄 그대로 + `--find-links dist/wheels`(아직 PyPI 에 없는 이 버전) → 빈 데이터 폴더·127.0.0.1·빈 포트(20000~59999 — 기본 실습 포트 범위가 65535 를 넘지 않게) → `/api/version`·`/setup` 200·`/join`·`/join.ps1`·배너 → 수강생 한 줄(POSIX `curl … /join | sh`, Windows PowerShell 5.1 `irm … /join.ps1 | iex`)을 **uv 없는 PC 모양**(PATH 에서 uv 폴더 제외·빈 HOME·`UV_INSTALL_DIR`=임시)으로: 스크립트가 고정 uv 를 설치 → `AXLP_CLIENT_SPEC` 로 로컬 axlp wheel → 자리 등록·페어 주소·`client.json`·터널 연결("강사 서버와 실습 연결이 됐어요." 줄)까지. 브라우저 로그인·착석(페어링 완료)은 대화형이라 하지 않는다. `--keep-uv` 면 PATH 의 uv 를 쓴다, `AXLP_E2E_VERBOSE=1` 이면 성공해도 출력 전부.
- 의존성을 바꾸면(`pnpm install`·`uv lock`) `node scripts/third-party-notices.mjs` 로 `THIRD_PARTY_NOTICES.md`(+ `cli/python`·`cli/python-server`·`cli/npm` 사본)를 다시 만들어 함께 커밋한다 — `pnpm test`·pytest 가 lock 과 맞는지 확인한다(`engineering-practices.md` "라이선스").
- 버전을 올릴 때: `package.json`·`cli/python/pyproject.toml`(+ server extra 의 `axlp-server==`)·`cli/python/src/axlp/__init__.py`·`cli/python-server/pyproject.toml`·`cli/python-server/src/axlp_server/__init__.py`·`cli/npm/package.json`·`CHANGELOG.md` 를 함께(`cli/python/tests/test_install.py` 가 확인). Node 런타임 버전은 server extra 의 `nodejs-wheel-binaries==` 한 곳(빌드 스크립트가 읽음).

## 릴리스 게시

1. Apple Silicon Mac 에 공개 저장소의 그 커밋을 받아 `bash scripts/ci/mac-arm64.sh` 를 돌린다. 통과하면 `dist/wheels/axlp_server-X.Y.Z-py3-none-macosx_13_0_arm64.whl` 이 생긴다.
2. `gh release create vX.Y.Z <그 wheel> --target <커밋> --title vX.Y.Z --notes-file <변경 내용>` — wheel 을 먼저 붙인 뒤 태그가 생긴다. 태그만 따로 올리면 arm64 wheel 이 없어 게시가 멈춘다.
3. 태그가 생기면 `.github/workflows/release.yml` 이 `ci.yml` 전체를 다시 돌린다. 환경 `pypi` 에서 승인하면 네 플랫폼의 `axlp-server` wheel 과 `axlp` wheel·sdist 를 모으고, arm64 wheel 이 CI 의 macOS x64 빌드와 같은 코드인지 대조한 뒤(`scripts/ci/check-mac-wheel.py`) PyPI 에 올린다. 저장하는 토큰은 없다.

처음 한 번(저장소 관리자·PyPI 소유자):
1. GitHub 저장소 Settings → Environments 에 `pypi` 를 만들고 승인자(Required reviewers)와 태그 규칙 `v*` 를 넣는다. Rules 에서 태그 `v*` 를 관리자만 만들 수 있게 한다.
2. PyPI 의 `axlp`·`axlp-server` 두 프로젝트 → Publishing 에 GitHub 게시자를 더한다: 소유자 `DDOK-AI`, 저장소 `axlp`, 워크플로 `release.yml`, 환경 `pypi`.
3. Settings → Security 에서 Private vulnerability reporting 을 켠다(SECURITY.md 가 안내하는 신고 길).

게시한 버전은 같은 번호로 다시 올릴 수 없다. 문제가 있으면 PyPI 에서 yank 하고 다음 PATCH 를 낸다.

# 실습 화면 출처 (설치자)

교육생 노트북 출력은 임의 스크립트라서, 실습 화면은 **LMS 와 다른 출처**에서만, 그리고 **자리마다 다른 출처**로 연다(같은 출처면 강사가 열었을 때 강사 권한으로 LMS API 를 부를 수 있다 — `security-controls.md`). 방식은 둘이다.

## LAN 포트 방식 (기본 — 아무 설정 없음)

- 자리마다 `http://<LMS 를 연 호스트>:<포트>` — 포트는 `AXLP_LAB_PORT_RANGE`(기본 `PORT+100`~`PORT+999`, 예 3100-3999)에서 자리가 연결돼 있고 누가 앉아 있는 동안만 연다(떨어진 뒤 60초 유지).
- 강사 PC 방화벽은 **포트가 아니라 프로그램을 허용**한다(macOS "들어오는 연결 허용", Windows Defender "앱 허용" — 처음 실행 때 묻는 창에서 허용). 포트 범위를 일일이 열 필요 없다.
- 교육생 PC 는 아무 것도 열지 않는다 — client 는 바깥으로만 연결한다.
- 수업 인원에 맞게 범위를 줄여도 된다(예 `AXLP_LAB_PORT_RANGE=3100-3199` — 자리 100개). 범위가 PORT 를 포함하거나 형식이 틀리면 시작하지 않는다.
- 한 포트는 한 자리 몫이다: 자리가 놓은 포트는 **12시간** 동안 다른 자리에 주지 않는다(브라우저에 남은 그 출처의 쿠키·서비스 워커가 다른 자리로 넘어가지 않게 — 포트 장부 DB `lab_ports`, 재시작해도 유지). 그래서 범위는 "하루에 이 서버에 앉는 서로 다른 PC 수"보다 넉넉해야 한다. 모자라면 그 자리는 실습 화면이 열리지 않고 서버 로그에 `실습 포트가 모자라요` — 범위를 넓히면 된다.

## 자기 도메인 방식 (`AXLP_LAB_DOMAIN`)

공개 주소(프록시 뒤)로 운영하면 LAN 포트는 닿지 않으므로 실습 전용 하위 도메인을 쓴다. 자리마다 `https://<labId>.<AXLP_LAB_DOMAIN>`.

1. **같은 등록 도메인**에 둔다: LMS `lms.example.com`, 실습 `lab.example.com` → 자리 `<labId>.lab.example.com`. 다른 등록 도메인(예 `example-lab.net`)은 실습 쿠키(SameSite=Lax)가 LMS iframe 안에서 실리지 않아 지원하지 않는다. LMS 주소가 실습 도메인 아래면 시작 오류.
2. DNS: `*.lab.example.com` 와일드카드 레코드 → 프록시.
3. 인증서: `*.lab.example.com` 와일드카드(보통 DNS-01 인증 — 프록시에 DNS 공급자 API 키).
4. 리버스 프록시: `lms.example.com` 과 `*.lab.example.com` 을 **같은 AXLP 서버 포트**로, **Host 를 그대로**, WebSocket 업그레이드 포함해서 넘긴다. 서버가 Host 로 자리를 가른다.
5. `.env`: `AXLP_PUBLIC_URL=https://lms.example.com`, `AXLP_TRUST_PROXY=true`, `AXLP_TRUST_PROXY_HEADER=cf-connecting-ip`(Cloudflare 가 맨 앞일 때) 또는 `x-forwarded-for`(그 밖의 프록시), `AXLP_LAB_DOMAIN=lab.example.com`. 하나라도 빠지면 시작 배너에 `[경고]`. 프록시에는 본문 상한도 건다(nginx `client_max_body_size`, 업로드 상한 `AXLP_MAX_UPLOAD_MB` 이상).
6. https 면 LMS 로그인 쿠키가 `__Host-` 이름이 된다 — 실습 하위 도메인이 덮지 못한다.

Caddy 예(와일드카드 인증서는 DNS 공급자 모듈이 든 Caddy 빌드 필요 — `caddy-dns/<공급자>`):

```caddyfile
lms.example.com, *.lab.example.com {
	tls {
		dns cloudflare {env.CF_API_TOKEN}
	}
	reverse_proxy 127.0.0.1:3000   # Host·WebSocket 은 기본으로 그대로 넘긴다
}
```

Traefik v3 동적 설정 예:

```yaml
http:
  routers:
    axlp:
      rule: "Host(`lms.example.com`) || HostRegexp(`^[a-z0-9-]+\\.lab\\.example\\.com$`)"
      entryPoints: [websecure]
      service: axlp
      tls:
        certResolver: le            # DNS-01 리졸버
        domains: [ { main: "lms.example.com" }, { main: "lab.example.com", sans: ["*.lab.example.com"] } ]
  services:
    axlp:
      loadBalancer:
        passHostHeader: true        # 기본값 — Host 를 바꾸면 자리를 못 가른다
        servers: [ { url: "http://127.0.0.1:3000" } ]
```

프록시의 **응답 머리글 한도**: 쿠키 정리 화면(431)·쿠키 던지기 정리 줄은 Set-Cookie 를 12KB 까지 붙인다. https 에서는 실습 하위 도메인(교육생 노트북 스크립트)이 LMS 상위 도메인에 쿠키를 던져 **강사 응답마다** 이 정리 줄(최대 12KB)을 붙이게 만들 수 있다 — 응답 머리글 버퍼가 그보다 작은 프록시는 502 를 낸다. Caddy·Traefik 은 기본으로 충분하다(추정 — 실제 프록시로 미검증). nginx 는 기본 `proxy_buffer_size` 가 4–8KB 라 `proxy_buffer_size 16k;`(필요하면 `proxy_buffers`·`proxy_busy_buffers_size` 도) 로 늘린다 — **실제 nginx 로는 시험하지 않은** 권고다.

## Docker 에서

- 이미지(`deploy/Dockerfile`)는 운영 의존성만 담는다: `prod-deps` 단계에서 `pnpm prune --prod` 뒤 `node scripts/prod-tree.mjs --prune`(선택 peer 로만 닿는 패키지 — next → @playwright/test 등 — 도 지움, `THIRD_PARTY_NOTICES.md` npm 목록과 같은 규칙). 확인: `docker build -f deploy/Dockerfile .` 뒤 `/login`(첫 실행은 `/setup` 으로 보냄)·HEALTHCHECK healthy.
- **자기 도메인 방식**이 Docker 에 맞다 — 포트 하나(`PORT`)만 내보내면 된다.
- **LAN 포트 방식**은 실습 포트 범위도 **같은 번호로** 내보내야 한다(브라우저가 컨테이너 안 포트 번호 그대로 연다 — `3000:3000`, `3100-3199:3100-3199`). 서버 포트도 바깥·안 번호가 같아야 한다(실습 화면의 frame-ancestors 가 `http://<호스트>:<PORT>`). 대가: Docker 는 내보낸 포트마다 규칙(기본은 docker-proxy 프로세스까지)을 만들어 범위가 크면 시작이 느리고 메모리를 먹는다 → 범위를 수업 인원으로 줄인다. Linux 는 `network_mode: host` 가 더 단순하다(포트 내보내기 없음). 예시는 `deploy/compose.yml` 주석.
- Docker(브리지 네트워크)에서는 시작 배너의 접속 주소가 **컨테이너 IP**(예 172.x)다 — 교육생에게는 **호스트 PC 의 LAN IP**(`http://<호스트 LAN IP>:<PORT>`)를 알려 준다. 실습 칸의 client 실행 안내는 브라우저가 연 주소를 쓰므로 호스트 IP 로 열면 맞게 나온다. client 에 알려 주는 실습 출처 호스트도 맞추려면 `AXLP_PUBLIC_URL=http://<호스트 LAN IP>:<PORT>` 를 둔다(LAN 방식에서 그 호스트를 쓴다 — `server.ts` advertiseHost).

# 운영 설정 파일 (`axlp.yaml`, 예시는 `axlp.example.yaml`)

`AXLP_DATA_DIR/axlp.yaml`(경로 바꾸기: `AXLP_CONFIG`). 처음 실행 때 없으면 **모든 항목이 주석 처리된 예시를 0600 으로 만든다** — 그대로 두면 아무 효과가 없다. 값을 바꾸면 서버를 다시 시작해야 반영된다(`src/server/config.ts`).

| 항목 | 의미 |
|---|---|
| `operator.name`·`contact_email`(필수 둘)·`contact_phone` | 운영 주체·문의처 — 로그인·첫 설정 화면 바닥글 |
| `operator.privacy_officer.name`·`email` | 개인정보 보호책임자 — 바닥글 |
| `legal.terms_url`·`privacy_url` | 약관·처리방침 주소(http/https). 두면 **스스로 계정을 만드는 화면**(첫 설정·강사 가입·외부 로그인 첫 로그인)에 동의 칸이 생기고 서버가 강제한다 |
| `legal.version` | 약관·방침 판 — 동의 기록에 함께 남는다 |
| `legal.min_age` | 최소 나이(1~120 정수, 기본 없음) — 스스로 계정을 만드는 화면에만 "만 N세 이상입니다" 확인 칸. 명단 계정·PIN 입장은 대상이 아니다(만 14세 미만 수강생의 법정대리인 동의는 운영자가 받는다) |
| `legal.retention_note` | 보관 안내 한 줄 — 바닥글 |
| `notice` | 로그인 카드 아래 공지(1000자까지, 줄바꿈 유지) |
| `server.public_url`·`trust_proxy`·`lab_domain`·`lab_port_range`·`max_upload_mb` | 아래 환경 변수 `AXLP_PUBLIC_URL`·`AXLP_TRUST_PROXY`·`AXLP_LAB_DOMAIN`·`AXLP_LAB_PORT_RANGE`·`AXLP_MAX_UPLOAD_MB` 와 같은 설정 |
| `auth.allow_signup`·`oidc_providers` | `AXLP_ALLOW_SIGNUP`·`AXLP_OIDC_PROVIDERS`(칸 이름은 `docs/oss-external-login.md` 의 JSON 과 같음, YAML 목록으로) |
| `audit.retention_days` | 감사 기록 보관 일수(1~36500, 기본 365) — 지난 기록은 서버가 주기적으로 지운다(아래 "로그·감사 기록") |

- **환경 변수가 이긴다**: 같은 설정이 환경 변수에도 있으면(빈 값 아님) YAML 값을 쓰지 않고 배너에 `· axlp.yaml 의 <항목> 은 환경 변수 <이름> 가 있어 쓰지 않아요`. 서버는 YAML 값을 비어 있는 환경 변수에 채워 넣으므로 그 뒤 동작·경고는 환경 변수와 똑같다.
- 이 파일에 두지 않는 것: `HOST`·`PORT`(설치 패키지 실행기가 늘 넘김 — `axlp server --port`), `AXLP_DATA_DIR`(파일 위치를 정하므로), `AXLP_SECRET`, `AXLP_SETUP_CODE`, `LAB_IFRAME_URL*`.
- 형식이 틀리면 시작하지 않는다: `[오류] 설정 파일(<경로>)을 읽지 못했어요:` 아래에 문제마다 한 줄(`legal.min_age: 1~120 사이의 정수여야 해요`, `opertor: 알 수 없는 항목이에요 — 오타인지…`, YAML 문법 오류는 줄·칸). 모르는 항목은 오타로 보고 거부한다. `AXLP_CONFIG` 로 지정한 파일이 없어도 오류.
- 외부 로그인 `clientSecret` 을 넣었는데 파일을 다른 사용자가 읽을 수 있으면(권한 `0o077` 비트) `[경고] … chmod 600 …`.
- YAML 은 CORE 스키마(문자열·수·true/false·null)로만 읽는다 — 날짜·임의 타입 태그 없음(`js-yaml` 4.3.2).
- 가입 동의·나이의 동작과 책임 범위는 `auth-and-access.md` "가입 동의", 저장 항목은 `docs/privacy-data-inventory.md`, 처리방침 초안은 `docs/privacy-notice-template.md`.

# 환경 변수 (`.env`, 예시는 `.env.example`)

`axlp.yaml` 과 겹치는 설정은 환경 변수가 이긴다(위).

| 변수 | 의미 |
|---|---|
| `HOST`, `PORT` | 바인드 주소·포트 (기본 0.0.0.0·3000) |
| `AXLP_DATA_DIR` | 데이터 폴더 (기본 ./data) |
| `AXLP_CONFIG` | 운영 설정 파일 경로 (기본 `AXLP_DATA_DIR/axlp.yaml`, 지정했는데 없으면 시작 오류) |
| `AXLP_SECRET` | 세션 서명 키 (없으면 데이터 폴더에 생성) |
| `AXLP_PUBLIC_URL` | 공개 주소(https 면 Secure 쿠키·소켓 출처 허용) |
| `AXLP_TRUST_PROXY` | 프록시(Cloudflare) 뒤면 true |
| `AXLP_TRUST_PROXY_HEADER` | `AXLP_TRUST_PROXY=true` 일 때 믿을 IP 헤더 — `cf-connecting-ip`(Cloudflare 만) 또는 `x-forwarded-for`(맨 오른쪽 값). 비우면 예전 순서(cf-connecting-ip → x-forwarded-for)이고 시작 때 경고 — Cloudflare 가 아닌 프록시 뒤에서는 `cf-connecting-ip` 위조로 IP 별 로그인·입장 제한을 피할 수 있다 |
| `AXLP_ALLOW_SIGNUP` | `true` 일 때만 강사 이메일 가입(`/signup`)을 연다(기본 닫힘). 첫 강사는 늘 첫 설정(`/setup`)으로 만든다 |
| `AXLP_OIDC_PROVIDERS` | 외부 로그인 공급자 JSON (`docs/oss-external-login.md`) |
| `AXLP_MAX_UPLOAD_MB` | 업로드 상한 (기본 200) |
| `AXLP_UPLOAD_QUOTA_MB` | 학습자 한 사람의 과정별 업로드 합계 상한 (기본 500) |
| `AXLP_COURSE_QUOTA_MB` | 과정 전체 업로드 합계 상한 (기본 5120, 강사·보조강사 업로드 포함) |
| `AXLP_LOG_LEVEL`·`AXLP_LOG_MAX_BYTES`·`AXLP_LOG_FILES` | 서버 로그 수준(`debug|info|warn|error`, 기본 info)·회전 크기(기본 10MB)·남길 회전본 수(기본 5) |
| `AXLP_S3_ALLOW_PRIVATE` | **시험·개발 전용.** 정확히 `true` 일 때만 RunPod S3 보존 주소의 SSRF 검사(공개 https 만·내부/사설 주소 거부·검사한 주소로 연결 고정)를 끈다 — 운영에서는 켜지 않는다(S3 주소는 어차피 RunPod 파드가 닿는 공개 주소여야 한다) |
| `AXLP_RUNPOD_API` | RunPod REST v2 주소(기본 공식 `https://api.runpod.io/v2` — 시험용 가짜 서버). 키는 늘 `Authorization: Bearer` 머리글로만 |
| `AXLP_OPENROUTER_API` | OpenRouter 관리 API 주소(기본 공식 주소 — 시험용 가짜 서버·사설 프록시) |
| `LAB_IFRAME_URL*` | 실습 칸 iframe 주소 템플릿 |
| `AXLP_LAB_DOMAIN` | 공개 운영의 실습 도메인(예 `lab.example.com` → 자리마다 `https://<labId>.lab.example.com`). 와일드카드 DNS·인증서 `*.lab.example.com` 이 이 서버 포트로 와야 한다. 비우면 LAN 포트 방식. LMS 주소가 이 도메인 아래면 시작 오류. LMS 와 **같은 사이트**(같은 등록 도메인)로 둔다 — 다른 등록 도메인은 SameSite=None; Partitioned 가 필요해 지원하지 않는다 |
| `AXLP_LAB_PORT_RANGE` | LAN 실습 포트 범위 `시작-끝`(기본 PORT+100~PORT+999). 형식이 틀리거나 PORT 를 포함하면 시작 오류 |

프록시 뒤인데 `AXLP_PUBLIC_URL`/`AXLP_TRUST_PROXY` 가 빠지면 시작 시 `[경고]` 가 나온다(채팅 연결 거부·반 전체 입장 제한 위험). `AXLP_TRUST_PROXY=true` 인데 `AXLP_TRUST_PROXY_HEADER` 가 비어도 경고한다(IP 위조 위험).
`AXLP_PUBLIC_URL` 이 https 인데 `AXLP_LAB_DOMAIN` 이 없으면(프록시 뒤에서 LAN 포트는 닿지 않음), `AXLP_LAB_DOMAIN` 만 있고 공개 주소가 없으면 `[경고]`.
https 공개 주소에서는 로그인 쿠키 이름이 `__Host-better-auth.*` 로 바뀐다(이전 `__Secure-better-auth.*` 쿠키로는 로그인이 유지되지 않음 — 배포 뒤 한 번 다시 로그인).
요청 머리글은 64KB 까지 받는다. Cookie 가 16KB 를 넘으면 LMS 가 "쿠키 정리" 화면(431)을 보여 주고 LMS 것이 아닌 쿠키를 지운 뒤 다시 연다.
서버 버전 확인: `GET /api/version` → `{version, protocol, minClient}`(인증 없음, 60초 캐시).
Host 를 바꿔 넘기는 프록시 뒤에서는 `AXLP_PUBLIC_URL` 을 꼭 지정한다 — 없으면 브라우저의 모든 상태 변경 요청(Origin 검사)이 403 이 된다.

# Docker

- 이미지: `deploy/Dockerfile`(베이스 `node:22-alpine` 을 버전 태그 + digest 로 고정, 비루트 실행, `TZ=Asia/Seoul`(로그 시각용 — 앱 시각은 늘 KST), `drizzle/` 포함, `/app/data` 볼륨). 미리 만든 공개 이미지는 아직 없다 — 설치자가 직접 빌드한다.
- 예시: `deploy/compose.yml`(교육장 LAN — 서버 포트 3000 과 실습 포트 3100-3199 를 같은 번호로 내보내고 `AXLP_LAB_PORT_RANGE` 를 같은 값으로, 데이터는 볼륨 `axlp-data`). 레포 루트에서 `docker compose -f deploy/compose.yml up -d --build`, 첫 설정 코드는 `docker compose -f deploy/compose.yml logs axlp`.
- 설정은 레포 루트 `.env`(compose 의 `env_file`, 없어도 됨)와 볼륨 안 `axlp.yaml`. 프록시 뒤 공개 운영은 포트 하나 + `AXLP_PUBLIC_URL`·`AXLP_TRUST_PROXY`·`AXLP_LAB_DOMAIN`(위 "실습 화면 출처").
- 베이스 이미지 갱신: `docker buildx imagetools inspect node:22-alpine` 의 `NODE_VERSION`·Digest 로 세 `FROM` 을 함께 바꾼다(올라온 지 14일 지난 것).


# RunPod 실습 운영

사용 안내(준비물·보존 3방식·비용 안전장치·예약)는 `docs/wiki/RunPod-실습.md`. 여기는 운영자가 알아야 할 것.

- **켜는 순서**: 관리 키 탭에 RunPod 키 저장 → 학습 도구 → 실습 환경에서 이미지·GPU·보존 방식 저장 → 실습 방식 RunPod → 자리 화면 `실습 시작`(또는 `모두 시작`·예약). 키·설정 없이 방식을 바꾸면 거절('RunPod 으로 바꾸려면 먼저 …').
- **파드 이름** `axlp-<서버 id>-<행 id>`, 볼륨 이름 `axlp-<서버 id>-vol-<과정·교육생 id 해시 12>`(사람 이름 없음). 서버 id 는 데이터 폴더 `runpod-server-id`(처음 실행 때 생성) — 같은 RunPod 계정을 여러 AXLP 서버가 써도 서로의 파드를 고아로 지우지 않는다. **데이터 폴더를 복사해 두 서버를 같은 키로 띄우지 않는다**(같은 서버 id 라 서로의 파드를 고아로 본다).
- **정리기**(`reaper.ts`): 30초마다 유휴·최대 수명·삭제 재시도·예약, 시작할 때와 10분마다 RunPod 목록과 DB 맞추기(고아 파드 삭제·강사 알림). RunPod 호출이 실패하면 행을 그대로 두고 다음 주기에 다시 — 파드를 잃지 않는다. 서버가 꺼져 있는 동안은 아무것도 돌지 않으니 수업 뒤 `모두 종료`.
- **활동 폴링**(`activity.ts`): 1분마다 Jupyter `GET /api/status`(`last_activity`) · code-server `GET /healthz`(`lastHeartbeat`, 0 = 탭 없음) — 5초 시간 제한·동시 8. 폴링 자체는 활동을 갱신하지 않는다(실파드 확인). 응답 없음은 활동 없음.
- **준비 감시**: 파드 웹 서버가 10초 넘게 떨어진 두 번의 정상 응답을 주면 준비(`runpod_pods.ready_at`). 배포 뒤 CPU 6분·GPU 15분 안에 준비되지 않으면 끄고 한 번 다시 연다(감사 `runpod.pod_not_ready` 등, 두 파드 id 로그).
- **호출 한도**: RunPod 는 계정마다 분당 180회·시간당 7,200회까지 받는다(2026-12-29 응답 머리글). 넘으면 `Retry-After` 만큼(15초까지) 기다려 두 번 다시 하고, 그래도 안 되면 연결 오류로 본다. GPU 종류를 많이 고르고 `모두 시작`을 하면 재고 순회가 호출을 많이 쓴다.
- **비용 확인**: 자리 화면 누적 추정은 시간당 가격 × 켜진 시간 — 디스크·볼륨 저장 요금은 들어 있지 않다. 실제 청구는 RunPod 콘솔 Billing.
- **볼륨 정리**: 교육생 볼륨은 자리 탭 `실습 볼륨`(볼륨이 있으면 보존 방식·실습 방식과 상관없이 보임 — 과정에서 빠진 교육생 표시, 한 명·모두 지우기) 또는 과정 설정 `교육생 볼륨 모두 지우기`(API `DELETE /api/courses/<id>/runpod/volumes {userId}|{all:true}|{volumeId}`, 강사만, 켜진 파드가 있는 교육생은 `in_use`, 만든 지 5분이 안 돼 RunPod 가 거절한 것은 `too_new` 로 건너뜀)로 지운다. 과정을 지우거나 데이터 폴더를 버리기 전에 먼저 지운다.
- **기록에 없는 볼륨**: 맞추기(시작·10분마다)가 `GET /v2/network-volumes` 에서 이 서버 이름(`axlp-<서버 id>-vol-`)인데 DB 가 모르는 볼륨을 찾으면, 이름으로 주인(과정·교육생)을 짐작해 붙이거나(볼륨 만들기 응답을 못 받은 경우) `runpod_orphan_volumes` 에 적는다 — **저절로 지우지 않는다**. 과정을 짐작한 것은 그 과정 `실습 볼륨`에, 모두 서버 관리자 `/admin/audit` 위 '기록에 없는 RunPod 볼륨'에 보이고 지울 수 있다(`GET/DELETE /api/admin/runpod/volumes`).
- **알림**: 과정에서 빠진 교육생 볼륨·기록 없는 볼륨이 있으면 강사 알림 `volume_orphan` + 감사 `runpod.volume_orphan_notice`(과정마다 하루 한 번, 과정을 모르면 서버 감사), 서버 시작 때 콘솔 경고 한 줄. 정리기가 파드를 끄지 못하면 `stop_failed` 알림 + 감사 `runpod.stop_failed`(10분에 한 번), 켜진 파드가 있는데 RunPod 키가 없거나 풀 수 없으면(데이터 폴더 비밀·`AXLP_SECRET` 이 바뀜) 시작·맞추기 때 로그·`key_problem` 알림·감사 `runpod.key_problem`, 자리 탭 경고 띠 — 같은 계정 키를 다시 저장한다.
- **교육생 PC 로 되돌릴 때**: 켜진 파드가 있으면 확인 창이 함께 모두 정지할지 묻는다. 그 뒤에도 남은 파드·볼륨은 자리 탭 위 띠(요약·`모두 정지`·실습 볼륨)로 보인다.
- **수동 정리**(서버를 잃었을 때): RunPod 콘솔(또는 REST `GET https://api.runpod.io/v2/pods`·`GET /v2/network-volumes`)에서 이름이 `axlp-` 로 시작하는 파드·볼륨을 지운다.
- **실파드 확인 절차와 기록**: `docs/runpod-manual-e2e.md`.

## 이미지 digest (태그 `261108`, 2026-11-08 게시 — 통합 `lab` 2종, `docker buildx imagetools inspect` 로 확인)

태그는 코드에 고정(`src/lib/runpod.ts` `RUNPOD_IMAGE_TAG`). 아래 digest 와 다르면 누군가 태그를 다시 올린 것이다 — 새 태그를 쓰려면 이 표와 상수를 함께 바꾼다.

| 이미지 | digest(단일 매니페스트, linux/amd64) |
|---|---|
| `baem1n/lms-runpod-cpu-lab:261108` | `sha256:4ee5e59bb930a38fbf09638e3aa58f3cff8071403fd0e3f038c1a119550338a9` |
| `baem1n/lms-runpod-gpu-lab:261108` | `sha256:d87d594dee5f5729ea5bfe13921878ec8d459fb8e25891196f3d9db7a4a671f4` |

`261108` = `261102b` 의 `codeserver` 이미지 위에 Jupyter 설정·커널(`Python 3 (AXLP)`)·시작 래퍼(`lab/lab-start.sh` — Jupyter 8888 과 code-server 8080 을 함께 띄우고, 종료 신호를 둘에 전달)를 얹은 것. AI 도구는 담지 않는다. 빌드 소스: `deploy/runpod-images/`(주석만 다듬은 같은 소스), 게시 전 `scan-secrets.sh` 통과(2026-11-08). 포트는 `8888/http,8080/http` 로 연다.

### 이전 이미지 (코드에서는 더 쓰지 않음 — Docker Hub 에는 남아 있음)

태그 `261102b`, 2026-11-02 게시 — 이전 `jupyter`·`codeserver` 4종(`codeserver-ai` 2종은 2026-11-08 에 목록에서 뺐고 CPU 는 Docker Hub 에서 비공개로 바꿨다).

태그는 코드에 고정(`src/lib/runpod.ts` `RUNPOD_IMAGE_TAG`). 아래 digest 와 다르면 누군가 태그를 다시 올린 것이다 — 새 태그를 쓰려면 이 표와 상수를 함께 바꾼다.

| 이미지 | 인덱스 digest | linux/amd64 매니페스트 |
|---|---|---|
| `baem1n/lms-runpod-cpu-jupyter:261102b` | `sha256:f75e0dbee9247c36a28acd98a997e0abd2cd37c3e13ed17d8988c19f30117d73` | `sha256:ab07e1754f9185762013783651dc387aa3b79d44d78b8e61af3c89accc7a4705` |
| `baem1n/lms-runpod-cpu-codeserver:261102b` | `sha256:6a6b7d719c8612d8b7f0927b1d1ab12546dd8143b4373483d8c97d00e89b9550` | `sha256:4eaad14651122eeb622e6bb8f47e8a45c87ea6e58f98fa7fe584534f9e2ea1ff` |
| `baem1n/lms-runpod-gpu-jupyter:261102b` | `sha256:5e68acbf7c747a7b7392ab8fcd75db368152979145a571f604920f0206337b26` | `sha256:a9b443a4e88399bd6014e02e63b884a1bf0cdec2831ea75bf669ded24d498d2c` |
| `baem1n/lms-runpod-gpu-codeserver:261102b` | `sha256:fb19accbd75b7e8fc16e7510e3f69acd087ee9c9addf3f77c77d5887256225d3` | `sha256:9cfef1b7c4aa4a7648d872d14d3ced30671743bb326297bae6fbf4f3bb0a38c6` |

(인덱스마다 매니페스트가 둘 — linux/amd64 이미지 하나와 `unknown/unknown` 빌드 증명(attestation) 하나.)

`261102b` 는 `261102` 에서 Jupyter 이미지만 바꾼 판이다 — JupyterLab 설정 기본값(`/opt/venv/share/jupyter/lab/settings/overrides.json`)으로 처음 열 때 뜨던 "official Jupyter news" 알림을 끄고(`fetchNews: "false"`·`checkForUpdates: false`), 커널 표시 이름을 `Python 3 (AXLP)` 로 바꿨다(커널 id `python3` 그대로). code-server 4종의 linux/amd64 매니페스트는 `261102` 와 같다. `261102` 는 `261026` 에서 code-server 이미지에 남아 있던 빌드 때의 기본 설정 파일(`~/.config/code-server/config.yaml`, 무작위 password)을 뺀 판이다 — 어느 레이어에도 없고, 이미지 점검(`scan-secrets.sh`)이 code-server 설정의 `password:` 줄을 실패로 본다(AI 확장 2종은 `261026` 과 같은 버전으로 고정). 이전 태그 `261102`·`261026` digest 는 git 기록에 있다.

# 첫 설정

강사 계정이 하나도 없으면 서버가 설정 코드를 만들어 시작 배너에 출력한다 → `/setup` 에서 이름·이메일·비밀번호·설정 코드를 넣으면 그 계정이 강사가 된다. **코드는 어디서 열든 늘 필요하다**(2026-11-08 전에는 서버 PC 의 localhost 가 생략이었으나 Host·Origin 위조로 공개 서버가 뚫려 제거 — `security-controls.md`). 배너가 `http://localhost:<포트>/setup#code=<코드>` 링크를 알려 주고, 그 링크로 열면 설정 화면이 코드 칸을 채운다(`#` 뒤는 서버로 가지 않음). 남는 위험: 여러 사람이 쓰는 PC 에서 다른 로컬 사용자가 배너를 보면 먼저 설정할 수 있다. `axlp.yaml` 에 약관·처리방침·최소 나이가 있으면 그 동의도 받는다 — 공개 운영이면 첫 설정 **전에** `axlp.yaml` 을 채우고 다시 시작한다(첫 실행이 만든 예시를 고치면 된다).

# 로그·감사 기록

- **서버 로그** `AXLP_DATA_DIR/logs/axlp.log`(`src/server/log.ts`): 한 줄 = JSON(`ts`·`level`·`msg`·필드), 크기 상한에서 회전(`axlp.log.1`…, 기본 10MB × 5). 파일 쓰기는 비동기 이어 쓰기 스트림 하나(줄마다 동기 I/O 없음 — 크기는 쓴 바이트로 세고, 회전은 스트림을 닫은 뒤), 종료 때 남은 줄을 다 쓰고 끝낸다(`flushLog`). 접근 로그는 요청마다 한 줄(요청 id·메서드·경로 — 쿼리 없음·상태·ms·접속 IP, `/_next/` 정적 파일은 debug), 응답 머리글 `x-request-id` 와 같은 id. 가림은 키 이름 낱말 규칙(`password`·`secret`·`token`·`cookie`·`pin`·`…Key`·`…Code` 등)과 값 모양(설정 코드·`sk-…`·Bearer·긴 hex) 두 겹 — `security-controls.md` "로그 가림". 시작 배너·`[경고]`·`[오류]` 는 사람용 표준 출력 그대로(파일에 남지 않음). 로거는 던지지 않는다(디스크 오류에도 요청은 계속).
- **감사 기록** DB `audit_events`(`src/server/audit.ts`): 쓰기 전용(앱에 고치기·지우기 없음), `audit.retention_days`(기본 365일)가 지난 것만 서버가 지움(`startAuditPruning`). 보는 곳: 과정 설정 "감사 기록"(강사, CSV — BOM·수식 주입 방지·20,000줄), `/admin/audit`(서버 관리자 = 첫 설정 강사 `users.is_owner`), 학습 화면 "내 실습 칸을 연 기록"(교육생 자신 — `GET /api/me/lab-opens`). 기록하는 일·가림은 `auth-and-access.md` "감사 기록".
- **교육생 PC client 로그** `~/axlp/.logs/client.log`(2MB × 3, 0600). 문제 해결 때 교육생에게 이 파일을 받는다(자리 토큰·`.env` 값은 이미 가려져 있음).
- 개인정보 관점의 보관·열람 범위: `docs/privacy-data-inventory.md`.

# E2E 스모크 (`pnpm e2e`)

- Playwright(`@playwright/test` 고정 버전, 헤드리스 Chromium 하나) — `playwright.config.ts`, `e2e/smoke.spec.ts`. 처음 한 번 `pnpm exec playwright install chromium`(CI 는 `--with-deps --only-shell`).
- `e2e/serve.mjs` 가 빈 임시 데이터 폴더(`AXLP_` 환경 변수는 비움)로 `next build`(빌드 폴더 `.next/e2e` — `AXLP_NEXT_DIST_DIR`, 같은 폴더에서 도는 `pnpm dev` 의 `.next` 와 잠금이 겹치지 않음) 뒤 운영 모드 서버를 `127.0.0.1:39170`(`E2E_PORT`)에 띄우고, 끝나면 서버를 끄고 폴더를 지운다. `E2E_DEV=1` 은 개발 모드(디버깅용 — 처음 여는 화면을 컴파일하며 다시 불러와 입력이 사라질 수 있어 결정적이지 않음).
- 흐름: 첫 설정(고정 코드 `AXLP_SETUP_CODE=E2E-SMOKE-CODE` + 조각 링크 `/setup#code=…` 로 칸이 채워짐) → 과정 만들기 → PIN·입장 비밀번호 → PDF 교안(테스트가 만든 한 쪽 PDF) 올리기 → 강사 펜 획(서버 저장 확인) → 다른 브라우저 컨텍스트의 수강생 PIN 입장 → 판서 층 캔버스 픽셀로 저장된 획 확인 → 강사 두 번째 획이 실시간으로 늘어남 → 퀴즈 만들기·공개(API) → 수강생 응시·제출(화면) → 강사 카드 "응시 1 / 1명"·응시 현황 행(닉네임·제출·점수). 실습 터널·client 는 `scripts/ci/install-e2e.mjs`(플랫폼 행렬)가 맡는다.
- CI: `.github/workflows/ci.yml` 의 `e2e` 잡(ubuntu, 실패하면 `playwright-report/`·`test-results/` 아티팩트 7일).

# 백업·복구·업그레이드·삭제

- 백업 대상은 `AXLP_DATA_DIR` 하나(`axlp.db`, `files/`, `logs/`, `secret`, `axlp.yaml`). SQLite 는 WAL 이므로 서버를 멈추거나 `sqlite3 axlp.db ".backup …"` 으로 일관 사본을 뜬다. `secret`(또는 `AXLP_SECRET` 값)을 잃으면 세션이 모두 끊기고 암호화한 과정 비밀값(환경 변수 값·OpenRouter 키)을 풀 수 없다 — 화면에 '값을 다시 입력해 주세요'.
- 복구: 같은 버전 이미지(또는 설치 패키지)로 데이터 폴더를 붙여 띄우면 남은 마이그레이션만 적용된다.
- 업그레이드: 강사 한 줄의 버전 번호만 바꿔 실행(Docker 는 새 소스로 다시 빌드). 마이그레이션은 시작할 때 앞으로만 — 되돌리려면 업그레이드 전 백업으로. 수강생은 강사 화면의 `/join` 한 줄을 다시 실행하면 서버 버전의 client 가 설치된다.
- 삭제: 서버를 끄고 데이터 폴더를 지운 뒤 `uv cache clean`(uv 캐시 전체). 수강생 PC 는 `~/.axlp/`(자리 정보)·`~/axlp/`(작업 폴더 — 과정 `.env`·실습 자료·과정 venv·client 로그) + `uv cache clean`. 발급한 OpenRouter 학습자 키는 데이터 폴더를 지우기 전에 과정 설정에서 회수한다(아니면 OpenRouter 쪽에 키가 남는다).

# Citations

1. `src/server/log.ts`·`src/server/audit.ts`(로그·감사), `e2e/serve.mjs`·`playwright.config.ts`(E2E), `src/server/config.ts`(axlp.yaml), `axlp.example.yaml`, `scripts/build-server-bundle.mjs`, `cli/python/src/axlp/server/__init__.py`, `src/server/join-script.ts`, `deploy/Dockerfile`, `deploy/compose.yml`, `.env.example`, `server.ts`, `src/server/lab-mode.ts`(labModeFromEnv), `src/server/cookie-guard.ts`(SET_COOKIE_BUDGET)
