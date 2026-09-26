import { RuleTester } from 'eslint';
import { it } from 'vitest';
import noPointerOnlyComment from '../.eslint/no-pointer-only-comment.js';

const tester = new RuleTester({ languageOptions: { ecmaVersion: 2022, sourceType: 'module' } });

it('flags a comment that opens with a pointer and allows one that leads with the reason', () => {
  tester.run('no-pointer-only-comment', noPointerOnlyComment, {
    valid: [
      '// Still 1 on purpose: 52 of 4242 profiles reached 2, so 2 answers nothing. See CLAUDE.md\nconst x = 1;',
      '/** Outside the breaker: the popup asks twice a minute and must not go blank. See CLAUDE.md */\nexport const y = 2;',
      '// eslint-disable-next-line no-console\nconsole.log(1);',
      '// seen values are skipped\nconst seen = new Set();',
    ],
    invalid: [
      { code: '// see CLAUDE.md\nconst x = 1;', errors: [{ messageId: 'pointerFirst' }] },
      { code: '// See "Revalidation" in ../prefetch/CLAUDE.md.\nconst x = 1;', errors: [{ messageId: 'pointerFirst' }] },
      { code: '/**\n * Described in the README.\n */\nexport const y = 2;', errors: [{ messageId: 'pointerFirst' }] },
      { code: '/** @see CLAUDE.md */\nexport const z = 3;', errors: [{ messageId: 'pointerFirst' }] },
    ],
  });
});
