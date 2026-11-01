// 수강생 한 줄 설치 스크립트(/join = sh, /join.ps1 = PowerShell). 강사 서버가 자기 주소·자기 버전을 박아 내려준다.
// 교육생은 `curl -fsSL http://<강사IP>:<포트>/join | sh`(Windows `irm …/join.ps1 | iex`)만 실행 → uv(없으면 공식 설치 프로그램, 고정 버전)
// → `uvx --constraints <고정 목록> --from "axlab[client]==<서버 버전>" axlab join <서버주소>`.
//
// 서버 주소는 셸·PowerShell 코드에 들어간다 — 요청 Host 는 공격자가 고를 수 있으므로 허용 문자(호스트 이름·IPv4 + 포트)만 받고
// 나머지는 거절(400)한다. 박을 때도 작은따옴표 문자열(셸·PowerShell 모두 안에서 아무것도 해석하지 않음)에만 넣는다.
import constraints from './client-constraints.json';
import { SEAT_REMOTE_ACCESS_NOTICE } from '../lib/seats';
import { APP_VERSION } from './version';

// 수강생 PC 에 uv 가 없을 때 설치할 uv 버전(공식 설치 프로그램 https://astral.sh/uv/<버전>/install.sh|ps1) — 시험한 버전으로 고정
export const UV_VERSION = '0.11.0';
// 이보다 오래된 uv 가 PATH 에 있으면 쓰지 않고 위 고정 버전을 사용자 폴더에 설치해 그것을 쓴다(아래 옵션을 모르는 옛 uv 로 실패하지 않게).
// 하한 = 시험한 고정 버전(옵션별 최초 지원 버전은 따로 확인하지 않았다 — 낮추려면 그 버전에서 시험)
export const UV_MIN_VERSION = UV_VERSION;
// client 를 돌릴 Python 범위 — 아래 한계는 고정 목록(uv.lock)의 휠이 있는 버전까지. 새 uv 가 아직 휠이 없는 Python(예 3.15)을 골라
// 소스 빌드로 빠지지 않게. PATH 의 오래된 python3(macOS 3.9)도 고르지 않는다 — 범위에 맞는 것이 없으면 uv 가 사용자 폴더에 받아 쓴다.
export const CLIENT_PYTHON = '>=3.11,<3.15';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_PORT = new RegExp(`^(${LABEL}(?:\\.${LABEL})*)(?::(\\d{1,5}))?$`);
// 스크립트에 박을 수 있는 서버 주소의 모양(위 허용 목록을 통과한 것만 이렇게 생겼다) — 박기 직전에 한 번 더 확인
const SAFE_SERVER = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;
// 고정 목록 한 줄: `이름==버전` + 선택 환경 표시(`; sys_platform == 'win32'`). heredoc·here-string 끝 표시가 끼어들 수 없는 문자만
const CONSTRAINT_LINE = /^[A-Za-z0-9._-]+==[A-Za-z0-9.+!_-]+(?: ; [A-Za-z0-9_ .'<>=!(),-]+)?$/;

/** `호스트[:포트]` 가 허용 모양이면 소문자로, 아니면 null(IPv6·사용자 정보·경로·공백·따옴표 등 모두 거절) */
export function safeHostPort(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 260) return null;
  const v = raw.toLowerCase();
  const m = HOST_PORT.exec(v);
  if (!m || m[1].length > 253) return null;
  if (m[2] !== undefined) {
    const port = Number(m[2]);
    if (port < 1 || port > 65535 || String(port) !== m[2]) return null;
  }
  return v;
}

export interface JoinAddressInput {
  host: string | null | undefined;
  forwardedProto?: string | null;
  env?: Record<string, string | undefined>;
}

/**
 * 스크립트에 박을 서버 주소: AXLAB_PUBLIC_URL(올바르면), 아니면 요청 Host(허용 모양일 때만). 둘 다 안 되면 null(→ 400).
 * 잘못된 AXLAB_PUBLIC_URL 은 시작 경고(startup-checks)와 같이 무시하고 요청 주소를 쓴다.
 */
export function joinServerAddress({ host, forwardedProto, env = process.env }: JoinAddressInput): string | null {
  const pub = env.AXLAB_PUBLIC_URL?.trim();
  if (pub) {
    try {
      const u = new URL(pub);
      const hp = safeHostPort(u.host);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && hp) return `${u.protocol}//${hp}`;
    } catch {
      // 무시 — 아래 요청 Host
    }
  }
  const hp = safeHostPort(host);
  if (!hp) return null;
  const trustProxy = env.AXLAB_TRUST_PROXY?.trim().toLowerCase() === 'true';
  const xfp = (forwardedProto ?? '').split(',')[0].trim().toLowerCase();
  const proto = trustProxy && xfp === 'https' ? 'https' : 'http';
  return `${proto}://${hp}`;
}

