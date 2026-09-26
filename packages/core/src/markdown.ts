import { Lexer, type Token } from 'marked';

const blockText = (tokens: Token[]): string => tokens.map(tokenText).filter(Boolean).join('\n');
const inlineText = (tokens: Token[]): string => tokens.map(tokenText).join('');

function tokenText(token: Token): string {
  switch (token.type) {
    case 'list':
      return blockText(token.items);
    case 'list_item':
    case 'blockquote':
      return blockText(token.tokens ?? []);
    case 'br':
      return '\n';
    case 'image':
    case 'space':
    case 'hr':
    case 'def':
      return '';
    default:
      if ('tokens' in token && token.tokens) return inlineText(token.tokens);
      return 'text' in token ? token.text : '';
  }
}

/** The words of a markdown description, one line per block: no syntax, no link targets. */
export const markdownToText = (markdown: string): string =>
  blockText(Lexer.lex(markdown, { gfm: false }));
