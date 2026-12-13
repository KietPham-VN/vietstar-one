#!/bin/sh
# Linux and macOS bootstrap for task setup and task doctor, so a new developer
# needs only Task (and Git to clone the repository). It installs mise and
# rustup for the current user with their official installers, the Rust
# toolchain pinned in rust-toolchain.toml and the tools pinned in mise.toml
# (PowerShell 7 included), then hands over to infra/scripts/setup.ps1.
# Docker Engine and a C toolchain need the system package manager (sudo), so
# this script names the command instead of running it. With -CheckOnly
# (task doctor) it installs nothing. Arguments are forwarded to setup.ps1:
# -CheckOnly, -SkipInfra, -SkipBrowsers.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$root"

check_only=false
for arg in "$@"; do
  [ "$arg" = "-CheckOnly" ] && check_only=true
done

PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
export PATH

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

missing=""
# report <command> <label> <fix>
report() {
  if have "$1"; then printf '  ok    %s\n' "$2"; else printf '  MISS  %s\n        -> %s\n' "$2" "$3"; missing="$missing $1"; fi
}

case "$(uname -s)" in
  Darwin) cc_hint="xcode-select --install"; docker_hint="install Docker Desktop: https://docs.docker.com/desktop/setup/install/mac-install/" ;;
  *) cc_hint="sudo apt install build-essential (or your distribution's C compiler package)"; docker_hint="install Docker Engine 28+: https://docs.docker.com/engine/install/" ;;
esac

echo "Machine prerequisites"
report git "Git" "install Git with your package manager"
report curl "curl" "install curl with your package manager"
report cc "C compiler (Rust linker)" "$cc_hint"
report docker "Docker" "$docker_hint"
report rustup "rustup" "task setup installs it"
report mise "mise" "task setup installs it"

# rustup and mise install without sudo; without Docker setup.ps1 still installs
# the dependencies and then stops before the local stack.
blocking=$(printf '%s\n' $missing | grep -v -x -e rustup -e mise -e docker || true)
if $check_only; then
  [ -z "$missing" ] || exit 1
  have pwsh || pwsh=$(mise which pwsh 2>/dev/null) || { echo "  FAIL  PowerShell 7 (pinned in mise.toml) is not installed"; exit 1; }
  exec "${pwsh:-pwsh}" -NoLogo -NoProfile -File infra/scripts/setup.ps1 "$@"
fi
if [ -n "$blocking" ]; then
  echo "Install the missing prerequisites above, then run task setup again." >&2
  exit 1
fi

if ! have rustup; then
  step "Install rustup (https://rustup.rs)"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain none
fi
if ! have mise; then
  step "Install mise (https://mise.jdx.dev)"
  curl --proto '=https' --tlsv1.2 -sSf https://mise.run | sh
fi

# An older mise cannot resolve every tool in mise.toml (cargo-deny, for one).
mise_minimum=$(sed -n 's/^min_version *= *"\([^"]*\)".*/\1/p' mise.toml)
mise_version=$(mise --version | cut -d' ' -f1)
if [ -n "$mise_minimum" ] && [ "$(printf '%s\n%s\n' "$mise_minimum" "$mise_version" | sort -t. -k1,1n -k2,2n -k3,3n | head -n1)" != "$mise_minimum" ]; then
  step "Update mise $mise_version to $mise_minimum or newer"
  mise self-update --yes
fi

step "Install the Rust toolchain pinned in rust-toolchain.toml"
rustup toolchain install
# Every cargo below, including the cargo install that mise runs for cargo:
# tools outside this directory, uses the pinned toolchain, not rustup's default.
RUSTUP_TOOLCHAIN=$(sed -n 's/^channel *= *"\([^"]*\)".*/\1/p' rust-toolchain.toml)
export RUSTUP_TOOLCHAIN
step "Trust the repository mise.toml"
mise trust "$root/mise.toml"
step "Install the tools pinned in mise.toml"
mise install

if [ -z "${MISE_SHELL:-}" ]; then
  printf '\nTo have the pinned tools in every terminal, activate mise in your shell profile once:\n'
  printf '  bash: echo '\''eval "$(mise activate bash)"'\'' >> ~/.bashrc\n'
  printf '  zsh:  echo '\''eval "$(mise activate zsh)"'\'' >> ~/.zshrc\n'
fi

step "Developer setup (infra/scripts/setup.ps1)"
exec mise exec -- pwsh -NoLogo -NoProfile -File infra/scripts/setup.ps1 "$@"
