---
type: Playbook
title: 운영 플레이북 — 실행·설정·배포·백업
description: 한 줄 설치(강사 uvx·수강생 /join), 설치 패키지 빌드, 운영 설정 파일(axlab.yaml), 강사 PC 로컬 실행, 실습 화면 출처(LAN 포트·자기 도메인), 환경 변수, Docker 배포, 첫 설정, 백업·업그레이드·삭제 절차
tags: [axlab, operations, docker, deploy, playbook]
timestamp: 2026-11-01
---

# 한 줄 설치 (강사 PC → 수강생 PC)

정본 문구는 레포 `README.md` 의 "한 줄 설치". 요약:

| 누가 | 명령 |
|---|---|
| 강사(uv 있음) | `uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"` |
| 강사 macOS·Linux(uv 없음) | `curl -LsSf https://astral.sh/uv/install.sh \| sh && ~/.local/bin/uvx --python ">=3.11,<3.15" "axlab[server]==0.2.0"` |
| 강사 Windows(uv 없음, PowerShell) | `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 \| iex"; & "$env:USERPROFILE\.local\bin\uvx.exe" --python ">=3.11,<3.15" "axlab[server]==0.2.0"` |
| 수강생 macOS·Linux | `curl -fsSL http://<강사IP>:<포트>/join \| sh` (강사 배너에 그대로 나옴) |
| 수강생 Windows(PowerShell) | `irm http://<강사IP>:<포트>/join.ps1 \| iex` |
| 수강생 IDE 고르기 | `curl … /join \| AXLAB_IDE=vscode sh` / `$env:AXLAB_IDE='vscode'; irm … \| iex` (jupyter·vscode·code-server, 고정 설치 그대로) |

**평문 LAN 주의**: 기본 LAN 모드는 http 입니다. 같은 Wi-Fi 에 있는 누구나(WPA2 비밀번호를 아는 사람 포함) 강사 세션 쿠키(강사 계정 전체), 실습 쿠키(12시간 — 강사가 본 자리의 IDE·터미널), 자리 토큰(그 자리 사칭)을 엿볼 수 있고 `/join` 스크립트를 바꿔칠 수 있습니다. 믿을 수 있는(격리된) 망에서 쓰고, 민감한 수업은 리버스 프록시 뒤 https(`AXLAB_PUBLIC_URL`)로 운영하세요. 서버 배너에도 한 줄로 나옵니다.

- 서버(`axlab server`, 명령 없는 `axlab` 도 server extra 가 있으면 서버): Node 런타임 = PyPI `nodejs-wheel-binaries`(고정 버전, 시스템 Node 무관), 서버 번들 = OS·아키텍처별 `axlab-server` wheel. 데이터 `~/axlab-data`(새로 만들면 0700, `AXLAB_DATA_DIR`·`--data-dir`), 바인드 `0.0.0.0:3000`(`HOST`·`PORT`·`--host`·`--port`). 배너: LAN 주소·첫 설정 코드·수강생 한 줄 명령(공개 주소가 있으면 `AXLAB_PUBLIC_URL`, 아니면 첫 LAN IPv4).
- 서버 지원 플랫폼: macOS 13+ arm64·x64, Linux glibc x64·arm64, Windows 10+ x64(`axlab-server` wheel 과 Node 런타임 wheel 이 함께 있는 곳 — `nodejs-wheel-binaries` 24.19.0 의 macOS wheel 이 `macosx_13_0` 뿐이라 서버 wheel 태그도 `macosx_13_0` 으로 맞췄다). 그 밖(Alpine 등 musl Linux, Windows arm64, 32비트)은 uvx 가 `axlab-server==<버전> has no wheels with a matching platform tag` 로 멈춘다 — 소스 실행(`pnpm build && pnpm start`)이나 Docker 를 쓴다. 수강생 client 는 순수 Python(Python 3.11~3.14 가 되는 곳이면 됨).
- 교육장 주소 고르기(`src/server/lan-address.ts`): 기본 경로(인터넷으로 나가는) 출발 주소(UDP connect, 패킷 없음) → 가상·터널 아닌 사설 → 그 밖, VM 브리지·VPN·컨테이너 브리지(`bridge`·`utun`·`docker`·`vEthernet`… 이름)는 맨 뒤. 고른 주소가 설정 주소·수강생 한 줄·실습 출처 호스트에 쓰이고, 배너는 모든 후보를 인터페이스 이름과 함께 보여 준다(교육생이 다른 망이면 그 주소로 바꿔 알림).
- 수강생 스크립트(`/join`·`/join.ps1`, `src/server/join-script.ts`): 서버 주소 = `AXLAB_PUBLIC_URL`(올바를 때), 아니면 요청 Host 가 호스트 이름·IPv4 + 포트 모양일 때만(그 밖은 400). uv 가 없거나 `UV_MIN_VERSION` 보다 오래되면 공식 설치 프로그램(고정 버전 `UV_VERSION`)으로 사용자 폴더에 설치 → `uvx --python ">=3.11,<3.15" --constraints <고정 목록> --from "axlab[client]==<서버 버전>" axlab join <서버>`. 고정 목록은 `cli/python/uv.lock` 의 client extra(`src/server/client-constraints.json`, `node scripts/gen-client-constraints.mjs` — 어긋나면 pytest 실패). `text/plain; charset=utf-8`, `Cache-Control: no-store`.
- `AXLAB_CLIENT_SPEC`(개발 전용): **교육생 PC 의 환경 변수**(서버 설정 아님 — 서버는 바꿀 수 없다). 있으면 스크립트가 PyPI 대신 이 spec 으로 client 를 설치(예 `AXLAB_CLIENT_SPEC='axlab[client] @ file:///…/axlab-0.2.0-py3-none-any.whl' sh -c 'curl -fsSL http://127.0.0.1:3000/join | sh'`). 운영에서 쓰지 않는다(`security-controls.md` "한 줄 설치·공급망"). 같은 버전 번호로 wheel 을 다시 만들어 시험할 때는 새 `UV_CACHE_DIR` 을 쓴다 — uvx 는 `--refresh` 를 줘도 같은 이름의 로컬 wheel 로 만든 도구 환경을 다시 쓴다(실측).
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

