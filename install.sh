#!/usr/bin/env bash
# PostingWatch's installer for Linux and macOS: `curl -fsSL <url>/install.sh | bash`, or `./install.sh` in
# a checkout. sudo runs only for what the system lacks (Brave on Linux); pnpm, the Node it downloads and
# uv go under $HOME, and a rerun updates PostingWatch and installs nothing that is already there.
# macOS runs it with bash 3.2: no empty arrays under `set -u`, and no bash 4 features.
set -euo pipefail

REPO="${POSTINGWATCH_REPO:-https://github.com/asmyshlyaev177/jobbot.git}"
REF="${POSTINGWATCH_REF:-}"
ARCHIVE="${POSTINGWATCH_ARCHIVE:-https://github.com/asmyshlyaev177/jobbot/archive/${REF:-HEAD}.tar.gz}"
# 1 clones with git, installing it when missing; otherwise PostingWatch comes as an archive.
USE_GIT="${POSTINGWATCH_GIT:-0}"
DIR="${POSTINGWATCH_DIR:-$HOME/postingwatch}"
# In an install from a copy: the files that copy brought, so the next one can delete those it dropped.
FILES_LIST=.postingwatch-files
BRAVE_INSTALLER=https://dl.brave.com/install.sh
APT_LOCK_WAIT=/etc/apt/apt.conf.d/99postingwatch-lock-wait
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
  [ "$USE_GIT" != 1 ] || has git || tools+=(git)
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
    # Brave's script runs plain `sudo apt-get`, which fails at once while a desktop that just booted holds
    # dpkg's lock for its own upgrades. sudo strips APT_CONFIG, so the wait goes in a file apt always reads.
    [ "$pm" != apt-get ] || printf 'DPkg::Lock::Timeout "600";\n' | as_root install -Dm644 /dev/stdin "$APT_LOCK_WAIT"
    sh "$tmp" || warn "Brave's installer failed"
    [ "$pm" != apt-get ] || as_root rm -f "$APT_LOCK_WAIT"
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

# The folder this script started from, when it holds PostingWatch; piped from curl it has none.
script_dir() {
  local script="${BASH_SOURCE[0]:-}"
  [ -f "$script" ] || return 1
  script="$(cd "$(dirname "$script")" && pwd)"
  is_postingwatch_checkout "$script" && echo "$script"
}

real_dir() { (cd "$1" 2>/dev/null && pwd -P); }

# A clone, a copy PostingWatch or pnpm has run in, or the install folder itself installs where it is;
# any other copy, such as a newer archive unpacked by hand, installs into $DIR.
is_installed_where_it_is() {
  [ -d "$1/.git" ] || [ -e "$1/settings.jsonc" ] || [ -d "$1/data" ] || [ -d "$1/node_modules" ] ||
    [ "$(real_dir "$1")" = "$(real_dir "$DIR")" ]
}

# Puts the PostingWatch copy in $1 into $DIR. The files the last copy brought go first, so none dropped
# upstream lingers (a package left behind fails the frozen install); settings.jsonc and data/, which no
# copy brings, stay.
install_copy() {
  local source="$1" file
  mkdir -p "$DIR"
  if [ -f "$DIR/$FILES_LIST" ]; then
    while IFS= read -r file; do
      # An empty line would name $DIR itself.
      case "/$file/" in // | */../*) continue ;; esac
      rm -f "$DIR/$file"
    done <"$DIR/$FILES_LIST"
  fi
  (cd "$source" && find . \( -type f -o -type l \) ! -path "./$FILES_LIST" | sed 's,^\./,,') \
    >"$DIR/$FILES_LIST.new"
  # Copied, so every file gets the current time and `pnpm start` rebuilds from it.
  cp -R "$source/." "$DIR/"
  mv "$DIR/$FILES_LIST.new" "$DIR/$FILES_LIST"
}

install_archive() {
  local tmp
  tmp="$(mktemp -d)"
  download "$ARCHIVE" "$tmp/postingwatch.tar.gz"
  mkdir "$tmp/postingwatch"
  # Every entry sits under one top folder, jobbot-<ref>/.
  tar -xzf "$tmp/postingwatch.tar.gz" -C "$tmp/postingwatch" --strip-components 1
  install_copy "$tmp/postingwatch"
  rm -rf "$tmp"
}

