/**
 * A small BERT-style tokenizer for tests, following the rules of the model's
 * tokenizer (BertNormalizer with clean-up and CJK padding, no lowercasing;
 * BertPreTokenizer; WordPiece with "##" and [UNK], 100-character words).
 * It lets alignment and windows be tested on realistic piece sequences
 * without the model files.
 */
import {
  isPaddedCjk,
  isPunctuation,
  isRemoved,
  isSpace,
} from '@/src/core/detect/ner/align.ts';

export function bertWords(text: string): string[] {
  let cleaned = '';
  for (const char of text) {
    if (isRemoved(char)) continue;
    cleaned += isSpace(char) ? ' ' : char;
  }
  const words: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current !== '') words.push(current);
    current = '';
  };
  for (const char of cleaned) {
    if (char === ' ') {
      flush();
    } else if (isPunctuation(char) || isPaddedCjk(char)) {
      flush();
      words.push(char);
    } else {
      current += char;
    }
  }
  flush();
  return words;
}

export function wordPiece(vocab: ReadonlySet<string>, word: string): string[] {
  if (Array.from(word).length > 100) return ['[UNK]'];
  const pieces: string[] = [];
  let start = 0;
  while (start < word.length) {
    let end = word.length;
    let found: string | null = null;
    while (end > start) {
      const sub = (start > 0 ? '##' : '') + word.slice(start, end);
      if (vocab.has(sub)) {
        found = sub;
        break;
      }
      end -= 1;
    }
    if (found === null) return ['[UNK]'];
    pieces.push(found);
    start = end;
  }
  return pieces;
}

/** Every character as a piece and continuation, so only odd input is [UNK]. */
export function characterVocab(extra: readonly string[] = []): Set<string> {
  const vocab = new Set<string>(extra);
  const ranges = [
    [0x21, 0x7e],
    [0xc0, 0x17f],
    [0x4e00, 0x4e50],
  ];
  for (const [from, to] of ranges) {
    for (let cp = from ?? 0; cp <= (to ?? 0); cp += 1) {
      const char = String.fromCodePoint(cp);
      vocab.add(char);
      vocab.add(`##${char}`);
    }
  }
  return vocab;
}

export function tokenize(vocab: ReadonlySet<string>, text: string): string[] {
  return bertWords(text).flatMap((word) => wordPiece(vocab, word));
}

/** The interim model's labels, in its output order. */
export const LABELS = [
  'O',
  'B-PER',
  'I-PER',
  'B-ORG',
  'I-ORG',
  'B-LOC',
  'I-LOC',
  'B-MISC',
  'I-MISC',
];
