// The macOS guest install.sh is tested on, and how a test runs a command the way a user's own
// Terminal window would.
import type { Vm } from './vm.js';

/** What inTerminal exits with when Apple's "Install Command Line Developer Tools" dialog opened:
 *  the installer must never call the stubs (git, python3) that open it, and a test has nobody to
 *  click it. */
export const DIALOG_EXIT = 97;

/**
 * A bash script for `vm.run` that runs `script` with bash in a new Terminal window of the logged-in
 * desktop, as a user's own terminal would: Terminal's login zsh has read the user's profile, and the
 * window may open apps and dialogs. SSH logs in outside the desktop session. The output streams back
 * as it comes, and the script's exit code is the result.
 */
export function inTerminal(script: string): string {
  const encoded = Buffer.from(script, 'utf8').toString('base64');
  return `dir="$HOME/postingwatch-test-runs"
mkdir -p "$dir"
id="run-$(date +%s)-$RANDOM"
log="$dir/$id.log" done_file="$dir/$id.exit"
echo '${encoded}' | base64 -D > "$dir/$id.sh"
printf '#!/bin/sh\\n/bin/bash "%s" > "%s" 2>&1\\necho $? > "%s"\\n' "$dir/$id.sh" "$log" "$done_file" > "$dir/$id.command"
chmod +x "$dir/$id.command"
open -a Terminal "$dir/$id.command" || exit 1
offset=0
while sleep 2; do
  [ -f "$done_file" ] && finished=1
  size=$(stat -f %z "$log" 2>/dev/null || echo 0)
  [ "$size" -le "$offset" ] || tail -c +$((offset + 1)) "$log" | head -c $((size - offset))
  offset=$size
  if pgrep -x 'Install Command Line Developer Tools' >/dev/null; then
    echo "CLT_DIALOG: Apple's Command Line Tools dialog opened"
    exit ${DIALOG_EXIT}
  fi
  [ -z "\${finished:-}" ] || break
done
exit "$(cat "$done_file")"
`;
}

/** The desktop is up once the Dock runs for the test user: autologin has finished. */
export async function waitForDesktop(vm: Vm, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await vm.run('pgrep -u "$USER" -x Dock', { logName: 'wait' })).code === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error(`${vm.options.name}: no Dock after ${timeoutMs / 1000} s`);
}
