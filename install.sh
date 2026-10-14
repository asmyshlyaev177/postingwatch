#!/usr/bin/env bash
# PostingWatch's installer for Linux and macOS: `curl -fsSL <url>/install.sh | bash`, or `./install.sh` in
# a checkout. sudo runs only for what the system lacks (git, Brave on Linux); Node, pnpm and uv go
# under $HOME, and a rerun updates the checkout and installs nothing that is already there.
# macOS runs it with bash 3.2: no empty arrays under `set -u`, and no bash 4 features.
set -euo pipefail

REPO="${POSTINGWATCH_REPO:-https://github.com/asmyshlyaev177/jobbot.git}"
REF="${POSTINGWATCH_REF:-}"
DIR="${POSTINGWATCH_DIR:-$HOME/postingwatch}"
NVM_VERSION=v0.40.8
BRAVE_INSTALLER=https://dl.brave.com/install.sh
BRAVE_AUR=https://aur.archlinux.org/brave-bin.git
BRAVE_DMG=https://laptop-updates.brave.com/latest
OS="$(uname -s)"

if [ -t 1 ]; then BOLD=$'\033[1m' PLAIN=$'\033[0m'; else BOLD='' PLAIN=''; fi
say() { printf '%s==> %s%s\n' "$BOLD" "$*" "$PLAIN"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }

download() {
  if has curl; then
    curl -fsSL "$1" -o "$2"
  elif has wget; then
    wget -qO "$2" "$1"
  else
    die "neither curl nor wget is installed"
  fi
}

package_manager() {
  local pm
  for pm in apt-get dnf pacman; do
    if has "$pm"; then
      echo "$pm"
      return
    fi
  done
}

package_for() {
  case "$1:$2" in
    notify-send:apt-get) echo libnotify-bin ;;
    notify-send:*) echo libnotify ;;
    *) echo "$1" ;;
  esac
}

as_root() {
  has sudo || die "sudo is not installed; install as root: $*"
  sudo "$@"
}

install_packages() {
  local pm="$1"
  shift
  say "Installing $* with $pm (sudo may ask for your password)"
  case "$pm" in
    # A desktop that just booted runs its own apt update, so wait for its lock instead of failing.
    apt-get)
      as_root env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 update -q
      as_root env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 install -y -q "$@"
      ;;
    dnf) as_root dnf install -y "$@" ;;
    pacman) as_root pacman -S --needed --noconfirm "$@" ;;
  esac
}

# The same places PostingWatch's own lookup tries (packages/fetcher/src/browser-binary.ts).
find_brave() {
  local dir
  if [ "$OS" = Darwin ]; then
    for dir in /Applications "$HOME/Applications"; do
      if [ -x "$dir/Brave Browser.app/Contents/MacOS/Brave Browser" ]; then
        echo "$dir/Brave Browser.app"
        return
      fi
    done
    return 1
  fi
  if [ -x /usr/bin/brave-browser ]; then
    echo /usr/bin/brave-browser
    return
  fi
  command -v brave-browser || command -v brave
}

