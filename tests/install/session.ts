// Commands in the guest's desktop session. SSH logs in outside it, so a command that opens a
// window takes the session's bus from the desktop's own process and its display from systemd.
import type { Distro } from './distros.js';
import type { Vm } from './vm.js';

const SESSION_VARS = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'XDG_CURRENT_DESKTOP',
  'XDG_SESSION_TYPE',
  'XDG_DATA_DIRS',
].join('|');

/** A bash prefix that exports the session's variables. A compositor's own process lacks the
 *  DISPLAY and WAYLAND_DISPLAY it creates (gnome-shell on Ubuntu 26.04), and every desktop here
 *  publishes them to the systemd user manager, which therefore has the last word. */
export const getSessionPrefix = (process: string): string =>
  `pid=$(pgrep -u "$USER" -x -o ${process}) && ` +
  `while IFS= read -r -d '' var; do export "$var"; done < <(grep -zE '^(${SESSION_VARS})=' /proc/$pid/environ) && ` +
  `while IFS= read -r var; do export "$var"; done < <(systemctl --user show-environment | grep -E '^(${SESSION_VARS})=') && `;

export async function waitForSession(vm: Vm, distro: Distro, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const check = await vm.run(`pgrep -u "$USER" -x ${distro.sessionProcess}`, { logName: 'wait' });
    if (check.code === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error(`${distro.name}: no ${distro.sessionProcess} after ${timeoutMs / 1000} s`);
}
