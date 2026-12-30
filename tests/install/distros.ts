// The desktops install.sh is tested on: how each base image is installed unattended from its ISO,
// and how a test reaches its desktop session.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

export interface SeedContext {
  /** The seed folder's URL as the guest reaches it. */
  url: string;
  sshKey: string;
  /** SHA-512 crypt of the test user's password, for installers that take only a hash. */
  passwordHash: string;
}

export interface Distro {
  name: string;
  iso: string;
  isoUrl: string;
  /** The installer's kernel and initrd, as paths inside the ISO. */
  kernel: string;
  initrd: string;
  getAppend(seedUrl: string, iso: string): string;
  getSeedFiles(context: SeedContext): Record<string, string>;
  /** The process that runs once the desktop session is up; the session's environment is read from it. */
  sessionProcess: string;
  /** How the desktop itself starts an app menu entry. */
  launchEntry: string;
  /** The installer runs no command of ours, so the post-install script is written into the
   *  installed disk afterwards and runs on its first boot (offline-finish.ts). */
  isFinishedOffline?: boolean;
}

export const TEST_PASSWORD = 'jobbot';
const ENTRY = '~/.local/share/applications/postingwatch.desktop';

/** What every base adds after its distro's own install: the test key, sudo without a password,
 *  sshd, and a desktop that logs in by itself. A real user's sudo asks for a password. */
export const getPostInstall = ({ sshKey }: SeedContext): string => `#!/bin/sh
set -eux
user=jobbot home=/home/jobbot
if [ ! -x /usr/sbin/sshd ]; then
  # Mint's lists come from its ISO and named an openssh build the archive had dropped (404).
  if command -v apt-get >/dev/null; then apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y openssh-server
  elif command -v dnf >/dev/null; then dnf install -y openssh-server
  else pacman -S --noconfirm --needed openssh; fi
fi
echo "$user ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/jobbot-test
chmod 440 /etc/sudoers.d/jobbot-test
install -d -m 700 -o "$user" -g "$user" "$home/.ssh" "$home/.config"
echo '${sshKey}' > "$home/.ssh/authorized_keys"
echo yes > "$home/.config/gnome-initial-setup-done"
chown "$user:$user" "$home/.ssh/authorized_keys" "$home/.config/gnome-initial-setup-done"
chmod 600 "$home/.ssh/authorized_keys"
for gdm in /etc/gdm3 /etc/gdm; do
  [ -d "$gdm" ] && printf '[daemon]\\nAutomaticLoginEnable=True\\nAutomaticLogin=%s\\n' "$user" > "$gdm/custom.conf"
done
if [ -d /etc/lightdm ]; then
  mkdir -p /etc/lightdm/lightdm.conf.d
  printf '[Seat:*]\\nautologin-user=%s\\n' "$user" > /etc/lightdm/lightdm.conf.d/90-autologin.conf
fi
if [ -x /usr/bin/sddm ]; then
  mkdir -p /etc/sddm.conf.d
  printf '[Autologin]\\nUser=%s\\nSession=plasma\\n' "$user" > /etc/sddm.conf.d/autologin.conf
fi
systemctl enable ssh 2>/dev/null || systemctl enable sshd
# Inside an installer's chroot this does nothing; run at first boot (Mint), it starts sshd now.
systemctl start ssh 2>/dev/null || systemctl start sshd 2>/dev/null || true
`;

const fetchPostInstall = (url: string): string => `wget -qO- ${url}/post-install.sh | sh`;

const ubuntu: Distro = {
  name: 'ubuntu',
  iso: 'ubuntu-26.04.1-desktop-amd64.iso',
  isoUrl: 'https://releases.ubuntu.com/26.04/ubuntu-26.04.1-desktop-amd64.iso',
  kernel: 'casper/vmlinuz',
  initrd: 'casper/initrd',
  // `autoinstall` on the command line is what skips the installer's last confirmation.
  getAppend: (url) => `boot=casper autoinstall ds=nocloud;s=${url}/ ---`,
  getSeedFiles: (context) => ({
    'meta-data': '',
    'user-data': [
      '#cloud-config',
      'autoinstall:',
      '  version: 1',
      '  identity:',
      '    hostname: jobbot-ubuntu',
      '    realname: jobbot',
      '    username: jobbot',
      `    password: "${context.passwordHash}"`,
      '  storage:',
      '    layout:',
      '      name: direct',
      '  late-commands:',
      `    - curtin in-target -- sh -c '${fetchPostInstall(context.url)}'`,
      '  shutdown: poweroff',
      '',
    ].join('\n'),
    'post-install.sh': getPostInstall(context),
  }),
  sessionProcess: 'gnome-shell',
  launchEntry: `gio launch ${ENTRY}`,
};

