/**
 * Common words of the languages Faker has word lists for (en, de, fr,
 * pt_BR, id_ID): adjectives, adverbs, conjunctions, interjections, nouns,
 * prepositions and verbs, single words, lower case, sorted. Carry-over
 * (core/detect/carried.ts) never masks a single-word value that is one of
 * them, so an organisation called "Harvest" cannot mask the word "harvest".
 * Written to public/lists/common-words.json by `npm run generate:common-words`;
 * a test fails while the file differs from the installed Faker's lists.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

const ORDINARY = fileURLToPath(
  new URL('../opendata/common-words/', import.meta.url),
);

/**
 * Ordinary words by language from SCOWL (opendata/common-words/, see
 * scripts/opendata/common-words.ts), shipped apart as
 * public/lists/ordinary-words.json for the short-text organisation rule
 * only (carry-over and the name lists keep the Faker lists).
 */
export function ordinaryWordList(): CommonWordList {
  return { version: 1, words: ordinaryWords() };
}

/** The extracted ordinary-word lists, by language. */
function ordinaryWords(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const file of readdirSync(ORDINARY).sort()) {
    if (!file.endsWith('.json')) continue;
    const parsed = JSON.parse(readFileSync(`${ORDINARY}${file}`, 'utf8')) as {
      words: string[];
    };
    out[file.slice(0, -'.json'.length)] = parsed.words;
  }
  return out;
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