update_clone() {
  say "Updating $DIR with git"
  if ! has git; then
    warn "no git, so $DIR installs as it is"
  elif ! git -C "$DIR" pull --ff-only; then
    warn "$DIR did not update (local changes?), so it installs as it is"
  fi
}

get_checkout() {
  local own
  own="$(script_dir)" || own=''
  if [ -n "$own" ] && is_installed_where_it_is "$own"; then
    DIR="$own"
    say "Installing the checkout at $DIR"
  elif [ -d "$DIR/.git" ] && is_postingwatch_checkout "$DIR"; then
    [ -z "$own" ] || die "$DIR is a git clone: update it with git pull, or set POSTINGWATCH_DIR to another folder"
    update_clone
  elif [ -n "$(ls -A "$DIR" 2>/dev/null)" ] && ! is_postingwatch_checkout "$DIR"; then
    die "$DIR is not a PostingWatch checkout; set POSTINGWATCH_DIR to another folder"
  elif [ -n "$own" ]; then
    say "Copying PostingWatch from $own into $DIR"
    install_copy "$own"
  elif is_postingwatch_checkout "$DIR"; then
    say "Updating $DIR"
    install_archive
  elif [ "$USE_GIT" = 1 ]; then
    say "Cloning PostingWatch into $DIR"
    git clone ${REF:+--branch "$REF"} "$REPO" "$DIR"
  else
    say "Downloading PostingWatch into $DIR"
    install_archive
  fi
}

# Where pnpm's installer puts pnpm, found the way that installer finds it.
pnpm_home() {
  if [ -n "${PNPM_HOME:-}" ]; then
    echo "$PNPM_HOME"
  elif [ -n "${XDG_DATA_HOME:-}" ]; then
    echo "$XDG_DATA_HOME/pnpm"
  elif [ "$OS" = Darwin ]; then
    echo "$HOME/Library/pnpm"
  else
    echo "$HOME/.local/share/pnpm"
  fi
}

# pnpm's standalone build runs without Node, and devEngines in package.json has it download the Node
# PostingWatch runs on, so a Node already installed, of any version, stays as it is.
setup_pnpm() {
  local version tmp
  version="$(sed -n 's/.*"packageManager": *"pnpm@\([^"+]*\).*/\1/p' package.json)"
  # Another major may refuse the project's pinned version, and one before 10 knows no devEngines.
  if has pnpm && [ "$(pnpm -v 2>/dev/null | cut -d. -f1)" = "${version%%.*}" ]; then
    say "pnpm $(pnpm -v) found"
    return
  fi
  say "Installing pnpm $version for this user only; it brings the Node PostingWatch runs on"
  # pnpm's setup adds pnpm to the login shell's profile, and a new Mac account has no ~/.zshrc.
  [ "$(basename "${SHELL:-}")" != zsh ] || touch "${ZDOTDIR:-$HOME}/.zshrc"
  tmp="$(mktemp)"
  download https://get.pnpm.io/install.sh "$tmp"
  # It checks the download against the npm registry's signature.
  PNPM_VERSION="$version" sh "$tmp"
  rm -f "$tmp"
  PNPM_HOME="$(pnpm_home)"
  export PNPM_HOME PATH="$PNPM_HOME/bin:$PATH"
  has pnpm || die "pnpm did not install; get it from https://pnpm.io/installation and run this again"
  INSTALLED_PNPM=1
}

main() {
  # Piped from curl, the rest of this script is on stdin, and a child that read it would eat it.
  exec </dev/null
  [ "$OS" = Linux ] || [ "$OS" = Darwin ] || die "this installer is for Linux and macOS; see the README for Windows"
  [ "$(id -u)" != 0 ] || die "run this as your own user, not root; it asks for sudo when it needs to"
  local pm=''
  if [ "$OS" = Darwin ]; then
    [ "$USE_GIT" != 1 ] || install_command_line_tools
  else
    pm="$(package_manager)"
    install_system_packages "$pm"
  fi
  install_brave "$pm"
  get_checkout
  cd "$DIR"
  setup_pnpm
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
  [ -z "${INSTALLED_PNPM:-}" ] || echo "Open a new terminal first: this one does not have pnpm on its PATH yet."
  if [ "${POSTINGWATCH_START:-1}" = 1 ]; then exec pnpm start --open; fi
}

main "$@"
