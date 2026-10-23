import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';

// The agent-facing notes are written for any user who clones the repo: every link must resolve,
// and nothing in them may point at the original author's machine, name or private research.
const root = path.resolve(import.meta.dirname, '..');
const docs = execSync('git ls-files -co --exclude-standard', { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /(^|\/)(CLAUDE|AGENTS|ARCHITECTURE)\.md$/.test(f) && f !== 'CLAUDE.md');

const PERSONAL = /\bAlex\b|Alex's|\/home\/alex|developer\/[a-z-]+-research|~\/Projects/;

describe.each(docs)('%s', (doc) => {
  const text = fs.readFileSync(path.join(root, doc), 'utf8');
  const lines = text.split('\n');

  it('links only to files that exist', () => {
    const broken = lines.flatMap((line, i) =>
      [...line.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
        .map((m) => m[1])
        .filter((target) => !/^(https?:|mailto:)/.test(target))
        .filter((target) => !fs.existsSync(path.resolve(root, path.dirname(doc), target)))
        .map((target) => `${doc}:${i + 1}: ${target}`),
    );
    expect(broken).toEqual([]);
  });

  it('names no person, machine or folder outside the repo', () => {
    const hits = lines.flatMap((line, i) => (PERSONAL.test(line) ? [`${doc}:${i + 1}: ${line.slice(0, 80)}`] : []));
    expect(hits).toEqual([]);
  });

  it('stays under 400 lines', () => {
    expect(lines.length).toBeLessThan(400);
  });

  it.runIf(doc.endsWith('CLAUDE.md'))('has a Changing things table', () => {
    expect(text).toMatch(/^## Changing things$/m);
  });
});
