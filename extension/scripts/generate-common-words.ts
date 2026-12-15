/**
 * Writes public/lists/common-words.json and public/lists/ordinary-words.json
 * (see scripts/common-words.ts).
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commonWordList, ordinaryWordList } from './common-words.ts';

const lists = fileURLToPath(new URL('../public/lists/', import.meta.url));
const common = commonWordList();
const ordinary = ordinaryWordList();
writeFileSync(`${lists}common-words.json`, `${JSON.stringify(common)}\n`);
writeFileSync(`${lists}ordinary-words.json`, `${JSON.stringify(ordinary)}\n`);
console.log(
  [
    ...Object.entries(common.words).map(
      ([language, words]) => `${language} ${words.length.toString()}`,
    ),
    ...Object.entries(ordinary.words).map(
      ([language, words]) => `ordinary ${language} ${words.length.toString()}`,
    ),
  ].join(', '),
);
