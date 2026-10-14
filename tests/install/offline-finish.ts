// Writes the post-install script into an installed disk as a unit its first boot runs, for an
// installer that runs no command of ours. debugfs edits the ext4 root inside a raw copy of the
// disk, so no root, loop device or mount is needed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UNIT = `[Unit]
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
ExecStart=/bin/sh /root/postingwatch-post-install.sh
ExecStartPost=/bin/systemctl disable postingwatch-post-install
[Install]
WantedBy=multi-user.target
`;

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

// A Linux filesystem partition on MBR, and on GPT, which Mint's installer chose on a BIOS VM.
const LINUX_TYPES = new Set(['83', '0FC63DAF-8483-4772-8E79-3D69D8477DE4']);

/** The byte offset of the largest Linux partition: the root of a one-disk desktop install. */
function getRootOffset(raw: string): number {
  const { partitiontable } = JSON.parse(run('sfdisk', ['-J', raw])) as {
    partitiontable: {
      sectorsize: number;
      partitions: Array<{ start: number; size: number; type: string }>;
    };
  };
  const linux = partitiontable.partitions.filter((p) => LINUX_TYPES.has(p.type.toUpperCase()));
  const root = linux.sort((a, b) => b.size - a.size)[0];
  if (!root) throw new Error(`no Linux partition in ${raw}`);
  return root.start * partitiontable.sectorsize;
}

export function finishOffline(disk: string, postInstall: string): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-finish-'));
  const raw = path.join(dir, 'disk.raw');
  try {
    run('qemu-img', ['convert', '-O', 'raw', disk, raw]);
    fs.writeFileSync(path.join(dir, 'post-install.sh'), postInstall);
    fs.writeFileSync(path.join(dir, 'unit'), UNIT);
    const unit = '/etc/systemd/system/postingwatch-post-install.service';
    const commands = [
      `write ${path.join(dir, 'post-install.sh')} /root/postingwatch-post-install.sh`,
      'sif /root/postingwatch-post-install.sh mode 0100755',
      `write ${path.join(dir, 'unit')} ${unit}`,
      `symlink /etc/systemd/system/multi-user.target.wants/postingwatch-post-install.service ${unit}`,
    ];
    fs.writeFileSync(path.join(dir, 'commands'), `${commands.join('\n')}\n`);
    const target = `${raw}?offset=${getRootOffset(raw)}`;
    const edit = spawnSync('debugfs', ['-w', '-f', path.join(dir, 'commands'), target], {
      encoding: 'utf8',
    });
    // debugfs exits 0 when a command inside its script fails, and says so on stderr.
    const output = `${edit.stdout}${edit.stderr}`;
    if (edit.status !== 0 || /error|not found|could not/i.test(output)) {
      throw new Error(`debugfs: ${output}`);
    }
    run('qemu-img', ['convert', '-O', 'qcow2', raw, disk]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
