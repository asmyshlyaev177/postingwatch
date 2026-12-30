import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '@postingwatch/core/paths';

const MANIFESTS = ['package.json', 'packages/*/package.json', 'scripts/*/package.json'];

const scripts = fs.globSync(MANIFESTS, { cwd: repoRoot }).flatMap((file) =>
  Object.entries(
    (
      JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8')) as {
        scripts?: Record<string, string>;
      }
    ).scripts ?? {},
  ).map(([name, command]) => ({ file, name, command })),
);

describe('package scripts', () => {
  it('are found', () => {
    expect(scripts.map(({ name }) => name)).toContain('start');
  });

  // What cmd.exe, which runs them on Windows, takes literally or refuses.
  it.each(scripts)('$file $name has no syntax of sh alone', ({ command }) => {
    expect(command).not.toMatch(/\$|`|'|;|(^|&&\s*)\w+=/);
  });
});