- Next standalone(`AXLAB_STANDALONE=1`) + esbuild 로 묶은 `server.mjs` + `.next/static`·`public`·`drizzle`·`LICENSE`·`NOTICE`·`THIRD_PARTY_NOTICES.md`·`axlab.example.yaml` → `cli/python-server/src/axlab_server/bundle/`. pnpm 링크를 풀어 `node_modules` 를 평평하게(wheel 은 심볼릭 링크를 못 담음), sharp·typescript·빈 소스맵·안 쓰는 Next 기본 SVG 제외. `required-server-files.json` 의 빌드 PC 경로는 번들 기준 상대로 바꾸고(실행 때 번들 위치로 풂), 번들에 빌드 PC 경로·홈 폴더가 남으면 빌드가 멈춘다.
- 기동 시험은 번들과 상관없는 폴더(cwd = 빈 데이터 폴더)에서 돈다.
- 기동 시험: 고정 Node(`nodejs-wheel-binaries`)로 빈 데이터 폴더에서 배너(설정 코드·수강생 한 줄)·`/setup` 200·`/join`·`/api/version` 확인 — 실패하면 wheel 을 만들지 않는다.
- 결과 `dist/wheels/`: `axlab_server-<버전>-py3-none-<플랫폼>.whl`(이 PC 플랫폼만) + `axlab-<버전>-py3-none-any.whl`·`axlab-<버전>.tar.gz`.
- 플랫폼 행렬: OS별 파일은 better-sqlite3 네이티브 모듈 하나(N-API prebuild — Node 주 버전과 무관). 태그 macOS arm64 `macosx_13_0_arm64` · x64 `macosx_13_0_x86_64` · Linux glibc `manylinux_2_28_x86_64`·`manylinux_2_28_aarch64` · Windows `win_amd64`(`cli/python-server/hatch_build.py`). 각 플랫폼 러너(CI 행렬)에서 같은 명령을 돌린다 — 기동 시험이 그 플랫폼의 Node 로 돌아야 하므로 교차 빌드는 하지 않는다. Linux 태그의 glibc 하한(2.28)은 better-sqlite3·Node 공식 바이너리 기준 **추정**이며 미검증(CI 러너는 Ubuntu 24.04 — glibc 2.39).
- **CI**(`.github/workflows/ci.yml`, 공개 저장소 GitHub Actions — 게시 단계 없음): `checks`(ubuntu, Node 22·24 — `pnpm install --frozen-lockfile`·tsc·lint·vitest, Node 22 에서 `third-party-notices --check`·공개 내보내기 유출 검사) + `platform` 행렬(macOS arm64 `macos-15`·x64 `macos-15-intel`, Linux x64 `ubuntu-24.04`·arm64 `ubuntu-24.04-arm`, Windows x64 `windows-2022`): client pytest(Python 3.11·3.14, 실제 Jupyter 포함 — VS Code 실제 시험은 러너에 VS Code 가 없어 건너뜀) → `node scripts/build-server-bundle.mjs` → `node scripts/ci/install-e2e.mjs` → wheel 아티팩트(`wheels-<플랫폼>`, 14일). 액션은 커밋 SHA 고정, uv 는 수강생 스크립트와 같은 0.11.0.
- 설치 시험(`scripts/ci/install-e2e.mjs`, 로컬에서도 같은 명령): 강사 한 줄 그대로 + `--find-links dist/wheels`(아직 PyPI 에 없는 이 버전) → 빈 데이터 폴더·127.0.0.1·빈 포트(20000~59999 — 기본 실습 포트 범위가 65535 를 넘지 않게) → `/api/version`·`/setup` 200·`/join`·`/join.ps1`·배너 → 수강생 한 줄(POSIX `curl … /join | sh`, Windows PowerShell 5.1 `irm … /join.ps1 | iex`)을 **uv 없는 PC 모양**(PATH 에서 uv 폴더 제외·빈 HOME·`UV_INSTALL_DIR`=임시)으로: 스크립트가 고정 uv 를 설치 → `AXLAB_CLIENT_SPEC` 로 로컬 axlab wheel → 자리 등록·페어 주소·`client.json`·터널 연결("강사 서버와 실습 연결이 됐어요." 줄)까지. 브라우저 로그인·착석(페어링 완료)은 대화형이라 하지 않는다. `--keep-uv` 면 PATH 의 uv 를 쓴다, `AXLAB_E2E_VERBOSE=1` 이면 성공해도 출력 전부.
- 의존성을 바꾸면(`pnpm install`·`uv lock`) `node scripts/third-party-notices.mjs` 로 `THIRD_PARTY_NOTICES.md`(+ `cli/python`·`cli/python-server`·`cli/npm` 사본)를 다시 만들어 함께 커밋한다 — `pnpm test`·pytest 가 lock 과 맞는지 확인한다(`engineering-practices.md` "라이선스").
- 버전을 올릴 때: `package.json`·`cli/python/pyproject.toml`(+ server extra 의 `axlab-server==`)·`cli/python/src/axlab/__init__.py`·`cli/python-server/pyproject.toml`·`cli/python-server/src/axlab_server/__init__.py`·`cli/npm/package.json`·`CHANGELOG.md` 를 함께(`cli/python/tests/test_install.py` 가 확인). Node 런타임 버전은 server extra 의 `nodejs-wheel-binaries==` 한 곳(빌드 스크립트가 읽음).

