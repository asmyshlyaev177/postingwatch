// A comment that opens with "see X" carries no reason of its own; an agent reading the
// file without X learns nothing. Measured in developer/intent-research/findings.md.
const POINTER =
  /^(?:@?see|cf\.?|refer(?:s)? to|(?:described|documented|explained|discussed) in|details in)\b/i;

const commentText = (comment) =>
  comment.value
    .replace(/^\*+/, '')
    .replace(/^\s*\*\s?/gm, '')
    .trim();

const noPointerOnlyComment = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow a comment that opens with a pointer instead of the reason' },
    schema: [],
    messages: {
      pointerFirst:
        'Comment opens with a pointer. State the reason here in 1-2 lines; "see ..." may follow it, not replace it',
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (POINTER.test(commentText(comment))) {
            context.report({ loc: comment.loc, messageId: 'pointerFirst' });
          }
        }
      },
    };
  },
};

export default noPointerOnlyComment;
