import slop from 'eslint-plugin-no-comment-slop';

const upstream = slop.rules['max-comment-lines'];

// The rule reports by messageId, so restating meta.messages is the whole override.
const commentBudget = {
  ...upstream,
  meta: {
    ...upstream.meta,
    messages: {
      tooLong:
        'Comment is {{lines}} lines (max {{max}}). Say why in {{max}} lines, beside the decision. A reason that spans files or rests on a measurement goes to CLAUDE.md, with a one-line why left here. A test pins the what, not the why',
      sectionTooLong:
        'JSDoc section is {{lines}} lines (max {{max}}). Say why in {{max}} lines. A reason that spans files or rests on a measurement goes to CLAUDE.md, with a one-line why left here. A test pins the what, not the why',
    },
  },
};

/** CLAUDE.md's budget in the plugin's knobs: 1-2 lines, docstrings included. The
 *  module that scored best on intent recovery fit this budget on every comment. */
export const COMMENT_BUDGET = {
  max: 2,
  headerMax: 3,
  jsdocSectionMax: 3,
  exportDescriptionMax: 2,
  exportTagMax: 2,
};

export default commentBudget;
