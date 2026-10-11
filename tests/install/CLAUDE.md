# install tests

`pnpm test:install [ubuntu|mint|fedora|arch]` runs `install.sh` on a fresh desktop in a QEMU VM per distro, the way the README tells a user to, then starts jobbot from the app menu entry, runs the whole e2e suite in the desktop session, runs one real fetch, and runs the installer again. A distro with no base image is skipped. Not in CI: a run needs KVM, the base images and up to an hour per distro.

## Running

```bash
pnpm test:install                        # all four distros, one VM at a time, headless
pnpm test:install ubuntu                 # one distro: ubuntu, mint, fedora or arch
JOBBOT_VM_GUI=1 pnpm test:install mint   # the same, with each VM in a window on your desktop
pnpm vm:base fedora                      # build or rebuild a base; JOBBOT_VM_GUI=1 shows the installer too
```

- `JOBBOT_VM_GUI=1` swaps the headless display for a GTK window with the GPU on. The steps still drive the guest over SSH, so watch rather than type: closing the window powers the VM off and fails the run. Ctrl+Alt+G releases the mouse and keyboard. Such a run saves no screenshots: QEMU refuses VNC beside a GL window, and its own screendump has no surface under virgl.
- A headless run can be watched too: each VM serves VNC on 127.0.0.1, from port 5900 up (QMP `query-vnc` names it).
- To use a base by hand, outside the tests: `qemu-system-x86_64 -enable-kvm -machine q35 -cpu host -m 12G -smp 8 -drive file=$HOME/.local/share/jobbot-vms/bases/ubuntu.qcow2,if=virtio,format=qcow2 -snapshot -device virtio-vga-gl -display gtk,gl=on -netdev user,id=n,hostfwd=tcp:127.0.0.1:2222-:22 -device virtio-net-pci,netdev=n -device qemu-xhci -device usb-tablet -chardev qemu-vdagent,id=vda,clipboard=on -device virtio-serial-pci -device virtserialport,chardev=vda,name=com.redhat.spice.0`. The desktop logs in as `jobbot` (password `jobbot`), and `-snapshot` drops every change on exit. The `qemu-vdagent` options share the clipboard only where the guest runs X11 (Mint's Cinnamon): `spice-vdagent` has no Wayland support, and GNOME 50 runs Wayland alone, so nothing reached the Ubuntu base (2026-10-11). Port 2222 is SSH, and `scp -i ~/.local/share/jobbot-vms/id_ed25519 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -P 2222 settings.jsonc jobbot@127.0.0.1:jobbot/` copies your settings in with no prompt: each base has its own host key on that one port, so a remembered key would refuse the next distro; on a VM already running, QEMU's console (View → compatmonitor0) adds the forward with `hostfwd_add n tcp:127.0.0.1:2222-:22`.
- To install into a base started by hand, serve what the tests serve: `node --import tsx --input-type=module -e "const { INSTALLER, publishWorkingTree, serveFiles } = await import('./tests/install/serve.ts'); const s = await serveFiles({ '/install.sh': INSTALLER, '/jobbot.git': publishWorkingTree(), '/settings.jsonc': process.cwd() + '/settings.jsonc' }); console.log(s.url); await new Promise(() => {});"` from the repo root prints the URL as the guest sees it. In the guest: `wget -qO- <url>/install.sh | JOBBOT_REPO=<url>/jobbot.git JOBBOT_START=0 bash`, then copy your own settings in with `scp` (below). A mistyped URL makes `wget -qO` leave an empty file: it truncates the target before it sees the 404.

## The real fetch

- It copies the repo's own `settings.jsonc` into the guest and keeps its first Google sweep line and first LinkedIn search line (`real-fetch.ts`). The environment, which outranks the file, turns Telegram and email off, so a run notifies nobody; it still spends model credit on classification. With no `settings.jsonc`, or none naming both sites, the step is skipped.
- The Google sweep is all 21 queries, real, from the host's address (Alex, 2026-10-10). The VMs run one at a time (`maxWorkers: 1`) so two sweeps never overlap.
- It passes when LinkedIn's listing parsed job links and its postings reached the store, and the search browser ran and reached Google, whatever Google answered: links, its `/sorry` wall, or empty pages. Google's answer follows the host address's recent traffic, not the distro: on 2026-10-11 it walled three sweeps and gave a fourth 1,169-character pages with no links, an hour after one sweep had read 147. A fresh guest holds no LinkedIn login, so LinkedIn is the guest search page.

## Base images

- `pnpm vm:base <distro>` builds `bases/<distro>.qcow2` under `$JOBBOT_VM_DIR` (default `~/.local/share/jobbot-vms`) from the ISO named in `distros.ts`, downloading it first when missing. Nobody clicks anything: Ubuntu reads an autoinstall config, Mint a Ubiquity preseed (finished offline, see Pitfalls), Fedora a kickstart, Arch a pacstrap script that archiso runs from its `script=` boot parameter.
- A base is the distro's desktop install plus only what the harness needs to reach it (`getPostInstall` in `distros.ts`): the test SSH key, passwordless sudo for user `jobbot`, sshd, and autologin. Nothing else jobbot needs may be in it, or the test would not show the installer adding it; the first test asserts that.
- Fedora installs the Workstation environment from the netinstall ISO, because anaconda takes a kickstart there and not on the live image. Arch has no default desktop, so it gets the packages archinstall's KDE Plasma profile picks.
- Tests boot a base with `-snapshot`, so a run never changes it and there is nothing to reset. A base goes stale as its distro moves on; rebuild it when its package updates make the installer slow.
- What stays on disk: the ISOs (12 GB, fetched once by `vm:base`) and the four bases (30 GB, 2026-10-11). A test run downloads nothing to the host; inside the guest it downloads everything a real user would, every run, which is the point. The `-snapshot` overlay and the temporary folders (served tree, seed, kernel, QMP socket) are removed when the run ends.
- Logs, screenshots (`launched.png`, `end.png`) and the serial console land in `$JOBBOT_VM_DIR/logs/<vm>/`, emptied when the next run of that VM starts. VNC listens on 127.0.0.1:5900 and up while a VM runs.

## What the guest reaches on the host

`serve.ts` serves `install.sh`, the working tree as a git repo (a commit built through a scratch index, untracked files included, ignored ones not) and, for the real fetch only, `settings.jsonc`. `data/` never reaches a guest. The guest sees the host's loopback at 10.0.2.2.

## Pitfalls

- Over SSH a command runs outside the desktop session. `session.ts` copies the bus address from the desktop's own process (`sessionProcess`) and the display from systemd, which is how the app menu entry and Brave get a screen.
- `pkill -f` with a pattern also matches the SSH command line that carries it; the brackets in `'[s]cripts/start.ts'` stop that.
- The installer's sudo calls go through a logging stand-in (`~/spy/sudo`), so a test can assert what ran as root and that a rerun ran nothing. makepkg calls `sudo -k /usr/bin/pacman`, so the program is the first word that is not an option.
- A compositor's own process lacks the `DISPLAY` and `WAYLAND_DISPLAY` it creates (gnome-shell on Ubuntu 26.04); `session.ts` takes them from `systemctl --user show-environment`. Without them Brave failed with no hint why.
- Mint's Ubiquity honours `ubiquity/poweroff` but never ran `ubiquity/success_command` (a marker it should have written was missing, 2026-10-10). `offline-finish.ts` writes the post-install script and a first-boot unit into the installed disk with `debugfs`, no root needed. The same `debugfs` reads a base's journal back out (`rdump /var/log/journal`, then `journalctl --file`), which is how the next pitfall was found.
- Mint's apt lists come from its ISO and named an openssh build the archive had dropped (404), so the post-install script runs `apt-get update` first.
- The first Ubuntu run found a real bug: SeleniumBase's `--disable-setuid-sandbox` left Brave with no usable sandbox on Ubuntu 23.10+ (`packages/fetcher/src/CLAUDE.md`).
