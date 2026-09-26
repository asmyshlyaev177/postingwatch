// The rule stays plain JS because eslint.config.js imports it at lint time, where
// Node has no type stripping. This types it for tests/eslint-rules.test.ts alone.
declare const noPointerOnlyComment: import('eslint').Rule.RuleModule;
export default noPointerOnlyComment;