install_system_packages() {
  local pm="$1" tools=() tool packages=()
  has git || tools+=(git)
  has curl || has wget || tools+=(curl)
  [ ${#tools[@]} -eq 0 ] || [ -n "$pm" ] || die "install ${tools[*]}, then run this again"
  local will_sudo=''
  if [ -n "$pm" ] && { [ ${#tools[@]} -gt 0 ] || ! find_brave >/dev/null; }; then will_sudo=1; fi
  # Alerts are optional, so notify-send rides along only when sudo runs anyway.
  if has notify-send; then
    :
  elif [ -n "$will_sudo" ]; then
    tools+=(notify-send)
  else
    warn "no notify-send, so captcha and credit alerts will not show (package: libnotify)"
  fi
  [ ${#tools[@]} -gt 0 ] || return 0
  for tool in "${tools[@]}"; do packages+=("$(package_for "$tool" "$pm")"); done
  install_packages "$pm" "${packages[@]}"
}

# The AUR's brave-bin, built with makepkg when no AUR helper is installed, as on a fresh Arch.
install_brave_aur() {
  local helper tmp
  for helper in paru pikaur yay; do
    if has "$helper"; then
      "$helper" -S --needed --noconfirm brave-bin
      return
    fi
  done
  install_packages pacman base-devel git
  tmp="$(mktemp -d)"
  git clone --depth 1 "$BRAVE_AUR" "$tmp/brave-bin"
  (cd "$tmp/brave-bin" && makepkg -si --noconfirm)
  rm -rf "$tmp"
}

# An administrator may write to /Applications without sudo, as dragging an app there does; any other
# account gets its own Applications folder. A dmg fetched by curl carries no quarantine flag, so
# Gatekeeper does not ask about it on the first start.
install_brave_dmg() {
  local tmp target=/Applications build=osx
  [ "$(uname -m)" != arm64 ] || build=osxarm64
  tmp="$(mktemp -d)"
  download "$BRAVE_DMG/$build" "$tmp/brave.dmg"
  hdiutil attach -nobrowse -readonly -quiet -mountpoint "$tmp/volume" "$tmp/brave.dmg"
  if [ ! -w "$target" ]; then
    target="$HOME/Applications"
    mkdir -p "$target"
  fi
  ditto "$tmp/volume/Brave Browser.app" "$target/Brave Browser.app"
  hdiutil detach -quiet "$tmp/volume"
  rm -rf "$tmp"
}

install_brave() {
  local pm="$1" brave tmp
  if brave="$(find_brave)"; then
    say "Brave: $brave"
    return
  fi
  local sudo_note=' (sudo may ask for your password)'
  [ "$OS" != Darwin ] || sudo_note=''
  say "Installing Brave, the browser PostingWatch fetches with$sudo_note"
  if [ "$OS" = Darwin ]; then
    install_brave_dmg
  elif [ "$pm" = pacman ] && ! pacman -Si brave-browser >/dev/null 2>&1; then
    install_brave_aur
  else
    tmp="$(mktemp)"
    download "$BRAVE_INSTALLER" "$tmp"
    sh "$tmp"
    rm -f "$tmp"
  fi
  brave="$(find_brave)" || die "Brave did not install; get it from https://brave.com/download/ and run this again"
  say "Brave: $brave"
}

# On a Mac, /usr/bin/git is a stub that asks to install Apple's Command Line Tools. softwareupdate
# lists them only while this marker exists, and installs them with no dialog, as Homebrew's installer
# does; Apple's own dialog is the fallback when it offers none.
install_command_line_tools() {
  local marker=/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress label waited=0
  xcode-select -p >/dev/null 2>&1 && return
  say "Installing Apple's Command Line Tools, which bring git (sudo may ask for your password)"
  touch "$marker"
  label="$(softwareupdate -l 2>/dev/null | sed -n 's/^[[:space:]]*\* Label: \(Command Line Tools.*\)$/\1/p' |
    grep -iv beta | sort -V | tail -n 1)" || true
  [ -z "$label" ] || as_root softwareupdate -i "$label"
  rm -f "$marker"
  if [ -n "$label" ] && [ -d /Library/Developer/CommandLineTools ]; then
    as_root xcode-select --switch /Library/Developer/CommandLineTools
    return
  fi
  xcode-select --install >/dev/null 2>&1 || true
  say "Click Install in Apple's dialog; this goes on once the tools are in"
  until xcode-select -p >/dev/null 2>&1; do
    [ "$waited" -lt 3600 ] || die "the Command Line Tools did not install; run xcode-select --install, then this again"
    sleep 5
    waited=$((waited + 5))
  done
}

is_postingwatch_checkout() { grep -qs '"name": "postingwatch"' "$1/package.json"; }

checkout_dir_of_script() {
  local script="${BASH_SOURCE[0]:-}"
  [ -f "$script" ] || return 1
  script="$(cd "$(dirname "$script")" && pwd)"
  is_postingwatch_checkout "$script" && echo "$script"
}

get_checkout() {
  local own
  if own="$(checkout_dir_of_script)"; then
    DIR="$own"
    say "Installing the checkout at $DIR"
  elif is_postingwatch_checkout "$DIR" && [ -d "$DIR/.git" ]; then
    say "Updating $DIR"
    git -C "$DIR" pull --ff-only || warn "$DIR did not update (local changes?), so it installs as it is"
  elif [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    die "$DIR is not a PostingWatch checkout; set POSTINGWATCH_DIR to another folder"
  else
    say "Cloning PostingWatch into $DIR"
    git clone ${REF:+--branch "$REF"} "$REPO" "$DIR"
  fi
}

node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null; }

nvm_dir() {
  if [ -n "${NVM_DIR:-}" ]; then
    echo "$NVM_DIR"
  elif [ -n "${XDG_CONFIG_HOME:-}" ]; then
    echo "$XDG_CONFIG_HOME/nvm"
  else
    echo "$HOME/.nvm"
  fi
}

# nvm.sh reads unset variables and returns non-zero from its probes, so it runs with -e and -u off.
run_nvm() {
  local status=0
  set +eu
  export NVM_DIR
  NVM_DIR="$(nvm_dir)"
  # shellcheck source=/dev/null
  . "$NVM_DIR/nvm.sh" --no-use
  nvm "$@" || status=$?
  set -eu
  return "$status"
}

setup_node() {
  local wanted tmp
  wanted="$(sed 's/^v//; s/\..*//' .nvmrc)"
  if [ "$(node_major)" -ge "$wanted" ] 2>/dev/null && has pnpm; then
    say "Node $(node -v) and pnpm $(pnpm -v) found"
    return
  fi
  if [ ! -s "$(nvm_dir)/nvm.sh" ]; then
    say "Installing nvm $NVM_VERSION, which installs Node under $(nvm_dir)"
    # nvm adds itself to the login shell's profile only when that file exists, and a new Mac account
    # has no ~/.zshrc: a new terminal would then have no Node.
    [ "$(basename "${SHELL:-}")" != zsh ] || touch "${ZDOTDIR:-$HOME}/.zshrc"
    tmp="$(mktemp)"
    download "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh" "$tmp"
    bash "$tmp"
    rm -f "$tmp"
    INSTALLED_NVM=1
  fi
  say "Installing Node $wanted with nvm"
  run_nvm install
  has pnpm || npm install -g "pnpm@$(node -p 'require("./package.json").packageManager.split("@")[1].split("+")[0]')"
}

main() {
  # Piped from curl, the rest of this script is on stdin, and a child that read it would eat it.
  exec </dev/null
  [ "$OS" = Linux ] || [ "$OS" = Darwin ] || die "this installer is for Linux and macOS; see the README for Windows"
  [ "$(id -u)" != 0 ] || die "run this as your own user, not root; it asks for sudo when it needs to"
  local pm=''
  if [ "$OS" = Darwin ]; then
    install_command_line_tools
  else
    pm="$(package_manager)"
    install_system_packages "$pm"
  fi
  install_brave "$pm"
  get_checkout
  cd "$DIR"
  setup_node
  say "Installing PostingWatch's packages"
  pnpm install --frozen-lockfile
  say "Building PostingWatch and its dashboard, and installing the browser sidecar"
  pnpm start --prepare
  say "PostingWatch is installed in $DIR"
  if [ "$OS" = Darwin ]; then
    echo "Start it from the PostingWatch shortcut on your desktop, or with: cd $DIR && pnpm start --open"
  else
    echo "Start it from your app menu (PostingWatch), or with: cd $DIR && pnpm start --open"
  fi
  [ -z "${INSTALLED_NVM:-}" ] || echo "Open a new terminal first: this one does not have Node on its PATH yet."
  if [ "${POSTINGWATCH_START:-1}" = 1 ]; then exec pnpm start --open; fi
}

main "$@"
