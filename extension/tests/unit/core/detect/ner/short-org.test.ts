import { describe, expect, it } from 'vitest';
import {
  isShortText,
  keepUnevidencedOrgs,
  ordinaryWordTest,
  SHORT_ORG_HIGH_SCORE,
} from '@/src/core/detect/ner/short-org.ts';
import { isFamilyNameIn } from '@/src/core/surrogate/words/infer.ts';
import { nameIndex } from '../../../word-lists.ts';
import { hasOrgWords } from '@/src/core/surrogate/org.ts';
import type { Detection } from '@/src/shared/entities.ts';

/** A detection of `value` in `text` (fictional names only). */
function found(
  text: string,
  value: string,
  over: Partial<Detection> = {},
): Detection {
  const start = text.indexOf(value);
  return {
    type: 'ORG',
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.8,
    validated: false,
    source: 'ner',
    status: 'confirmed',
    alternatives: [],
    ...over,
  };
}

const COMMON = new Set(['notes', 'plan', 'essay', 'outline', 'the', 'rota']);
const evidence = {
  hasOrgWords: (value: string) => hasOrgWords(value, undefined),
  isCommonWord: (word: string) => COMMON.has(word),
};
const kept = (text: string, detection: Detection): string | undefined =>
  keepUnevidencedOrgs(text, [detection], evidence)[0]?.kept;

describe('short saved texts', () => {
  it('are one line of at most 80 characters and 10 words', () => {
    expect(isShortText('Rota notes')).toBe(true);
    expect(isShortText('  Rota notes  ')).toBe(true);
    expect(isShortText('')).toBe(false);
    expect(isShortText('Rota\nnotes')).toBe(false);
    expect(isShortText('a'.repeat(81))).toBe(false);
    expect(
      isShortText('one two three four five six seven eight nine ten eleven'),
    ).toBe(false);
  });
});

describe('model-only organisations in short texts', () => {
  it('are kept without evidence (the live false block "Rota notes")', () => {
    expect(kept('Rota notes', found('Rota notes', 'Rota notes'))).toBe(
      'short-text',
    );
    // A high score alone is not enough when every word is common.
    expect(
      kept(
        'Essay Outline',
        found('Essay Outline', 'Essay Outline', { confidence: 0.99 }),
      ),
    ).toBe('short-text');
  });

  it('count with a legal form, a kind word, or a high score and an uncommon word', () => {
    const text = 'Notes on Pemberton Analytics Ltd';
    expect(kept(text, found(text, 'Pemberton Analytics Ltd'))).toBeUndefined();
    const kind = 'Hartwell Foundation budget';
    expect(kept(kind, found(kind, 'Hartwell Foundation'))).toBeUndefined();
    const bare = 'Corvane Logistics contract review';
    expect(
      kept(
        bare,
        found(bare, 'Corvane Logistics', {
          confidence: SHORT_ORG_HIGH_SCORE,
        }),
      ),
    ).toBeUndefined();
    expect(
      kept(
        bare,
        found(bare, 'Corvane Logistics', {
          confidence: SHORT_ORG_HIGH_SCORE - 0.01,
        }),
      ),
    ).toBe('short-text');
  });

  it('leave persons, rule types, other sources and long texts alone', () => {
    const text = 'Call with Dana Whitfield';
    const person = found(text, 'Dana Whitfield', { type: 'PERSON' });
    expect(kept(text, person)).toBeUndefined();
    const carried = found('Rota notes', 'Rota notes', { source: 'carried' });
    expect(kept('Rota notes', carried)).toBeUndefined();
    const possible = found('Rota notes', 'Rota notes', { status: 'possible' });
    expect(kept('Rota notes', possible)).toBeUndefined();
    const long =
      'Rota notes for the warehouse team, with the shifts for next week and the week after.';
    expect(kept(long, found(long, 'Rota notes'))).toBeUndefined();
  });
});

describe('ordinary words for the rule', () => {
  it("are list words that are not surnames of the writer's locales", () => {
    const index = nameIndex();
    // Rota is an Italian surname in the lists, an ordinary English word.
    expect(isFamilyNameIn(index, 'rota', ['it'])).toBe(true);
    expect(isFamilyNameIn(index, 'rota', ['en_GB'])).toBe(false);
    expect(isFamilyNameIn(index, 'hall', ['en_GB'])).toBe(true);
    // No locale known: every list counts (the safe side).
    expect(isFamilyNameIn(index, 'rota', [])).toBe(true);
    expect(isFamilyNameIn(index, 'notes', ['en_GB'])).toBe(false);
    const ordinary = ordinaryWordTest(
      new Set(['rota', 'hall', 'notes']),
      (word) => isFamilyNameIn(index, word, ['en_GB']),
    );
    expect(['rota', 'hall', 'notes', 'pemberton'].map(ordinary)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });
});