function constraintLines(): string[] {
  const lines = (constraints as { lines: string[] }).lines;
  for (const l of lines) if (!CONSTRAINT_LINE.test(l)) throw new Error(`client 고정 목록에 허용하지 않는 줄: ${JSON.stringify(l)}`);
  return lines;
}

function assertSafe(server: string, version: string): void {
  if (/['"`$\\\r\n]/.test(SEAT_REMOTE_ACCESS_NOTICE)) throw new Error('스크립트에 박을 수 없는 착석 고지 문장');
  if (!SAFE_SERVER.test(server)) throw new Error('스크립트에 박을 수 없는 서버 주소');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('스크립트에 박을 수 없는 버전');
}

/** macOS·Linux: `curl -fsSL <서버>/join | sh` */
export function joinScriptSh(server: string, version: string = APP_VERSION): string {
  assertSafe(server, version);
  return `#!/bin/sh
# AXLAB 교육생 PC 연결 — 강사 서버 ${server} 가 만든 스크립트(서버 버전 ${version}).
# 하는 일: uv 가 없으면 사용자 폴더에 설치(공식 설치 프로그램 ${UV_VERSION}) → 이 서버와 같은 버전의 client 로 이 PC 를 자리로 연결.
# 관리자 권한이 필요 없고, 이 PC 에 들어오는 포트를 열지 않아요. client 의존성은 아래 고정 목록 그대로 설치해요.
set -eu

# uvx 가 하한 버전 이상인가($1 = uvx 경로)
axlab_uv_ok() {
  v=$("$1" --version 2>/dev/null | sed -n 's/^[^0-9]*\\([0-9][0-9]*\\.[0-9][0-9]*\\.[0-9][0-9]*\\).*/\\1/p' | head -n 1)
  [ -n "$v" ] || return 1
  w="$v.${UV_MIN_VERSION}"
  old_ifs=$IFS
  IFS=.
  set -- $w
  IFS=$old_ifs
  [ "$1" -ne "$4" ] && { [ "$1" -gt "$4" ]; return; }
  [ "$2" -ne "$5" ] && { [ "$2" -gt "$5" ]; return; }
  [ "$3" -ge "$6" ]
}

# 사용자 폴더 설치 위치에서 쓸 수 있는 uvx
axlab_find_uvx() {
  for d in "\${UV_INSTALL_DIR:-}" "\${XDG_BIN_HOME:-}" "$HOME/.local/bin"; do
    if [ -n "$d" ] && [ -x "$d/uvx" ] && axlab_uv_ok "$d/uvx"; then
      echo "$d/uvx"
      return 0
    fi
  done
}

axlab_join() {
  server='${server}'
  version='${version}'
  uv_version='${UV_VERSION}'
  uv_min='${UV_MIN_VERSION}'
  # AXLAB_CLIENT_SPEC: 개발 전용(로컬 wheel 시험 — 예: 'axlab[client] @ file:///…/axlab-${version}-py3-none-any.whl')
  spec="\${AXLAB_CLIENT_SPEC:-axlab[client]==$version}"
  # AXLAB_IDE: IDE 고르기(jupyter·vscode·code-server — 예: curl … | AXLAB_IDE=vscode sh). 비우면 client 가 자동 감지
  set --
  case "\${AXLAB_IDE:-}" in
    '') ;;
    jupyter|vscode|code-server) set -- --ide "$AXLAB_IDE" ;;
    *) echo "AXLAB_IDE 는 jupyter·vscode·code-server 중 하나여야 해요." >&2; return 1 ;;
  esac

  uvx=''
  if command -v uvx >/dev/null 2>&1 && axlab_uv_ok uvx; then
    uvx=uvx
  else
    uvx=$(axlab_find_uvx)
  fi
  if [ -z "$uvx" ]; then
    if command -v uvx >/dev/null 2>&1; then
      echo "uv 가 오래됐어요(최소 $uv_min) — 고정 버전 $uv_version 을 사용자 폴더에 설치해요..."
    else
      echo "uv 를 사용자 폴더에 설치해요(관리자 권한 필요 없음)..."
    fi
    if command -v curl >/dev/null 2>&1; then
      curl -LsSf "https://astral.sh/uv/$uv_version/install.sh" | sh
    elif command -v wget >/dev/null 2>&1; then
      wget -qO- "https://astral.sh/uv/$uv_version/install.sh" | sh
    else
      echo "curl 또는 wget 이 필요해요." >&2
      return 1
    fi
    uvx=$(axlab_find_uvx)
    if [ -z "$uvx" ]; then
      echo "uv 를 설치했지만 쓸 수 있는 uvx 를 찾지 못했어요. 새 터미널에서 이 명령을 다시 실행하세요." >&2
      return 1
    fi
  fi

  constraints=$(mktemp "\${TMPDIR:-/tmp}/axlab-constraints.XXXXXX")
  trap 'rm -f "$constraints"' EXIT
  trap 'exit 130' INT TERM
  cat >"$constraints" <<'AXLAB_CONSTRAINTS'
${constraintLines().join('\n')}
AXLAB_CONSTRAINTS

  echo "AXLAB client $version 로 $server 에 연결해요..."
  echo '${SEAT_REMOTE_ACCESS_NOTICE}'
  # --python: 고정 목록이 덮는 Python 만(CLIENT_PYTHON) — 맞는 것이 없으면 uv 가 사용자 폴더에 받아 쓴다
  "$uvx" --python '${CLIENT_PYTHON}' --constraints "$constraints" --from "$spec" axlab join "$server" "$@"
}

axlab_join
`;
}

/** Windows: `irm <서버>/join.ps1 | iex` — iex 는 지금 창에서 돈다: exit 대신 스크립트 블록 안에서 throw(창이 닫히지 않게) */
export function joinScriptPs1(server: string, version: string = APP_VERSION): string {
  assertSafe(server, version);
  return `# AXLAB 교육생 PC 연결 — 강사 서버 ${server} 가 만든 스크립트(서버 버전 ${version}).
# 하는 일: uv 가 없으면 사용자 폴더에 설치(공식 설치 프로그램 ${UV_VERSION}) -> 이 서버와 같은 버전의 client 로 이 PC 를 자리로 연결.
# 관리자 권한이 필요 없고, 이 PC 에 들어오는 포트를 열지 않아요. client 의존성은 아래 고정 목록 그대로 설치해요.
& {
  $ErrorActionPreference = 'Stop'
  $server = '${server}'
  $version = '${version}'
  $uvVersion = '${UV_VERSION}'
  $uvMin = '${UV_MIN_VERSION}'
  $python = '${CLIENT_PYTHON}'
  # AXLAB_CLIENT_SPEC: 개발 전용(로컬 wheel 시험)
  $spec = if ($env:AXLAB_CLIENT_SPEC) { $env:AXLAB_CLIENT_SPEC } else { "axlab[client]==$version" }
  # AXLAB_IDE: IDE 고르기(jupyter·vscode·code-server — 예: $env:AXLAB_IDE='vscode'; irm … | iex). 비우면 client 가 자동 감지
  $ide = @()
  if ($env:AXLAB_IDE) {
    if ($env:AXLAB_IDE -cnotin @('jupyter', 'vscode', 'code-server')) { throw 'AXLAB_IDE 는 jupyter·vscode·code-server 중 하나여야 해요.' }
    $ide = @('--ide', $env:AXLAB_IDE)
  }

  # uvx 가 하한 버전 이상인가(옛 uv 는 아래 옵션을 모른다)
  function Test-Uvx($p) {
    try { $out = (& $p --version 2>$null) -join ' ' } catch { return $false }
    if ($out -match '(\\d+)\\.(\\d+)\\.(\\d+)') { return ([version]"$($Matches[1]).$($Matches[2]).$($Matches[3])") -ge ([version]$uvMin) }
    return $false
  }

  function Find-Uvx {
    $dirs = @($env:UV_INSTALL_DIR, $env:XDG_BIN_HOME, (Join-Path $env:USERPROFILE '.local\\bin')) | Where-Object { $_ }
    foreach ($d in $dirs) {
      $p = Join-Path $d 'uvx.exe'
      if ((Test-Path -LiteralPath $p) -and (Test-Uvx $p)) { return $p }
    }
    return $null
  }

  $uvx = Get-Command uvx -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
  if ($uvx -and -not (Test-Uvx $uvx)) {
    Write-Host "uv 가 오래됐어요(최소 $uvMin) - 고정 버전 $uvVersion 을 사용자 폴더에 설치해요..."
    $uvx = $null
  }
  if (-not $uvx) { $uvx = Find-Uvx }
  if (-not $uvx) {
    Write-Host 'uv 를 사용자 폴더에 설치해요(관리자 권한 필요 없음)...'
    powershell -NoProfile -ExecutionPolicy ByPass -Command "irm https://astral.sh/uv/$uvVersion/install.ps1 | iex"
    if ($LASTEXITCODE) { throw 'uv 설치에 실패했어요.' }
    # 설치 프로그램은 이 창의 PATH 를 바꾸지 않는다 — 설치 위치에서 직접 찾는다
    $uvx = Find-Uvx
    if (-not $uvx) { throw 'uv 를 설치했지만 쓸 수 있는 uvx 를 찾지 못했어요. 새 PowerShell 창에서 이 명령을 다시 실행하세요.' }
  }

  $constraints = [System.IO.Path]::GetTempFileName()
  try {
    [System.IO.File]::WriteAllText($constraints, @'
${constraintLines().join('\n')}
'@)
    Write-Host "AXLAB client $version 로 $server 에 연결해요..."
    Write-Host '${SEAT_REMOTE_ACCESS_NOTICE}'
    # --python: 고정 목록이 덮는 Python 만 — 맞는 것이 없으면 uv 가 사용자 폴더에 받아 쓴다
    & $uvx --python $python --constraints $constraints --from $spec axlab join $server @ide
  } finally {
    Remove-Item -LiteralPath $constraints -Force -ErrorAction SilentlyContinue
  }
}
`;
}

/** /join·/join.ps1 응답 — 주소가 허용 모양이 아니면 400 */
export function joinScriptResponse(req: Request, kind: 'sh' | 'ps1'): Response {
  const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  const server = joinServerAddress({ host: req.headers.get('host'), forwardedProto: req.headers.get('x-forwarded-proto') });
  if (!server) {
    const msg = kind === 'sh' ? "echo 'AXLAB: 서버 주소를 알 수 없어요(Host 머리글). 강사 화면의 주소를 그대로 쓰세요.' >&2; exit 1\n" : "throw 'AXLAB: 서버 주소를 알 수 없어요(Host 머리글). 강사 화면의 주소를 그대로 쓰세요.'\n";
    return new Response(msg, { status: 400, headers });
  }
  return new Response(kind === 'sh' ? joinScriptSh(server) : joinScriptPs1(server), { headers });
}
