# install tests

`pnpm test:install [ubuntu|mint|fedora|arch|macos|windows]` runs `install.sh` (Linux, macOS 15) or `install.ps1` (Windows 11) on a fresh desktop in a QEMU VM per OS, the way the README tells a user to. It then starts PostingWatch from the app menu entry or desktop shortcut, runs one real fetch, runs the e2e suite, all but its sound tests, in the desktop session, and updates the install twice: once with the same one-line command, once from an archive unpacked by hand into `~/Downloads` and installed with its own script. Before each update a file the next version lacks is planted, and the test asserts it is gone while `settings.jsonc` and `data/` stay. An OS with no base image is skipped. Not in CI: a run needs KVM, a base image per OS and up to an hour per OS.

| Concern | Where |
| --- | --- |
| the steps every OS shares: sudo spy, install and update commands, the asserts | [suite.ts](suite.ts); one `<os>.test.ts` per OS calls `defineInstallSuite` |
| QEMU: hardware per OS, `-snapshot`, SSH, QMP, VNC, screenshots, log folders | [vm.ts](vm.ts) |
| the Linux distros: ISO names, unattended-install answers, `getPostInstall` | [distros.ts](distros.ts) |
| `pnpm vm:base`: build a base from its ISO | [build-base.ts](build-base.ts), [offline-finish.ts](offline-finish.ts) for Mint |
| Windows: ISO link, `autounattend.xml`, `SetupComplete.cmd`, `inDesktop` | [windows.ts](windows.ts) |
| macOS: `inTerminal`, the desktop wait | [macos.ts](macos.ts) |
| what the guest downloads from the host | [serve.ts](serve.ts) |
| running a command inside the desktop session over SSH | [session.ts](session.ts) |
| the real fetch and its report | [real-fetch.ts](real-fetch.ts) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| run one OS | nothing | `pnpm test:install ubuntu` |
| watch a VM in a window | nothing | `POSTINGWATCH_VM_GUI=1 pnpm test:install mint` |
| build or rebuild a Linux base | nothing | `pnpm vm:base fedora` (`POSTINGWATCH_VM_GUI=1` shows the installer) |
| build the Windows base | nothing | `pnpm vm:base windows`, about 30 min |
| add a Linux distro | an entry in `DISTROS` in [distros.ts](distros.ts) with its ISO, boot parameters, answer files and `sessionProcess`; a `<distro>.test.ts` calling `defineInstallSuite('<distro>')` | `pnpm vm:base <distro>`, then `pnpm test:install <distro>` |
| add a step every OS runs | `defineInstallSuite` in [suite.ts](suite.ts) | `pnpm test:install <one os>` |
| change what a base ships with | `getPostInstall` in [distros.ts](distros.ts), then rebuild every base | `pnpm vm:base <distro>` |
| move the images | `POSTINGWATCH_VM_DIR` (default `~/.local/share/postingwatch-vms`) | any run |

## Running

