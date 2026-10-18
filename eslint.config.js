import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import commentBudget, { COMMENT_BUDGET } from './.eslint/comment-budget.js';
import noPointerOnlyComment from './.eslint/no-pointer-only-comment.js';

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    plugins: {
      local: {
        rules: {
          'comment-budget': commentBudget,
          'no-pointer-only-comment': noPointerOnlyComment,
        },
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'local/comment-budget': ['error', COMMENT_BUDGET],
      'local/no-pointer-only-comment': 'error',
    },
  },
  {
    files: ['**/tests/**'],
    rules: { 'local/comment-budget': 'off' },
  },
  {
    files: ['packages/fetcher/audio-extension/**'],
    languageOptions: { globals: { chrome: 'readonly' } },
  },
  {
    // data/ is runtime state, browser profiles and their extensions' bundles among it.
    ignores: ['**/dist/', '**/node_modules/', 'tests/e2e/fixture-app/', 'data/'],
  },
];
