#!/bin/sh
# Linux and macOS bootstrap for task setup and task doctor, so a new developer
# needs only Task (and Git to clone the repository). It installs mise for the
# current user with its official installer and the tools pinned in mise.toml
# (PowerShell 7 and the .NET SDK included), then hands over to
# infra/scripts/setup.ps1. Docker Engine needs the system package manager
# (sudo), so this script names the command instead of running it. With -CheckOnly
# (task doctor) it installs nothing. Arguments are forwarded to setup.ps1:
# -CheckOnly, -SkipInfra, -SkipFullStack, -SkipHosts, -SkipBrowsers.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$root"

check_only=false
skip_infra=false
for arg in "$@"; do
  [ "$arg" = "-CheckOnly" ] && check_only=true
  [ "$arg" = "-SkipInfra" ] && skip_infra=true
done

PATH="$HOME/.local/bin:$PATH"
export PATH

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

missing=""
# report <command> <label> <fix>
report() {
  if have "$1"; then printf '  ok    %s\n' "$2"; else printf '  MISS  %s\n        -> %s\n' "$2" "$3"; missing="$missing $1"; fi
}

system=$(uname -s)
distribution=$system
if [ "$system" = Linux ] && [ -r /etc/os-release ]; then
  # os-release defines shell-compatible assignments.
  # shellcheck disable=SC1091
  . /etc/os-release
  distribution=${PRETTY_NAME:-Linux}
fi
printf 'Machine prerequisites (%s, %s, shell %s)\n' "$distribution" "$(uname -m)" "${SHELL:-unknown}"
report git Git "install Git with your package manager"
report curl curl "install curl with your package manager"
report task Task "install Task 3.55 or newer"
blocking=$missing
report mise mise "task setup installs it"
if ! $skip_infra && ! have docker && ! have podman; then
  case " ${ID:-} ${ID_LIKE:-} " in
    *" arch "*|*" cachyos "*) echo '  -> sudo pacman -S --needed podman netavark aardvark-dns passt' ;;
    *) echo '  -> Install rootless Podman on Linux or Docker Engine 28+ (Docker Desktop on macOS).' ;;
  esac
fi

if $check_only; then
  [ -z "$missing" ] || exit 1
  # Checking trust via ls does not change it. mise exec can trust a config.
  mise ls --current --missing >/dev/null || exit 1
  if ! mise which pwsh >/dev/null 2>&1; then
    echo "  FAIL  PowerShell 7 (pinned in mise.toml) is not installed"
    exit 1
  fi
  exec mise exec -- pwsh -NoLogo -NoProfile -File infra/scripts/setup.ps1 "$@"
fi
if [ -n "$blocking" ]; then
  echo "Install the missing prerequisites above, then run task setup again." >&2
  exit 1
fi

if ! have mise; then
  step "Install mise (https://mise.jdx.dev)"
  curl --proto '=https' --tlsv1.2 -sSf https://mise.run | sh
fi

# An older mise cannot resolve every tool pinned in mise.toml.
mise_minimum=$(sed -n 's/^min_version *= *"\([^"]*\)".*/\1/p' mise.toml)
mise_version=$(mise --version | cut -d' ' -f1)
if [ -n "$mise_minimum" ] && [ "$(printf '%s\n%s\n' "$mise_minimum" "$mise_version" | sort -t. -k1,1n -k2,2n -k3,3n | head -n1)" != "$mise_minimum" ]; then
  step "Update mise $mise_version to $mise_minimum or newer"
  mise self-update --yes
fi

step "Trust the repository mise.toml"
mise trust "$root/mise.toml"
step "Install the tools pinned in mise.toml"
mise install

if [ -z "${MISE_SHELL:-}" ]; then
  printf '\nRun pinned tools from any shell with mise exec, for example: mise exec -- task dev:server\n'
fi

step "Developer setup (infra/scripts/setup.ps1)"
exec mise exec -- pwsh -NoLogo -NoProfile -File infra/scripts/setup.ps1 "$@"
