import fs from 'node:fs';
import path from 'node:path';

// The words themselves are private, so the list lives in git-ignored data/, a term per line; without it only the shipped rules run.
const TERMS_FILE = path.join(import.meta.dirname, 'data/private-terms.txt');
const terms = fs.existsSync(TERMS_FILE)
  ? fs
      .readFileSync(TERMS_FILE, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  : [];
const toPattern = (term) => `/${term.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/i`;

const config = {
  rules: [
    { id: '@secretlint/secretlint-rule-preset-recommend' },
    {
      id: '@secretlint/secretlint-rule-pattern',
      options: {
        patterns: [
          { name: 'JWT', patterns: ['/\\beyJ[\\w-]{8,}\\.eyJ[\\w-]{8,}/'] },
          ...(terms.length > 0 ? [{ name: 'private term', patterns: terms.map(toPattern) }] : []),
        ],
      },
    },
  ],
};

// secretlint loads its config with require(), which takes a module's default export only under this name.
export { config as 'module.exports' };