# 실습 화면 출처 (설치자)

교육생 노트북 출력은 임의 스크립트라서, 실습 화면은 **LMS 와 다른 출처**에서만, 그리고 **자리마다 다른 출처**로 연다(같은 출처면 강사가 열었을 때 강사 권한으로 LMS API 를 부를 수 있다 — `security-controls.md`). 방식은 둘이다.

## LAN 포트 방식 (기본 — 아무 설정 없음)

- 자리마다 `http://<LMS 를 연 호스트>:<포트>` — 포트는 `AXLAB_LAB_PORT_RANGE`(기본 `PORT+100`~`PORT+999`, 예 3100-3999)에서 자리가 연결돼 있고 누가 앉아 있는 동안만 연다(떨어진 뒤 60초 유지).
- 강사 PC 방화벽은 **포트가 아니라 프로그램을 허용**한다(macOS "들어오는 연결 허용", Windows Defender "앱 허용" — 처음 실행 때 묻는 창에서 허용). 포트 범위를 일일이 열 필요 없다.
- 교육생 PC 는 아무 것도 열지 않는다 — client 는 바깥으로만 연결한다.
- 수업 인원에 맞게 범위를 줄여도 된다(예 `AXLAB_LAB_PORT_RANGE=3100-3199` — 자리 100개). 범위가 PORT 를 포함하거나 형식이 틀리면 시작하지 않는다.
- 한 포트는 한 자리 몫이다: 자리가 놓은 포트는 **12시간** 동안 다른 자리에 주지 않는다(브라우저에 남은 그 출처의 쿠키·서비스 워커가 다른 자리로 넘어가지 않게 — 포트 장부 DB `lab_ports`, 재시작해도 유지). 그래서 범위는 "하루에 이 서버에 앉는 서로 다른 PC 수"보다 넉넉해야 한다. 모자라면 그 자리는 실습 화면이 열리지 않고 서버 로그에 `실습 포트가 모자라요` — 범위를 넓히면 된다.

