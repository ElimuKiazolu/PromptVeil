import { describe, expect, it } from 'vitest';
import { alignTokens } from '@/src/core/detect/ner/align.ts';
import { sentenceBoundaries } from '@/src/core/detect/ner/sentences.ts';
import { planWindows, type NerWindow } from '@/src/core/detect/ner/windows.ts';
import { characterVocab, tokenize } from './wordpiece.ts';

const VOCAB = characterVocab([
  'Dana',
  'met',
  'Li',
  'in',
  'York',
  'Whit',
  '##field',
]);

function plan(
  text: string,
  maxCoreTokens: number,
  contextTokens: number,
): {
  windows: NerWindow[];
  tokens: ReturnType<typeof alignTokens>;
} {
  const tokens = alignTokens(text, tokenize(VOCAB, text));
  return {
    tokens,
    windows: planWindows(tokens, sentenceBoundaries(text), {
      maxCoreTokens,
      contextTokens,
    }),
  };
}

function checkCover(windows: readonly NerWindow[], count: number): void {
  // Cores cover every token exactly once, in order.
  let next = 0;
  for (const w of windows) {
    expect(w.coreStart).toBe(next);
    expect(w.coreEnd).toBeGreaterThan(w.coreStart);
    expect(w.start).toBeLessThanOrEqual(w.coreStart);
    expect(w.end).toBeGreaterThanOrEqual(w.coreEnd);
    next = w.coreEnd;
  }
  expect(next).toBe(count);
}

describe('planWindows', () => {
  it('puts a short text in one window without context', () => {
    const { windows, tokens } = plan('Dana met Li in York.', 256, 64);
    expect(windows).toEqual([
      { start: 0, end: tokens.length, coreStart: 0, coreEnd: tokens.length },
    ]);
  });

  it('packs whole sentences and adds the neighbouring sentences as context', () => {
    // Sentences of 6 tokens each ("Dana met Li in York ."), cores of up to 12.
    const text = Array.from({ length: 5 }, () => 'Dana met Li in York.').join(
      ' ',
    );
    const { windows, tokens } = plan(text, 12, 3);
    expect(tokens).toHaveLength(30);
    checkCover(windows, 30);
    expect(windows.map((w) => [w.coreStart, w.coreEnd])).toEqual([
      [0, 12],
      [12, 24],
      [24, 30],
    ]);
    // Context: 3 tokens from the sentence before and after.
    expect(windows[1]).toMatchObject({ start: 9, end: 27 });
    expect(windows[0]).toMatchObject({ start: 0, end: 15 });
    expect(windows[2]).toMatchObject({ start: 21, end: 30 });
  });

  it('cuts a long sentence at word starts, with overlap between its parts', () => {
    const text = `${Array.from({ length: 20 }, () => 'Whitfield').join(' ')}.`;
    const { windows, tokens } = plan(text, 7, 4);
    checkCover(windows, tokens.length);
    for (const w of windows) {
      expect(tokens[w.start]?.continuation).toBe(false);
      expect(tokens[w.coreStart]?.continuation).toBe(false);
      const after = tokens[w.end];
      expect(after?.continuation ?? false).toBe(false);
      expect(w.coreEnd - w.coreStart).toBeLessThanOrEqual(7);
    }
    // Inner parts see context on both sides.
    expect(windows[1]?.start).toBeLessThan(windows[1]?.coreStart ?? 0);
  });

  it('keeps every window within the model limit for long generated texts', () => {
    const words = [
      'Dana',
      'Whitfield',
      'met',
      'Li',
      'in',
      'York.',
      'York!',
      'x\n',
      'Whitfield,',
    ];
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    for (let run = 0; run < 50; run += 1) {
      const text = Array.from(
        { length: 50 + (next() % 800) },
        () => words[next() % words.length],
      ).join(' ');
      const { windows, tokens } = plan(text, 256, 64);
      checkCover(windows, tokens.length);
      for (const w of windows)
        expect(w.end - w.start + 2).toBeLessThanOrEqual(512);
    }
  });

  it('rejects invalid options', () => {
    expect(() =>
      planWindows([], [], { maxCoreTokens: 0, contextTokens: 0 }),
    ).toThrow(RangeError);
  });
});
