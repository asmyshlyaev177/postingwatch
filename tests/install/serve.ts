// What a guest fetches from the host: install.sh or install.ps1, this working tree as the archives
// the installers download (and as a git repo for POSTINGWATCH_GIT=1, cloned over plain HTTP), and the
// files an unattended OS install reads.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { HOST_FROM_GUEST } from './vm.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
}

export interface PublishedTree {
  /** The scratch folder holding all of it, removed when the run ends. */
  dir: string;
  /** Server routes: the archive each installer downloads, and the git repo. */
  routes: Record<string, string>;
}

/** The working tree as it is, uncommitted and untracked files included, minus what git ignores:
 *  a run tests the installer being written, not the last commit. A scratch index keeps the
 *  checkout's own index and refs untouched. */
export function publishWorkingTree(): PublishedTree {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-tree-'));
  const env = {
    GIT_INDEX_FILE: path.join(scratch, 'index'),
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@test',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@test',
  };
  git(REPO_ROOT, ['add', '-A'], env);
  const commit = git(
    REPO_ROOT,
    ['commit-tree', git(REPO_ROOT, ['write-tree'], env), '-m', 'tree'],
    env,
  );
  const bare = path.join(scratch, 'postingwatch.git');
  git(scratch, ['init', '-q', '--bare', bare]);
  git(REPO_ROOT, ['push', '-q', bare, `${commit}:refs/heads/master`]);
  git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/master']);
  // The dumb HTTP protocol reads the refs from these index files.
  git(bare, ['update-server-info']);
  const tarGz = path.join(scratch, 'postingwatch.tar.gz');
  const zip = path.join(scratch, 'postingwatch.zip');
  // Under one top folder, as GitHub's archive/<ref> downloads are; -o names the format too.
  for (const file of [tarGz, zip]) {
    git(REPO_ROOT, ['archive', '--prefix=jobbot-test/', '-o', file, commit]);
  }
  return {
    dir: scratch,
    routes: { '/postingwatch.git': bare, '/postingwatch.tar.gz': tarGz, '/postingwatch.zip': zip },
  };
}

export interface FileServer {
  /** The base URL as the guest reaches it. */
  url: string;
  close(): Promise<void>;
}

/** The file a URL names: a route to a file serves only that file, a route to a directory serves
 *  what is inside it, and nothing else is reachable. */
function resolveRoute(routes: Record<string, string>, url: string): string | null {
  const prefix = Object.keys(routes).find((p) => url === p || url.startsWith(`${p}/`));
  const target = prefix === undefined ? undefined : routes[prefix];
  if (!prefix || !target) return null;
  if (url === prefix) return target;
  const file = path.join(target, url.slice(prefix.length));
  return path.relative(target, file).startsWith('..') ? null : file;
}

export async function serveFiles(routes: Record<string, string>): Promise<FileServer> {
  const server = http.createServer((req, res) => {
    const file = resolveRoute(routes, decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/'));
    if (!file || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.statusCode = 404;
      return res.end();
    }
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${HOST_FROM_GUEST}:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export const INSTALLER = path.join(REPO_ROOT, 'install.sh');
export const WINDOWS_INSTALLER = path.join(REPO_ROOT, 'install.ps1');