## 자기 도메인 방식 (`AXLAB_LAB_DOMAIN`)

공개 주소(프록시 뒤)로 운영하면 LAN 포트는 닿지 않으므로 실습 전용 하위 도메인을 쓴다. 자리마다 `https://<labId>.<AXLAB_LAB_DOMAIN>`.

1. **같은 등록 도메인**에 둔다: LMS `lms.example.com`, 실습 `lab.example.com` → 자리 `<labId>.lab.example.com`. 다른 등록 도메인(예 `example-lab.net`)은 실습 쿠키(SameSite=Lax)가 LMS iframe 안에서 실리지 않아 지원하지 않는다. LMS 주소가 실습 도메인 아래면 시작 오류.
2. DNS: `*.lab.example.com` 와일드카드 레코드 → 프록시.
3. 인증서: `*.lab.example.com` 와일드카드(보통 DNS-01 인증 — 프록시에 DNS 공급자 API 키).
4. 리버스 프록시: `lms.example.com` 과 `*.lab.example.com` 을 **같은 AXLAB 서버 포트**로, **Host 를 그대로**, WebSocket 업그레이드 포함해서 넘긴다. 서버가 Host 로 자리를 가른다.
5. `.env`: `AXLAB_PUBLIC_URL=https://lms.example.com`, `AXLAB_TRUST_PROXY=true`, `AXLAB_LAB_DOMAIN=lab.example.com`. 하나라도 빠지면 시작 배너에 `[경고]`.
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
    axlab:
      rule: "Host(`lms.example.com`) || HostRegexp(`^[a-z0-9-]+\\.lab\\.example\\.com$`)"
      entryPoints: [websecure]
      service: axlab
      tls:
        certResolver: le            # DNS-01 리졸버
        domains: [ { main: "lms.example.com" }, { main: "lab.example.com", sans: ["*.lab.example.com"] } ]
  services:
    axlab:
      loadBalancer:
        passHostHeader: true        # 기본값 — Host 를 바꾸면 자리를 못 가른다
        servers: [ { url: "http://127.0.0.1:3000" } ]
```

프록시의 **응답 머리글 한도**: 쿠키 정리 화면(431)·쿠키 던지기 정리 줄은 Set-Cookie 를 12KB 까지 붙인다. https 에서는 실습 하위 도메인(교육생 노트북 스크립트)이 LMS 상위 도메인에 쿠키를 던져 **강사 응답마다** 이 정리 줄(최대 12KB)을 붙이게 만들 수 있다 — 응답 머리글 버퍼가 그보다 작은 프록시는 502 를 낸다. Caddy·Traefik 은 기본으로 충분하다(추정 — 실제 프록시로 미검증). nginx 는 기본 `proxy_buffer_size` 가 4–8KB 라 `proxy_buffer_size 16k;`(필요하면 `proxy_buffers`·`proxy_busy_buffers_size` 도) 로 늘린다 — **실제 nginx 로는 시험하지 않은** 권고다.

## Docker 에서

- **자기 도메인 방식**이 Docker 에 맞다 — 포트 하나(`PORT`)만 내보내면 된다.
- **LAN 포트 방식**은 실습 포트 범위도 **같은 번호로** 내보내야 한다(브라우저가 컨테이너 안 포트 번호 그대로 연다 — `3000:3000`, `3100-3199:3100-3199`). 서버 포트도 바깥·안 번호가 같아야 한다(실습 화면의 frame-ancestors 가 `http://<호스트>:<PORT>`). 대가: Docker 는 내보낸 포트마다 규칙(기본은 docker-proxy 프로세스까지)을 만들어 범위가 크면 시작이 느리고 메모리를 먹는다 → 범위를 수업 인원으로 줄인다. Linux 는 `network_mode: host` 가 더 단순하다(포트 내보내기 없음). 예시는 `deploy/compose.yml` 주석.
- Docker(브리지 네트워크)에서는 시작 배너의 접속 주소가 **컨테이너 IP**(예 172.x)다 — 교육생에게는 **호스트 PC 의 LAN IP**(`http://<호스트 LAN IP>:<PORT>`)를 알려 준다. 실습 칸의 client 실행 안내는 브라우저가 연 주소를 쓰므로 호스트 IP 로 열면 맞게 나온다. client 에 알려 주는 실습 출처 호스트도 맞추려면 `AXLAB_PUBLIC_URL=http://<호스트 LAN IP>:<PORT>` 를 둔다(LAN 방식에서 그 호스트를 쓴다 — `server.ts` advertiseHost).

