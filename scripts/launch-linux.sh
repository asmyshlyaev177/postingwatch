#!/usr/bin/env bash
# The Linux app menu's PostingWatch entry runs this in a terminal. A menu starts no login shell, so pnpm is
# found here: where pnpm's own installer puts it, or in nvm's Node at the version .nvmrc names.
cd "$(dirname "$(readlink -f "$0")")/.." || exit 1
printf '\033]0;PostingWatch\007'
export PNPM_HOME="${PNPM_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/pnpm}"
export PATH="$PNPM_HOME/bin:$PATH"
NVM_DIR="${NVM_DIR:-${XDG_CONFIG_HOME:+$XDG_CONFIG_HOME/nvm}}"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$NVM_DIR/nvm.sh" --no-use
  nvm use --silent >/dev/null 2>&1
fi
# Caught, so a stop with Ctrl+C reaches the line below and the window closes.
trap 'stopped=1' INT
pnpm start --open
code=$?
[ "$code" = 0 ] || [ -n "${stopped-}" ] && exit 0
# An error keeps the window open, so it stays on screen.
printf 'PostingWatch stopped with an error (exit %s). Press Enter to close this window. ' "$code"
read -r _
exit "$code"
