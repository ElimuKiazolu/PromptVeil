/** Writes public/lists/common-words.json (see scripts/common-words.ts). */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commonWordList } from './common-words.ts';

const target = fileURLToPath(
  new URL('../public/lists/common-words.json', import.meta.url),
);
const list = commonWordList();
writeFileSync(target, `${JSON.stringify(list)}\n`);
console.log(
  Object.entries(list.words)
    .map(([language, words]) => `${language} ${words.length.toString()}`)
    .join(', '),
);
