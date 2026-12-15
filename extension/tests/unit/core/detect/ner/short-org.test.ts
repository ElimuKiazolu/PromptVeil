import { describe, expect, it } from 'vitest';
import {
  isShortText,
  keepUnevidencedOrgs,
  SHORT_ORG_HIGH_SCORE,
} from '@/src/core/detect/ner/short-org.ts';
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
