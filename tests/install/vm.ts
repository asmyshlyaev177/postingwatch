// QEMU guests for the install tests: a base image booted with -snapshot so a run never changes it,
// reached over SSH through a forwarded port, and shown on VNC for a look while it runs.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const VM_DIR =
  process.env.JOBBOT_VM_DIR || path.join(os.homedir(), '.local', 'share', 'jobbot-vms');
/** JOBBOT_VM_GUI=1 shows each guest in a window on the host's desktop instead of headless. QEMU
 *  refuses VNC beside a GTK window with GL ("incompatible with the GL context"), so it gets none. */
const isWindowed = process.env.JOBBOT_VM_GUI === '1';
const DISPLAY_ARGS = isWindowed
  ? ['-display', 'gtk,gl=on']
  : ['-display', 'egl-headless', '-vnc', '127.0.0.1:0,to=99'];
export const SSH_KEY = path.join(VM_DIR, 'id_ed25519');
export const VM_USER = 'jobbot';
// Seen from a QEMU user-network guest, this address is the host's loopback.
export const HOST_FROM_GUEST = '10.0.2.2';

export const isoPath = (name: string): string => path.join(VM_DIR, 'iso', name);
export const basePath = (distro: string): string => path.join(VM_DIR, 'bases', `${distro}.qcow2`);
/** A run starts from an empty log folder; files there are appended to, so they would only grow. */
export const resetLogDir = (name: string): void =>
  fs.rmSync(path.join(VM_DIR, 'logs', name), { recursive: true, force: true });
export const logDir = (name: string): string => {
  const dir = path.join(VM_DIR, 'logs', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export interface VmOptions {
  name: string;
  disk: string;
  /** Writes go to a temporary file QEMU drops on exit, so the disk stays as it was. */
  isSnapshot: boolean;
  cdrom?: string;
  kernel?: { kernel: string; initrd: string; append: string };
  memoryMb?: number;
  cpus?: number;
}

export async function getFreePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export function ensureSshKey(): string {
  if (!fs.existsSync(SSH_KEY)) {
    fs.mkdirSync(VM_DIR, { recursive: true });
    spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'jobbot-vm', '-f', SSH_KEY]);
  }
  return fs.readFileSync(`${SSH_KEY}.pub`, 'utf8').trim();
}

function getQemuArgs(options: VmOptions, sshPort: number, qmp: string, log: string): string[] {
  const args = ['-enable-kvm', '-machine', 'q35', '-cpu', 'host'];
  // One VM runs at a time, and the e2e suite runs seven browsers side by side inside it.
  args.push('-m', String(options.memoryMb ?? 12_288), '-smp', String(options.cpus ?? 8));
  args.push('-drive', `file=${options.disk},if=virtio,format=qcow2`);
  if (options.isSnapshot) args.push('-snapshot');
  if (options.cdrom) args.push('-drive', `file=${options.cdrom},media=cdrom,readonly=on`);
  if (options.kernel) {
    const { kernel, initrd, append } = options.kernel;
    args.push('-kernel', kernel, '-initrd', initrd, '-append', append);
  }
  args.push('-netdev', `user,id=net0,hostfwd=tcp:127.0.0.1:${sshPort}-:22`);
  // A GPU through virgl, as a real desktop has: Chromium no longer falls back to software WebGL.
  args.push('-device', 'virtio-net-pci,netdev=net0', '-device', 'virtio-vga-gl');
  args.push(...DISPLAY_ARGS);
  args.push('-qmp', `unix:${qmp},server,nowait`);
  args.push('-device', 'qemu-xhci', '-device', 'usb-tablet', '-rtc', 'base=utc');
  args.push('-serial', `file:${path.join(log, 'serial.log')}`);
  return args;
}

export interface CommandResult {
  code: number | null;
  output: string;
}

export class Vm {
  readonly exited: Promise<number | null>;
  private readonly child: ChildProcess;

  constructor(
    readonly options: VmOptions,
    readonly sshPort: number,
    private readonly qmp: string,
    private readonly log: string,
  ) {
    const out = fs.openSync(path.join(log, 'qemu.log'), 'a');
    this.child = spawn('qemu-system-x86_64', getQemuArgs(options, sshPort, qmp, log), {
      stdio: ['ignore', out, out],
    });
    this.exited = new Promise((resolve) =>
      this.child.on('exit', (code) => {
        fs.rmSync(path.dirname(qmp), { recursive: true, force: true });
        resolve(code);
      }),
    );
  }