# 운영 설정 파일 (`axlab.yaml`, 예시는 `axlab.example.yaml`)

`AXLAB_DATA_DIR/axlab.yaml`(경로 바꾸기: `AXLAB_CONFIG`). 처음 실행 때 없으면 **모든 항목이 주석 처리된 예시를 0600 으로 만든다** — 그대로 두면 아무 효과가 없다. 값을 바꾸면 서버를 다시 시작해야 반영된다(`src/server/config.ts`).

| 항목 | 의미 |
|---|---|
| `operator.name`·`contact_email`(필수 둘)·`contact_phone` | 운영 주체·문의처 — 로그인·첫 설정 화면 바닥글 |
| `operator.privacy_officer.name`·`email` | 개인정보 보호책임자 — 바닥글 |
| `legal.terms_url`·`privacy_url` | 약관·처리방침 주소(http/https). 두면 **스스로 계정을 만드는 화면**(첫 설정·강사 가입·외부 로그인 첫 로그인)에 동의 칸이 생기고 서버가 강제한다 |
| `legal.version` | 약관·방침 판 — 동의 기록에 함께 남는다 |
| `legal.min_age` | 최소 나이(1~120 정수, 기본 없음) — 스스로 계정을 만드는 화면에만 "만 N세 이상입니다" 확인 칸. 명단 계정·PIN 입장은 대상이 아니다(만 14세 미만 수강생의 법정대리인 동의는 운영자가 받는다) |
| `legal.retention_note` | 보관 안내 한 줄 — 바닥글 |
| `notice` | 로그인 카드 아래 공지(1000자까지, 줄바꿈 유지) |
| `server.public_url`·`trust_proxy`·`lab_domain`·`lab_port_range`·`max_upload_mb` | 아래 환경 변수 `AXLAB_PUBLIC_URL`·`AXLAB_TRUST_PROXY`·`AXLAB_LAB_DOMAIN`·`AXLAB_LAB_PORT_RANGE`·`AXLAB_MAX_UPLOAD_MB` 와 같은 설정 |
| `auth.allow_signup`·`oidc_providers` | `AXLAB_ALLOW_SIGNUP`·`AXLAB_OIDC_PROVIDERS`(칸 이름은 `docs/oss-external-login.md` 의 JSON 과 같음, YAML 목록으로) |

- **환경 변수가 이긴다**: 같은 설정이 환경 변수에도 있으면(빈 값 아님) YAML 값을 쓰지 않고 배너에 `· axlab.yaml 의 <항목> 은 환경 변수 <이름> 가 있어 쓰지 않아요`. 서버는 YAML 값을 비어 있는 환경 변수에 채워 넣으므로 그 뒤 동작·경고는 환경 변수와 똑같다.
- 이 파일에 두지 않는 것: `HOST`·`PORT`(설치 패키지 실행기가 늘 넘김 — `axlab server --port`), `AXLAB_DATA_DIR`(파일 위치를 정하므로), `AXLAB_SECRET`, `AXLAB_SETUP_CODE`, `LAB_IFRAME_URL*`.
- 형식이 틀리면 시작하지 않는다: `[오류] 설정 파일(<경로>)을 읽지 못했어요:` 아래에 문제마다 한 줄(`legal.min_age: 1~120 사이의 정수여야 해요`, `opertor: 알 수 없는 항목이에요 — 오타인지…`, YAML 문법 오류는 줄·칸). 모르는 항목은 오타로 보고 거부한다. `AXLAB_CONFIG` 로 지정한 파일이 없어도 오류.
- 외부 로그인 `clientSecret` 을 넣었는데 파일을 다른 사용자가 읽을 수 있으면(권한 `0o077` 비트) `[경고] … chmod 600 …`.
- YAML 은 CORE 스키마(문자열·수·true/false·null)로만 읽는다 — 날짜·임의 타입 태그 없음(`js-yaml` 4.3.2).
- 가입 동의·나이의 동작과 책임 범위는 `auth-and-access.md` "가입 동의", 저장 항목은 `docs/privacy-data-inventory.md`, 처리방침 초안은 `docs/privacy-notice-template.md`.

