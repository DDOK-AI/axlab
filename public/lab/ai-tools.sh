#!/usr/bin/env bash
# AXLAB 실습 파드 — AI 코딩 도구 설치 도우미(교육생이 파드 터미널에서 직접 실행한다)
#
#   curl -fsSL <AXLAB 서버 주소>/lab/ai-tools.sh | bash            # 무엇을 깔지 물어봄
#   curl -fsSL <AXLAB 서버 주소>/lab/ai-tools.sh | bash -s claude  # Claude Code 만
#   curl -fsSL <AXLAB 서버 주소>/lab/ai-tools.sh | bash -s codex   # Codex 만
#   curl -fsSL <AXLAB 서버 주소>/lab/ai-tools.sh | bash -s all     # 둘 다
#
# 이 스크립트가 하는 일: 각 제공사가 공식으로 배포하는 파일을 그 제공사 주소에서 직접 받아 이 파드의 사용자 폴더(~/.local/bin)에 설치한다.
#   - Claude Code : https://claude.ai/install.sh (Anthropic 공식 설치 스크립트)
#   - Codex CLI   : https://github.com/openai/codex/releases/latest (OpenAI 공식 릴리스, 수정 없이)
# 하지 않는 일: 도구를 AXLAB·운영자가 대신 받아 두거나 고치지 않는다. 로그인 정보를 어디에도 보내거나 저장하지 않는다.
#
# 중요 — 요금과 약관은 본인 몫이다
#   두 도구 모두 **본인의 계정**(Claude 구독·API 키 / ChatGPT 계정·API 키)으로 로그인해서 쓴다. AXLAB 과 운영자는 AI 사용량을 제공하거나
#   대신 결제하지 않는다. 사용 전에 각 제공사의 약관을 확인한다(Anthropic: https://www.anthropic.com/legal , OpenAI: https://openai.com/policies).
#   회사·기관의 계정이나 키를 쓸 때는 그 조직의 규정을 따른다. 다른 사람의 계정·키를 쓰지 않는다.
set -eu

BIN="${HOME}/.local/bin"
want="${1:-}"

say() { printf '%s\n' "$*"; }
die() { printf '오류: %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "curl 이 없어요. 이 파드에서는 쓸 수 없어요."
mkdir -p "$BIN"
case ":$PATH:" in *":$BIN:"*) ;; *) export PATH="$BIN:$PATH" ;; esac

# curl | bash 로 실행되면 표준 입력이 이 스크립트 자신이라 질문을 못 받는다 — 터미널(/dev/tty)에서 읽는다
ask() {
  local prompt="$1" ans=""
  # 터미널이 없으면(자동 실행 등) 묻지 않고 기본값(빈 답)으로 간다
  if ( : </dev/tty ) 2>/dev/null; then
    printf '%s' "$prompt" >/dev/tty
    read -r ans </dev/tty || ans=""
  fi
  printf '%s' "$ans"
}

if [ -z "$want" ]; then
  say "설치할 도구를 고르세요 (본인 계정으로 로그인해서 쓰는 도구예요)"
  say "  1) Claude Code   (Anthropic)"
  say "  2) Codex         (OpenAI)"
  say "  3) 둘 다"
  case "$(ask '번호 [1-3] (그냥 Enter 는 취소): ')" in
    1) want=claude ;;
    2) want=codex ;;
    3) want=all ;;
    *) say "취소했어요."; exit 0 ;;
  esac
fi
case "$want" in claude|codex|all) ;; *) die "claude, codex, all 중 하나를 쓰세요. (받은 값: $want)" ;; esac

arch="$(uname -m)"
add_path_hint() {
  case ":$(printf '%s' "${PATH_BEFORE:-}"):" in *":$BIN:"*) return 0 ;; esac
  say "참고: 새 터미널에서 명령이 안 잡히면 'export PATH=\"$BIN:\$PATH\"' 를 한 번 실행하세요."
}
PATH_BEFORE="$(printf '%s' "$PATH" | sed "s|^$BIN:||")"

install_claude() {
  say ""
  say "== Claude Code 설치 (Anthropic 공식 설치 스크립트)"
  curl -fsSL https://claude.ai/install.sh | bash
  if command -v claude >/dev/null 2>&1; then
    say "설치됨: $(claude --version 2>/dev/null || echo claude)"
  else
    say "설치는 끝났지만 'claude' 를 PATH 에서 못 찾았어요. 새 터미널을 열어 보세요."
  fi
  if command -v code-server >/dev/null 2>&1 && [ "$(ask 'VS Code 에 Claude Code 확장도 설치할까요? [y/N]: ')" = "y" ]; then
    code-server --install-extension anthropic.claude-code || say "확장 설치에 실패했어요(터미널에서 claude 는 그대로 쓸 수 있어요)."
  fi
}

install_codex() {
  say ""
  say "== Codex CLI 설치 (OpenAI 공식 릴리스)"
  [ "$arch" = "x86_64" ] || die "이 스크립트는 x86_64 파드만 지원해요. (이 파드: $arch)"
  command -v tar >/dev/null 2>&1 || die "tar 가 없어요."
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/codex.tar.gz" "https://github.com/openai/codex/releases/latest/download/codex-x86_64-unknown-linux-musl.tar.gz"
  tar -xzf "$tmp/codex.tar.gz" -C "$tmp"
  src="$(find "$tmp" -maxdepth 2 -type f -name 'codex*' ! -name '*.tar.gz' | head -n 1)"
  [ -n "$src" ] || die "받은 파일에서 codex 실행 파일을 찾지 못했어요."
  install -m 0755 "$src" "$BIN/codex"
  say "설치됨: $("$BIN/codex" --version 2>/dev/null || echo codex)"
  if command -v code-server >/dev/null 2>&1 && [ "$(ask 'VS Code 에 Codex(ChatGPT) 확장도 설치할까요? [y/N]: ')" = "y" ]; then
    code-server --install-extension openai.chatgpt || say "확장 설치에 실패했어요(터미널에서 codex 는 그대로 쓸 수 있어요)."
  fi
}

case "$want" in
  claude) install_claude ;;
  codex) install_codex ;;
  all) install_claude; install_codex ;;
esac

say ""
say "== 다음 단계 — 본인 계정으로 로그인"
case "$want" in claude|all) say "  Claude Code : 터미널에서  claude  를 실행하고 안내에 따라 본인 Claude 계정(또는 본인 API 키)으로 로그인" ;; esac
case "$want" in codex|all) say "  Codex       : 터미널에서  codex login  (본인 ChatGPT 계정) 또는 본인 OpenAI API 키로 로그인" ;; esac
say ""
say "알아 두세요"
say "  - 로그인 정보는 이 파드 안에만 저장돼요. 파드를 끄면 사라지니 다음에 열 때 다시 로그인해요."
say "  - 요금과 약관은 본인 계정과 각 제공사 사이의 일이에요. AXLAB·운영자는 AI 사용량을 제공하거나 결제하지 않아요."
add_path_hint