const mint: Distro = {
  name: 'mint',
  iso: 'linuxmint-22.3-cinnamon-64bit.iso',
  isoUrl: 'https://mirrors.edge.kernel.org/linuxmint/stable/22.3/linuxmint-22.3-cinnamon-64bit.iso',
  kernel: 'casper/vmlinuz',
  initrd: 'casper/initrd.lz',
  getAppend: (url, iso) =>
    `boot=casper uuid=${readBootParam(iso, 'boot/grub/grub.cfg', 'uuid')} username=mint hostname=mint automatic-ubiquity noprompt url=${url}/mint.seed locale=en_US.UTF-8 keyboard-configuration/layoutcode=us ---`,
  getSeedFiles: (context) => ({
    'mint.seed': [
      'd-i debian-installer/locale string en_US.UTF-8',
      'd-i keyboard-configuration/layoutcode string us',
      'd-i keyboard-configuration/xkb-keymap select us',
      'd-i localechooser/supported-locales multiselect en_US.UTF-8',
      'd-i time/zone string UTC',
      'd-i clock-setup/utc boolean true',
      // The "Multimedia codecs" and updates pages; a user who ticks the codecs gets the same PostingWatch.
      'ubiquity ubiquity/use_nonfree boolean false',
      'ubiquity ubiquity/download_updates boolean false',
      'd-i partman-auto/disk string /dev/vda',
      'd-i partman-auto/method string regular',
      'd-i partman-auto/choose_recipe select atomic',
      'd-i partman/confirm_write_new_label boolean true',
      'd-i partman/choose_partition select finish',
      'd-i partman/confirm boolean true',
      'd-i partman/confirm_nooverwrite boolean true',
      'd-i passwd/user-fullname string jobbot',
      'd-i passwd/username string jobbot',
      `d-i passwd/user-password password ${TEST_PASSWORD}`,
      `d-i passwd/user-password-again password ${TEST_PASSWORD}`,
      'd-i user-setup/allow-password-weak boolean true',
      'd-i user-setup/encrypt-home boolean false',
      'd-i passwd/auto-login boolean true',
      'd-i netcfg/get_hostname string jobbot-mint',
      'd-i grub-installer/only_debian boolean true',
      'd-i grub-installer/bootdev string /dev/vda',
      'ubiquity ubiquity/summary note',
      'ubiquity ubiquity/poweroff boolean true',
      '',
    ].join('\n'),
    'post-install.sh': getPostInstall(context),
  }),
  sessionProcess: 'cinnamon',
  // Mint's Ubiquity honours ubiquity/poweroff yet never ran ubiquity/success_command (2026-10-10).
  isFinishedOffline: true,
  launchEntry: `gio launch ${ENTRY}`,
};

/** A boot parameter from the ISO's own boot menu: the live system finds its medium by an id that
 *  each release changes (casper's `uuid`, archiso's `archisosearchuuid`). */
function readBootParam(iso: string, menu: string, name: string): string {
  const config = spawnSync('bsdtar', ['-xOf', iso, menu], { encoding: 'utf8' }).stdout;
  const value = new RegExp(`\\b${name}=(\\S+)`).exec(config)?.[1];
  if (!value) throw new Error(`no ${name} in ${menu} of ${iso}`);
  return value;
}

/** The volume label anaconda finds its own ISO by, read from the ISO 9660 primary descriptor. */
function readIsoLabel(iso: string): string {
  const fd = fs.openSync(iso, 'r');
  const label = Buffer.alloc(32);
  fs.readSync(fd, label, 0, 32, 0x8028);
  fs.closeSync(fd);
  return label.toString('ascii').trim().replaceAll(' ', '\\x20');
}