# 환경 변수 (`.env`, 예시는 `.env.example`)

`axlab.yaml` 과 겹치는 설정은 환경 변수가 이긴다(위).

| 변수 | 의미 |
|---|---|
| `HOST`, `PORT` | 바인드 주소·포트 (기본 0.0.0.0·3000) |
| `AXLAB_DATA_DIR` | 데이터 폴더 (기본 ./data) |
| `AXLAB_CONFIG` | 운영 설정 파일 경로 (기본 `AXLAB_DATA_DIR/axlab.yaml`, 지정했는데 없으면 시작 오류) |
| `AXLAB_SECRET` | 세션 서명 키 (없으면 데이터 폴더에 생성) |
| `AXLAB_PUBLIC_URL` | 공개 주소(https 면 Secure 쿠키·소켓 출처 허용) |
| `AXLAB_TRUST_PROXY` | 프록시(Cloudflare) 뒤면 true |
| `AXLAB_ALLOW_SIGNUP` | `true` 일 때만 강사 이메일 가입(`/signup`)을 연다(기본 닫힘). 첫 강사는 늘 첫 설정(`/setup`)으로 만든다 |
| `AXLAB_OIDC_PROVIDERS` | 외부 로그인 공급자 JSON (`docs/oss-external-login.md`) |
| `AXLAB_MAX_UPLOAD_MB` | 업로드 상한 (기본 200) |
| `AXLAB_UPLOAD_QUOTA_MB` | 학습자 한 사람의 과정별 업로드 합계 상한 (기본 500) |
| `AXLAB_COURSE_QUOTA_MB` | 과정 전체 업로드 합계 상한 (기본 5120, 강사·보조강사 업로드 포함) |
| `LAB_IFRAME_URL*` | 실습 칸 iframe 주소 템플릿 |
| `AXLAB_LAB_DOMAIN` | 공개 운영의 실습 도메인(예 `lab.example.com` → 자리마다 `https://<labId>.lab.example.com`). 와일드카드 DNS·인증서 `*.lab.example.com` 이 이 서버 포트로 와야 한다. 비우면 LAN 포트 방식. LMS 주소가 이 도메인 아래면 시작 오류. LMS 와 **같은 사이트**(같은 등록 도메인)로 둔다 — 다른 등록 도메인은 SameSite=None; Partitioned 가 필요해 지원하지 않는다 |
| `AXLAB_LAB_PORT_RANGE` | LAN 실습 포트 범위 `시작-끝`(기본 PORT+100~PORT+999). 형식이 틀리거나 PORT 를 포함하면 시작 오류 |

프록시 뒤인데 `AXLAB_PUBLIC_URL`/`AXLAB_TRUST_PROXY` 가 빠지면 시작 시 `[경고]` 가 나온다(채팅 연결 거부·반 전체 입장 제한 위험).
`AXLAB_PUBLIC_URL` 이 https 인데 `AXLAB_LAB_DOMAIN` 이 없으면(프록시 뒤에서 LAN 포트는 닿지 않음), `AXLAB_LAB_DOMAIN` 만 있고 공개 주소가 없으면 `[경고]`.
https 공개 주소에서는 로그인 쿠키 이름이 `__Host-better-auth.*` 로 바뀐다(이전 `__Secure-better-auth.*` 쿠키로는 로그인이 유지되지 않음 — 배포 뒤 한 번 다시 로그인).
요청 머리글은 64KB 까지 받는다. Cookie 가 16KB 를 넘으면 LMS 가 "쿠키 정리" 화면(431)을 보여 주고 LMS 것이 아닌 쿠키를 지운 뒤 다시 연다.
서버 버전 확인: `GET /api/version` → `{version, protocol, minClient}`(인증 없음, 60초 캐시).
Host 를 바꿔 넘기는 프록시 뒤에서는 `AXLAB_PUBLIC_URL` 을 꼭 지정한다 — 없으면 브라우저의 모든 상태 변경 요청(Origin 검사)이 403 이 된다.

# Docker

