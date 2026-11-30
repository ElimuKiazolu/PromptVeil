/**
 * Writes src/core/addresses/street-words.generated.ts from the bundled word
 * lists (run after `npm run generate:wordlists`). A test fails while the
 * file differs from the lists.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { streetWordsFrom, streetWordsModule } from './street-words.ts';

const data = fileURLToPath(new URL('../public/data/', import.meta.url));
const target = fileURLToPath(
  new URL('../src/core/addresses/street-words.generated.ts', import.meta.url),
);
writeFileSync(target, streetWordsModule(streetWordsFrom(data)));
console.log(`wrote ${target}`);
