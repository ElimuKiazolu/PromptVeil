/**
 * Common words of the languages Faker has word lists for (en, de, fr,
 * pt_BR, id_ID): adjectives, adverbs, conjunctions, interjections, nouns,
 * prepositions and verbs, single words, lower case, sorted. Carry-over
 * (core/detect/carried.ts) never masks a single-word value that is one of
 * them, so an organisation called "Harvest" cannot mask the word "harvest".
 * Written to public/lists/common-words.json by `npm run generate:common-words`;
 * a test fails while the file differs from the installed Faker's lists.
 */
import { allLocales } from '@faker-js/faker';

export const COMMON_WORD_LANGUAGES = [
  'en',
  'de',
  'fr',
  'pt_BR',
  'id_ID',
] as const;

export interface CommonWordList {
  version: 1;
  words: Record<string, string[]>;
}

const SINGLE_WORD = /^[\p{L}'’-]+$/u;

export function commonWordList(): CommonWordList {
  const words: Record<string, string[]> = {};
  for (const language of COMMON_WORD_LANGUAGES) {
    const lists = allLocales[language].word ?? {};
    const set = new Set<string>();
    for (const list of Object.values(lists)) {
      for (const word of list as readonly string[]) {
        const lower = word.toLowerCase();
        if (SINGLE_WORD.test(lower)) set.add(lower);
      }
    }
    words[language] = [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return { version: 1, words };
}