- 이미지: `deploy/Dockerfile`(베이스 `node:22-alpine` 을 버전 태그 + digest 로 고정, better-sqlite3 네이티브 빌드 도구 포함, 비루트 실행, `TZ=Asia/Seoul`(로그 시각용 — 앱 시각은 늘 KST), `drizzle/` 포함, `/app/data` 볼륨). 미리 만든 공개 이미지는 아직 없다 — 설치자가 직접 빌드한다.
- 예시: `deploy/compose.yml`(교육장 LAN — 서버 포트 3000 과 실습 포트 3100-3199 를 같은 번호로 내보내고 `AXLAB_LAB_PORT_RANGE` 를 같은 값으로, 데이터는 볼륨 `axlab-data`). 레포 루트에서 `docker compose -f deploy/compose.yml up -d --build`, 첫 설정 코드는 `docker compose -f deploy/compose.yml logs axlab`.
- 설정은 레포 루트 `.env`(compose 의 `env_file`, 없어도 됨)와 볼륨 안 `axlab.yaml`. 프록시 뒤 공개 운영은 포트 하나 + `AXLAB_PUBLIC_URL`·`AXLAB_TRUST_PROXY`·`AXLAB_LAB_DOMAIN`(위 "실습 화면 출처").
- 베이스 이미지 갱신: `docker buildx imagetools inspect node:22-alpine` 의 `NODE_VERSION`·Digest 로 세 `FROM` 을 함께 바꾼다(올라온 지 14일 지난 것).


# 첫 설정

강사 계정이 하나도 없으면 서버가 설정 코드를 만들어 시작 배너에 출력한다 → `/setup` 에서 이름·이메일·비밀번호·설정 코드를 넣으면 그 계정이 강사가 된다. 서버를 띄운 PC 의 브라우저에서 `http://localhost:<포트>/setup` 으로 열면 코드 칸이 없다(소켓 주소 127.x·::1 + 전달 헤더 없음 + Host·Origin 이 글자 그대로 localhost·127.x·[::1](DNS 리바인딩 차단) + `AXLAB_TRUST_PROXY` 꺼짐 + `AXLAB_PUBLIC_URL` 이 없거나 이 PC 주소 — `peer.ts isLoopbackRequest`). 공개 서버는 늘 코드가 필요하다. 같은 PC 에 리버스 프록시를 두면 `AXLAB_TRUST_PROXY=true`(또는 공개 `AXLAB_PUBLIC_URL`)로 이 생략을 끈다. 남는 위험: 여러 사람이 쓰는 PC 에서 다른 로컬 사용자가 먼저 설정할 수 있다. `axlab.yaml` 에 약관·처리방침·최소 나이가 있으면 그 동의도 받는다 — 공개 운영이면 첫 설정 **전에** `axlab.yaml` 을 채우고 다시 시작한다(첫 실행이 만든 예시를 고치면 된다).

# 백업·복구·업그레이드·삭제

- 백업 대상은 `AXLAB_DATA_DIR` 하나(`axlab.db`, `files/`, `secret`, `axlab.yaml`). SQLite 는 WAL 이므로 서버를 멈추거나 `sqlite3 axlab.db ".backup …"` 으로 일관 사본을 뜬다.
- 복구: 같은 버전 이미지(또는 설치 패키지)로 데이터 폴더를 붙여 띄우면 남은 마이그레이션만 적용된다.
- 업그레이드: 강사 한 줄의 버전 번호만 바꿔 실행(Docker 는 새 소스로 다시 빌드). 마이그레이션은 시작할 때 앞으로만 — 되돌리려면 업그레이드 전 백업으로. 수강생은 강사 화면의 `/join` 한 줄을 다시 실행하면 서버 버전의 client 가 설치된다.
- 삭제: 서버를 끄고 데이터 폴더를 지운 뒤 `uv cache clean`(uv 캐시 전체). 수강생 PC 는 `~/.axlab/`(자리 정보)·`~/axlab/`(작업 폴더) + `uv cache clean`.

# Citations

1. `src/server/config.ts`(axlab.yaml), `axlab.example.yaml`, `scripts/build-server-bundle.mjs`, `cli/python/src/axlab/server/__init__.py`, `src/server/join-script.ts`, `deploy/Dockerfile`, `deploy/compose.yml`, `.env.example`, `server.ts`, `src/server/lab-mode.ts`(labModeFromEnv), `src/server/cookie-guard.ts`(SET_COOKIE_BUDGET)
