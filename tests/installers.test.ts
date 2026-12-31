import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');

describe.each(['install.sh', 'install.ps1'])('%s', (installer) => {
  it('downloads from the repository the README installs it from', () => {
    const [, repo] = read('README.md').match(
      new RegExp(
        `raw\\.githubusercontent\\.com/([\\w-]+/[\\w-]+)/main/${installer.replace('.', '\\.')}`,
      ),
    )!;
    const sources = [
      ...read(installer).matchAll(
        /https:\/\/github\.com\/(asmyshlyaev177\/[\w-]+)(\.git|\/archive\/)/g,
      ),
    ];

    expect(sources.map(([, source, kind]) => [source, kind])).toEqual([
      [repo, '.git'],
      [repo, '/archive/'],
    ]);
  });
});
