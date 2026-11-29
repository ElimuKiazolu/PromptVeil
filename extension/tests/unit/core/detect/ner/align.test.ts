import { describe, expect, it } from 'vitest';
import { alignTokens, NerAlignmentError } from '@/src/core/detect/ner/align.ts';
import { characterVocab, tokenize } from './wordpiece.ts';

/** Invisible characters, written by code point so the source stays readable. */
const BOM = String.fromCodePoint(0xfeff);
const ZWSP = String.fromCodePoint(0x200b);
const NBSP = String.fromCodePoint(0xa0);
const SHY = String.fromCodePoint(0xad);

const VOCAB = characterVocab([
  'Dana',
  'Whit',
  '##field',
  'from',
  'New',
  'York',
  'Ren',
  '##ée',
  'Li',
  'Wen',
  '##hao',
  'Ana',
]);

function covered(text: string): string[] {
  return alignTokens(text, tokenize(VOCAB, text)).map((t) =>
    text.slice(t.start, t.end),
  );
}

describe('alignTokens', () => {
  it('maps word pieces to exact spans of the text', () => {
    const text = 'Dana Whitfield from New York.';
    const spans = alignTokens(text, tokenize(VOCAB, text));
    expect(spans.map((s) => [s.piece, s.start, s.end, s.continuation])).toEqual(
      [
        ['Dana', 0, 4, false],
        ['Whit', 5, 9, false],
        ['##field', 9, 14, true],
        ['from', 15, 19, false],
        ['New', 20, 23, false],
        ['York', 24, 28, false],
        ['.', 28, 29, false],
      ],
    );
  });

  it('keeps accents and case (cased vocabulary, no accent removal)', () => {
    expect(covered('Renée')).toEqual(['Ren', 'ée']);
  });

  it('skips characters the tokenizer removes, also inside a word', () => {
    // Zero-width space inside a name, a BOM before it, a no-break space after.
    const text = `${BOM}Whit${ZWSP}field${NBSP}Dana`;
    const spans = alignTokens(text, tokenize(VOCAB, text));
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual([
      'Whit',
      'field',
      'Dana',
    ]);
    // The continuation starts after the removed character; a span over both
    // pieces still covers it.
    expect(spans[1]?.start).toBe(6);
  });

  it('gives an [UNK] the whole word it stands for', () => {
    const text = 'Ana 🙂🙂 Dana';
    expect(covered(text)).toEqual(['Ana', '🙂🙂', 'Dana']);
  });

  it('gives an [UNK] one punctuation mark or one CJK character', () => {
    const vocab = new Set(['Ana', 'x']);
    const text = 'Ana“x';
    const spans = alignTokens(text, ['Ana', '[UNK]', 'x']);
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual([
      'Ana',
      '“',
      'x',
    ]);
    expect(tokenize(vocab, text)).toEqual(['Ana', '[UNK]', 'x']);
    const cjk = '李文浩';
    expect(
      alignTokens(cjk, ['[UNK]', '[UNK]', '[UNK]']).map((s) => s.end),
    ).toEqual([1, 2, 3]);
  });

  it('treats a word longer than 100 characters as one [UNK]', () => {
    const long = 'a'.repeat(120);
    const text = `Dana ${long} York`;
    expect(covered(text)).toEqual(['Dana', long, 'York']);
  });

  it('matches a literal [UNK] typed in the text', () => {
    const text = 'Dana [UNK] York';
    expect(
      alignTokens(text, ['Dana', '[UNK]', 'York']).map((s) => [s.start, s.end]),
    ).toEqual([
      [0, 4],
      [5, 10],
      [11, 15],
    ]);
  });

  it('handles CRLF, tabs and astral characters', () => {
    const text = 'Dana\r\n\tLi 𝐀 Wenhao';
    expect(covered(text)).toEqual(['Dana', 'Li', '𝐀', 'Wen', 'hao']);
  });

  it('fails when a piece is not in the text', () => {
    expect(() => alignTokens('Dana York', ['Dana', 'Paris'])).toThrow(
      NerAlignmentError,
    );
    expect(() => alignTokens('Dana', ['Dana', 'York'])).toThrow(
      NerAlignmentError,
    );
    expect(() => alignTokens('Dana York', ['Dana'])).toThrow(NerAlignmentError);
    // A continuation cannot jump over a space.
    expect(() => alignTokens('Whit field', ['Whit', '##field'])).toThrow(
      NerAlignmentError,
    );
  });

  it('aligns generated texts exactly (seeded)', () => {
    const parts = [
      'Dana',
      'Whitfield',
      'Renée',
      '🙂',
      ZWSP,
      ' ',
      '  ',
      '\n',
      ',',
      '.',
      '李',
      'xyz',
      '-',
      'a'.repeat(105),
      SHY,
      'Li',
    ];
    let seed = 20261129;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    for (let run = 0; run < 300; run += 1) {
      let text = '';
      const count = 1 + (next() % 30);
      for (let i = 0; i < count; i += 1)
        text += parts[next() % parts.length] ?? '';
      const spans = alignTokens(text, tokenize(VOCAB, text));
      let last = 0;
      for (const span of spans) {
        expect(span.start).toBeGreaterThanOrEqual(last);
        expect(span.end).toBeGreaterThan(span.start);
        last = span.end;
      }
    }
  });
});
