import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { commonWordList } from '../../../../scripts/common-words.ts';

describe('common-word list (public/lists/common-words.json)', () => {
  it('matches the installed Faker word lists (npm run generate:common-words)', () => {
    const shipped: unknown = JSON.parse(
      readFileSync(
        new URL('../../../../public/lists/common-words.json', import.meta.url),
        'utf8',
      ),
    );
    expect(shipped).toEqual(commonWordList());
  });

  it('holds single lower-case words only', () => {
    for (const words of Object.values(commonWordList().words)) {
      for (const word of words) {
        expect(word).toBe(word.toLowerCase());
        expect(word).not.toMatch(/\s/u);
      }
    }
  });
});