- `POSTINGWATCH_VM_GUI=1` swaps the headless display for a GTK window with the GPU on. The steps still drive the guest over SSH, so watch rather than type: closing the window powers the VM off and fails the run. Ctrl+Alt+G releases the mouse and keyboard. Such a run saves no screenshots: QEMU refuses VNC beside a GL window, and its own screendump has no surface under virgl.
- A headless run can be watched too: each VM serves VNC on 127.0.0.1, from port 5900 up (QMP `query-vnc` names it).
- To use a base by hand, outside the tests: `qemu-system-x86_64 -enable-kvm -machine q35 -cpu host -m 12G -smp 8 -drive file=$POSTINGWATCH_VM_DIR/bases/ubuntu.qcow2,if=virtio,format=qcow2 -snapshot -device virtio-vga-gl -display gtk,gl=on -netdev user,id=n,hostfwd=tcp:127.0.0.1:2222-:22 -device virtio-net-pci,netdev=n -device qemu-xhci -device usb-tablet -chardev qemu-vdagent,id=vda,clipboard=on -device virtio-serial-pci -device virtserialport,chardev=vda,name=com.redhat.spice.0`. The desktop logs in as `jobbot` (password `jobbot`), and `-snapshot` drops every change on exit. The `qemu-vdagent` options share the clipboard only where the guest runs X11 (Mint's Cinnamon): `spice-vdagent` has no Wayland support, and GNOME runs Wayland alone. Port 2222 is SSH; `scp -i $POSTINGWATCH_VM_DIR/id_ed25519 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -P 2222 settings.jsonc jobbot@127.0.0.1:postingwatch/` copies your settings in with no prompt. Each base has its own host key on that one port, so a remembered key would refuse the next distro. On a VM already running, QEMU's console (View → compatmonitor0) adds the forward with `hostfwd_add n tcp:127.0.0.1:2222-:22`.
- To install into a base started by hand, serve what the tests serve. From the repo root, `node --import tsx --input-type=module -e "const { INSTALLER, publishWorkingTree, serveFiles } = await import('./tests/install/serve.ts'); const s = await serveFiles({ '/install.sh': INSTALLER, ...publishWorkingTree().routes, '/settings.jsonc': process.cwd() + '/settings.jsonc' }); console.log(s.url); await new Promise(() => {});"` prints the URL as the guest sees it. In the guest: `wget -qO- <url>/install.sh | POSTINGWATCH_ARCHIVE=<url>/postingwatch.tar.gz POSTINGWATCH_START=0 bash` (or `POSTINGWATCH_GIT=1 POSTINGWATCH_REPO=<url>/postingwatch.git` for the git route), then copy your settings in with `scp` as above. A mistyped URL makes `wget -qO` leave an empty file: it truncates the target before it sees the 404.

## The browser container on Linux

- The guest poses as a machine with an Intel GPU: a file holding `0x8086` is mounted over its virtio GPU's vendor id (`FAKE_INTEL_GPU` in [suite.ts](suite.ts)), because the container knows AMD, Intel and NVIDIA only and a virtio guest would install Brave. The install, the launch and the real fetch then run in the container, as they do for most users.
- The last two steps take the mount away, set `BROWSER_CONTAINER` to `off` and run the installer again, which installs Brave; the e2e suite then runs with that Brave.
- No guest has an NVIDIA GPU, so the toolkit's install and NVIDIA mode are checked by hand.

## The browser container on Windows and macOS

- Windows runs the container in WSL's virtual machine inside the QEMU one, so the host needs nested virtualization (`cat /sys/module/kvm_amd/parameters/nested`, or `kvm_intel`, prints 1 or Y).
- WSL is not in the base, so the installer installs it, asks for a restart, and Windows runs it again at the next sign-in. The suite turns the UAC question off (`ConsentPromptBehaviorAdmin` 0), since a test has nobody to press Yes, and reads the resumed run from PowerShell's own transcripts in `C:\transcripts`.
- A command over SSH ends every process it started, Podman's machine included, when its session closes. Start the machine from `inDesktop`, or do everything in one session.
- A macOS guest cannot start a virtual machine of its own (`sysctl kern.hv_support` is 0), so its suite tests the way back to Brave, and Podman on a Mac is checked by hand.

## The real fetch

- It copies the repo's own `settings.jsonc` into the guest and keeps its first Google sweep line and first LinkedIn search line ([real-fetch.ts](real-fetch.ts)). The environment, which outranks the file, turns Telegram and email off, so a run notifies nobody; it still spends model credit on classification. With no `settings.jsonc`, or none naming both sites, the step is skipped.
- The Google sweep runs every query on that line, for real, from the host's address. The VMs run one at a time (`maxWorkers: 1` in `../../vitest.install.config.ts`) so two sweeps never overlap.
- It passes when LinkedIn's listing parsed job links and its postings reached the store, and the search browser ran and reached Google, whatever Google answered: links, its `/sorry` wall, or empty pages. Google's answer follows the host address's recent traffic, not the distro: one afternoon it walled three sweeps and gave a fourth 1,169-character pages with no links, an hour after one sweep had read 147. A fresh guest holds no LinkedIn login, so LinkedIn is the guest search page.
- LinkedIn may send a Windows guest's signed-out search to its homepage (`Landed: https://www.linkedin.com/`, 0 links) while Linux and macOS guests pass from the same host address the same afternoon (3 runs of 3 on 2026-10-14). That failure is LinkedIn's answer to the Windows guest, not an installer fault.

## Base images

- `pnpm vm:base <distro>` builds `bases/<distro>.qcow2` under `$POSTINGWATCH_VM_DIR` from the ISO named in [distros.ts](distros.ts), downloading it first when missing. Nobody clicks anything: Ubuntu reads an autoinstall config, Mint a Ubiquity preseed (finished offline, see Pitfalls), Fedora a kickstart, Arch a pacstrap script that archiso runs from its `script=` boot parameter.
- A base is the distro's desktop install plus only what the harness needs to reach it (`getPostInstall`): the test SSH key, passwordless sudo for user `jobbot`, sshd, and autologin. Nothing else PostingWatch needs may be in it, or the test would not show the installer adding it; the first test asserts that.
- The guest account, its password, the hostnames and the sudoers file are `jobbot` (`VM_USER`, `TEST_PASSWORD`). Renaming them means rebuilding every base, the macOS one by hand.
- Fedora installs the Workstation environment from the netinstall ISO, because anaconda takes a kickstart there and not on the live image. Arch has no default desktop, so it gets the packages archinstall's KDE Plasma profile picks.
- Windows ([windows.ts](windows.ts)): the ISO link comes from the API behind Microsoft's download page, through the handshake dockur/windows' `src/mido.sh` keeps current; when Microsoft refuses, the error names the page to download it from by hand. Setup reads `autounattend.xml` from a second CD that `bsdtar` writes (Joliet names, which Windows reads). SeaBIOS plus Setup's LabConfig bypasses stand in for TPM and Secure Boot, and SATA, e1000e and standard VGA need no drivers. The user `jobbot` (password `jobbot`) is an administrator with UAC on, as the first account on a PC is. `SetupComplete.cmd` runs as SYSTEM before the first logon: OpenSSH Server from Windows Update (about 10 min), the test key, and Windows Update off so no update restarts a test. The first logon powers the machine off.
- Tests boot a base with `-snapshot`, so a run never changes it and there is nothing to reset. A base goes stale as its distro moves on; rebuild it when its package updates make the installer slow.
- What stays on disk: the ISOs (12 GB for Linux and 8.5 GB for Windows, fetched once by `vm:base`) and the bases (30 GB for the four distros). A test run downloads nothing to the host; inside the guest it downloads everything a real user would, every run, which is the point. The `-snapshot` overlay and the temporary folders (served tree, seed, kernel, QMP socket) are removed when the run ends.
- Logs, screenshots (`launched.png`, `end.png`) and the serial console land in `$POSTINGWATCH_VM_DIR/logs/<vm>/`, emptied when the next run of that VM starts.

## The macOS base

`pnpm vm:base` cannot build it: Apple's installer takes no answer file, and every account it makes asks for the clicks of Setup Assistant. The base is derived by hand from a [dockur/macos](https://github.com/dockur/macos) VM, and [vm.ts](vm.ts) boots it the way dockur does, minus dockur's GPU. To make one:

1. Shut that VM down from inside (`docker compose stop` cuts the power), then `qemu-img convert -O qcow2 macos/15/data.img bases/macos.qcow2` and copy `boot.img` (OpenCore), `macos.rom` and `macos.vars` (OVMF) into `bases/macos-firmware/` (`MACOS_FIRMWARE`). Copying leaves the dockur VM as it was.
2. Root, once: boot the copy with dockur's `setup.dmg` as a second virtio disk, and OpenCore starts Recovery from it. Utilities → Terminal is a root shell. Write `<user> ALL=(ALL) NOPASSWD: ALL` into `/Volumes/<disk> - Data/private/etc/sudoers.d/`. `shutdown` there never powers off: `sync`, then kill QEMU.
3. Booted normally, with sudo, over SSH: `sysadminctl -addUser jobbot -password jobbot -admin`, add it to `com.apple.access_ssh` and to sudoers without a password, put the test key in its `authorized_keys`, delete the old account's home, `/Applications/Brave Browser.app` and `/Library/Developer/CommandLineTools` (then `pkgutil --forget` each `CLTools` package and `xcode-select --reset`), and set `pmset -a sleep 0 displaysleep 0`.
4. Autologin: `defaults write /Library/Preferences/com.apple.loginwindow autoLoginUser jobbot` and `/etc/kcpassword` (the password XORed with Apple's 11-byte key, padded to 12). `sysadminctl -autologin set` fails with error 22.
5. Reboot, click through Setup Assistant once over VNC (no Apple Account, updates only downloaded), and shut down from inside.

- The dockur VM's first account cannot be deleted: it holds the only secure token, and `dscl . -delete` is refused even as root. It stays as a record with no home folder, never logged in. Keep secrets out of that account's home before deriving, or delete the home as above.
- QEMU's `send-key` overlaps keys typed fast and leaves one held down. Type into Recovery with `input-send-event`, one key down and up at a time, a few tens of ms apart.
- macOS has no driver for a virtual GPU, so the guest draws on the CPU and the e2e suite skips WebGL (`POSTINGWATCH_E2E_NO_GPU=1`), as on Windows.
- Each step runs through `inTerminal` ([macos.ts](macos.ts)): a `.command` file that `open -a Terminal` runs in a new Terminal window, so it gets Terminal's login zsh and its permissions. SSH sessions run outside the desktop. The step fails at once when Apple's "Install Command Line Developer Tools" dialog opens, since nobody can click it.

## What the guest reaches on the host

[serve.ts](serve.ts) serves `install.sh` or `install.ps1`, the working tree (a commit built through a scratch index, untracked files included, ignored ones not) as the archives the installers download by default (`postingwatch.tar.gz`, and `postingwatch.zip` for Windows) and as a git repo for `POSTINGWATCH_GIT=1`, and, for the real fetch only, `settings.jsonc`. The suites install from the archive; the git route (install, a rerun through `git pull`, and `git pull` plus `./install.sh` in the clone) is checked by hand on the Ubuntu base. `data/` never reaches a guest. The guest sees the host's loopback at 10.0.2.2 (`HOST_FROM_GUEST`).

## Pitfalls

- Over SSH a command runs outside the desktop session. [session.ts](session.ts) copies the bus address from the desktop's own process (`sessionProcess`) and the display from systemd, which is how the app menu entry and Brave get a screen.
- `pkill -f` with a pattern also matches the SSH command line that carries it; the brackets in `'[s]cripts/run.mjs start'` (`START_PATTERN`) stop that.
- The installer's sudo calls go through a logging stand-in (`~/spy/sudo`, `SUDO_SPY`), so a test can assert what ran as root and that a rerun ran nothing. makepkg calls `sudo -k /usr/bin/pacman`, so the program is the first word that is not an option.
- A compositor's own process lacks the `DISPLAY` and `WAYLAND_DISPLAY` it creates (gnome-shell on Ubuntu 26.04); `session.ts` takes them from `systemctl --user show-environment`. Without them Brave fails with no hint why.
- Mint's Ubiquity honours `ubiquity/poweroff` but never runs `ubiquity/success_command`. [offline-finish.ts](offline-finish.ts) writes the post-install script and a first-boot unit into the installed disk with `debugfs`, no root needed. The same `debugfs` reads a base's journal back out (`rdump /var/log/journal`, then `journalctl --file`).
- Mint's apt lists come from its ISO and can name an openssh build the archive has dropped (404), so the post-install script runs `apt-get update` first.
- Windows' SSH session runs elevated and outside the desktop, so a Windows step runs through `inDesktop`: a scheduled task in the logged-in session with the user's unelevated token, which is what a user's own PowerShell window has. A UAC prompt (`consent.exe`) still open after 10 s fails the step, since nobody can answer it. Every task reads PATH fresh from the registry, as a new terminal does.
- A Windows shortcut opens through Explorer's own process (`InvokeVerb` on the item in an Explorer window), as a double-click would. Explorer keeps the environment it had at logon plus the changes installers announce, so a PATH an installer wrote without announcing it fails here.
- OpenSSH's own firewall rule admits private networks only, and Windows files QEMU's network as public; without `-Profile Any`, sshd runs and every connection times out. A base that boots with no SSH can be read offline: `qemu-img convert -O raw` and then `uvx --with dissect.ntfs --with dissect.regf` for files and registry hives, no root needed.
- A Windows guest has no 3D driver under QEMU, and Chromium does not fall back to software WebGL by itself, so the Windows test sets `POSTINGWATCH_E2E_NO_GPU=1` and the e2e suite skips its WebGL tests; Linux guests get a GPU through virgl and run them all.
- Brave signs in with an empty password once per new profile to learn whether the account has one, and the e2e suite's fresh profiles locked the `jobbot` account out on Windows (event 4625 from `brave.exe`, then 4740). SSH then failed with `LsaLogonUser` status `0xC0000234` for ten minutes while the already open session went on, which looked like a dying sshd. The fix is in the sidecar ([../../packages/fetcher/src/CLAUDE.md](../../packages/fetcher/src/CLAUDE.md)); the step after e2e asserts that no failed sign-in from Brave was logged. The lockout stays on in the base, since it is what showed the bug.
- sshd's own debug log reaches the host when SSH does not: put `SyslogFacility LOCAL0` and `LogLevel DEBUG3` at the top of `sshd_config` (the file ends in a `Match` block, where they fail and sshd will not start), and copy `ProgramData\ssh\logs\sshd.log` to `COM1` from a SYSTEM task; it lands in the run's `serial.log`.
- SeleniumBase's `--disable-setuid-sandbox` leaves Brave with no usable sandbox on Ubuntu 23.10+; the fix is in the sidecar ([../../packages/fetcher/src/CLAUDE.md](../../packages/fetcher/src/CLAUDE.md)).
- On a Mac without the Command Line Tools, nvm's installer refuses to run at all (it checks `xcode-select -p` and `/usr/bin/git`, whatever install method is set), so `install.sh` installs no nvm and pnpm's standalone build downloads Node instead, as on Windows. uv opens Apple's tools dialog while it installs its Python; the sidecar notes above cover that too.