const fedora: Distro = {
  name: 'fedora',
  iso: 'Fedora-Everything-netinst-x86_64-44-1.7.iso',
  isoUrl:
    'https://dl.fedoraproject.org/pub/fedora/linux/releases/44/Everything/x86_64/iso/Fedora-Everything-netinst-x86_64-44-1.7.iso',
  kernel: 'images/pxeboot/vmlinuz',
  initrd: 'images/pxeboot/initrd.img',
  getAppend: (url, iso) => `inst.stage2=hd:LABEL=${readIsoLabel(iso)} inst.ks=${url}/ks.cfg`,
  // The Workstation environment group is what the Workstation live image installs.
  getSeedFiles: (context) => ({
    'ks.cfg': [
      'text',
      'url --mirrorlist="https://mirrors.fedoraproject.org/mirrorlist?repo=fedora-44&arch=x86_64"',
      'repo --name=updates --mirrorlist="https://mirrors.fedoraproject.org/mirrorlist?repo=updates-released-f44&arch=x86_64"',
      'lang en_US.UTF-8',
      'keyboard us',
      'timezone UTC --utc',
      'network --bootproto=dhcp --hostname=jobbot-fedora',
      'zerombr',
      'clearpart --all --initlabel',
      'autopart',
      'bootloader --location=mbr',
      'rootpw --lock',
      `user --name=jobbot --groups=wheel --password=${TEST_PASSWORD} --plaintext`,
      'firstboot --disable',
      'poweroff',
      '%packages',
      '@^workstation-product-environment',
      '%end',
      '%post',
      `curl -fsSL ${context.url}/post-install.sh | sh`,
      'systemctl set-default graphical.target',
      '%end',
      '',
    ].join('\n'),
    'post-install.sh': getPostInstall(context),
  }),
  sessionProcess: 'gnome-shell',
  launchEntry: `gio launch ${ENTRY}`,
};

/** A plain pacstrap install with the packages archinstall's KDE Plasma profile picks. */
const getArchInstall = (context: SeedContext): string => `#!/bin/bash
set -euxo pipefail
exec > >(tee /dev/ttyS0) 2>&1
until systemctl is-active -q pacman-init; do sleep 2; done
printf 'label: dos\\n,,L,*\\n' | sfdisk /dev/vda
mkfs.ext4 -F /dev/vda1
mount /dev/vda1 /mnt
pacstrap -K /mnt base linux grub sudo openssh networkmanager plasma-meta konsole kate dolphin ark sddm zram-generator
genfstab -U /mnt >> /mnt/etc/fstab
arch-chroot /mnt bash -eux <<'CHROOT'
ln -sf /usr/share/zoneinfo/UTC /etc/localtime
echo en_US.UTF-8 UTF-8 >> /etc/locale.gen && locale-gen
echo LANG=en_US.UTF-8 > /etc/locale.conf
echo jobbot-arch > /etc/hostname
grub-install --target=i386-pc /dev/vda && grub-mkconfig -o /boot/grub/grub.cfg
useradd -m -G wheel jobbot && echo 'jobbot:${TEST_PASSWORD}' | chpasswd
echo '%wheel ALL=(ALL:ALL) ALL' > /etc/sudoers.d/00-wheel
# archinstall's default swap; with none, the e2e suite's browsers fill the guest's 12 GB.
echo '[zram0]' > /etc/systemd/zram-generator.conf
systemctl enable NetworkManager sddm
CHROOT
arch-chroot /mnt sh -c 'curl -fsSL ${context.url}/post-install.sh | sh'
poweroff
`;

const arch: Distro = {
  name: 'arch',
  iso: 'archlinux-2026.10.01-x86_64.iso',
  isoUrl: 'https://geo.mirror.pkgbuild.com/iso/2026.10.01/archlinux-2026.10.01-x86_64.iso',
  kernel: 'arch/boot/x86_64/vmlinuz-linux',
  initrd: 'arch/boot/x86_64/initramfs-linux.img',
  // archiso runs the script= URL as root on its first console once it boots.
  getAppend: (url, iso) =>
    `archisobasedir=arch archisosearchuuid=${readBootParam(iso, 'boot/syslinux/archiso_sys-linux.cfg', 'archisosearchuuid')} script=${url}/arch-install.sh console=tty0 console=ttyS0`,
  getSeedFiles: (context) => ({
    'arch-install.sh': getArchInstall(context),
    'post-install.sh': getPostInstall(context),
  }),
  sessionProcess: 'plasmashell',
  launchEntry: `kioclient exec ${ENTRY}`,
};

export const DISTROS: Record<string, Distro> = { ubuntu, mint, fedora, arch };
