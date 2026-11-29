/**
 * Maps the model tokenizer's WordPiece tokens back to exact character spans
 * of the original text (the tokenizer reports no offsets).
 *
 * The model's tokenizer (BERT, cased) changes the text only in ways that keep
 * every token a literal piece of it:
 * - clean-up removes NUL, U+FFFD and control, format, private-use and
 *   surrogate code points, and turns every whitespace character into a space;
 * - CJK characters get spaces around them, so each is a word of its own;
 * - words are split at whitespace and around each punctuation character;
 * - WordPiece splits each word into pieces, later ones marked "##"; a word it
 *   cannot split, or one longer than 100 characters, becomes one "[UNK]".
 * No lowercasing and no accent removal (the vocabulary is cased).
 *
 * So the pieces appear in the original in order, separated only by skipped
 * characters. Alignment walks the text once; a piece that does not match is
 * an error (the caller blocks rather than guess where names are).
 */

export interface TokenSpan {
  /** The tokenizer's piece as written ("##" kept for continuations). */
  readonly piece: string;
  readonly start: number;
  readonly end: number;
  /** True for a "##" piece: it continues the previous token's word. */
  readonly continuation: boolean;
}

export class NerAlignmentError extends Error {
  override readonly name = 'NerAlignmentError';
}

export const UNKNOWN_TOKEN = '[UNK]';
const CONTINUATION = '##';
// Unicode punctuation plus every ASCII symbol, as the tokenizer splits them.
const PUNCTUATION = /^[\p{P}\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]$/u;
const REMOVED = /^[\p{Cc}\p{Cf}\p{Co}\p{Cs}]$/u;
const SPACE = /^\s$/u;

/** A code point the tokenizer drops before splitting into words. */
export function isRemoved(char: string): boolean {
  if (char === '\t' || char === '\n' || char === '\r') return false;
  const cp = char.codePointAt(0) ?? 0;
  return cp === 0 || cp === 0xfffd || REMOVED.test(char);
}

/** A code point that ends a word: whitespace (after clean-up). */
export function isSpace(char: string): boolean {
  return SPACE.test(char);
}

export function isPunctuation(char: string): boolean {
  return PUNCTUATION.test(char);
}

/** The CJK ranges the tokenizer pads with spaces (BMP only, as it checks). */
export function isPaddedCjk(char: string): boolean {
  if (char.length !== 1) return false;
  const cp = char.charCodeAt(0);
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff)
  );
}

function codePointAt(text: string, index: number): string {
  const cp = text.codePointAt(index);
  return cp === undefined ? '' : String.fromCodePoint(cp);
}

/**
 * Aligns `pieces` (the tokenizer's output for `text`, without special
 * tokens) to `text`. Throws NerAlignmentError when a piece is not where the
 * tokenizer's rules put it.
 */
export function alignTokens(
  text: string,
  pieces: readonly string[],
): TokenSpan[] {
  const spans: TokenSpan[] = [];
  let cursor = 0;

  /** Skips characters between pieces: removed ones, and spaces unless inside a word. */
  const skip = (allowSpace: boolean): void => {
    while (cursor < text.length) {
      const char = codePointAt(text, cursor);
      if (isRemoved(char) || (allowSpace && isSpace(char))) {
        cursor += char.length;
      } else {
        return;
      }
    }
  };

  for (const piece of pieces) {
    const continuation = piece.startsWith(CONTINUATION) && piece.length > 2;
    skip(!continuation);
    if (cursor >= text.length) {
      throw new NerAlignmentError('token past the end of the text');
    }
    const start = cursor;
    if (piece === UNKNOWN_TOKEN && !text.startsWith(UNKNOWN_TOKEN, cursor)) {
      cursor = endOfUnknownWord(text, cursor);
    } else {
      const body = continuation ? piece.slice(CONTINUATION.length) : piece;
      let i = 0;
      while (i < body.length) {
        if (cursor >= text.length) {
          throw new NerAlignmentError('token past the end of the text');
        }
        const char = codePointAt(text, cursor);
        const expected = codePointAt(body, i);
        if (char === expected) {
          cursor += char.length;
          i += expected.length;
        } else if (i > 0 && isRemoved(char)) {
          // Removed characters inside a word (e.g. a zero-width space).
          cursor += char.length;
        } else {
          throw new NerAlignmentError('token does not match the text');
        }
      }
    }
    spans.push({ piece, start, end: cursor, continuation });
  }
  skip(true);
  if (cursor < text.length) {
    throw new NerAlignmentError('text left over after the last token');
  }
  return spans;
}

/** "[UNK]" stands for one whole word: a punctuation mark, a CJK character, or a run up to the next one or a space. */
function endOfUnknownWord(text: string, from: number): number {
  const first = codePointAt(text, from);
  if (isPunctuation(first) || isPaddedCjk(first)) return from + first.length;
  let cursor = from;
  let end = from;
  while (cursor < text.length) {
    const char = codePointAt(text, cursor);
    if (isSpace(char) || isPunctuation(char) || isPaddedCjk(char)) break;
    cursor += char.length;
    // A removed character only extends the word if more of it follows.
    if (!isRemoved(char)) end = cursor;
  }
  return end;
}