  /** Runs `command` with bash in the guest as the test user; its output also goes to `logName`. */
  run(command: string, { timeoutMs = 60_000, logName = 'ssh' } = {}): Promise<CommandResult> {
    const args = ['-i', SSH_KEY, '-p', String(this.sshPort), '-o', 'BatchMode=yes'];
    args.push('-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null');
    args.push('-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=15');
    args.push(`${VM_USER}@127.0.0.1`, 'bash', '-s');
    const logFile = fs.createWriteStream(path.join(this.log, `${logName}.log`), { flags: 'a' });
    logFile.write(`\n$ ${command}\n`);
    return new Promise((resolve) => {
      const ssh = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      const take = (chunk: Buffer): void => {
        output += chunk.toString();
        logFile.write(chunk);
      };
      ssh.stdout.on('data', take);
      ssh.stderr.on('data', take);
      const timer = setTimeout(() => ssh.kill('SIGKILL'), timeoutMs);
      ssh.on('close', (code) => {
        clearTimeout(timer);
        logFile.end(`[exit ${code}]\n`);
        resolve({ code, output });
      });
      ssh.stdin.end(command);
    });
  }

  async waitForSsh(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.child.exitCode !== null) throw new Error(`${this.options.name}: QEMU exited`);
      if ((await this.run('true', { timeoutMs: 10_000, logName: 'wait' })).code === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    throw new Error(`${this.options.name}: no SSH after ${timeoutMs / 1000} s`);
  }

  /** QEMU's own screenshot, for the log folder: what the desktop showed at that step. */
  /** A diagnostic, so a failure is logged and never fails the step. QEMU's own screendump has
   *  "no surface" under virgl, so the picture comes from the VNC server, which has the frames. */
  async screenshot(name: string): Promise<void> {
    // A windowed guest has no VNC, and screendump has no surface either: the window is the view.
    if (isWindowed) return;
    const file = path.join(this.log, `${name}.png`);
    try {
      const vnc = (await sendQmp(this.qmp, { execute: 'query-vnc' })) as { service?: string };
      const capture = ['--from', 'vncdotool', 'vncdo', '-s', `127.0.0.1::${vnc.service}`];
      const run = spawnSync('uvx', [...capture, 'capture', file], { timeout: 60_000 });
      if (run.status !== 0) throw new Error(run.stderr?.toString() || 'vncdo failed');
    } catch (err) {
      fs.appendFileSync(path.join(this.log, 'qemu.log'), `screenshot ${name}: ${String(err)}\n`);
    }
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null) return;
    this.child.kill('SIGTERM');
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 30_000);
    await this.exited;
    clearTimeout(timer);
  }
}

/** QMP answers a greeting first and then one `return` per command, with events in between. */
/** The command's `return`; a QMP that answers nothing within 10 s is an error, not a hang. */
async function sendQmp(socket: string, command: object): Promise<unknown> {
  const client = net.createConnection(socket);
  const queue = ['{"execute":"qmp_capabilities"}', JSON.stringify(command)];
  let buffered = '';
  let answer: unknown;
  const timer = setTimeout(() => client.destroy(new Error('QMP: no answer in 10 s')), 10_000);
  await new Promise<void>((resolve, reject) => {
    client.on('error', reject);
    client.on('data', (data) => {
      buffered += data.toString();
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        const message = JSON.parse(line) as { QMP?: unknown; return?: unknown; error?: unknown };
        if (message.error) return reject(new Error(`QMP: ${line}`));
        if (!message.QMP && message.return === undefined) continue;
        answer = message.return;
        const next = queue.shift();
        if (next === undefined) return client.end(resolve);
        client.write(`${next}\n`);
      }
    });
  }).finally(() => clearTimeout(timer));
  return answer;
}

export async function startVm(options: VmOptions): Promise<Vm> {
  const log = logDir(options.name);
  const qmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-qmp-')), 'qmp.sock');
  return new Vm(options, await getFreePort(), qmp, log);
}
