/**
 * English ordinary words from SCOWL (source "scowl" in
 * opendata/sources.json) into opendata/common-words/en.json, and its
 * checksum into sources.json ("commonWords"). Owner (P8.3 fix): the word
 * lists of sizes up to about 50 (common words; 55 is taken, from Alan
 * Beale's public-domain 2of4brif list, as it holds everyday British words
 * such as "rota" that 50 lacks) of every English spelling
 * (english, american, british, british_z, canadian, australian), category
 * "words" only: proper names, abbreviations, contractions and capitalised
 * words ("upper") are left out, so surnames and organisation-like words do
 * not count as ordinary; possessives ("dog's") are left out too. SCOWL
 * writes the lists in ISO-8859-1. Lower case, sorted, one per line.
 *
 * Run after `npm run opendata:fetch`; then `npm run generate:common-words`.
 *
 * Usage: npm run opendata:common-words
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMON_WORDS, rawFile, readSources, writeSources } from './sources.ts';
import { readTarGz } from './tar.ts';

const SOURCE = 'scowl';
const ARCHIVE = 'scowl-2020.12.07.tar.gz';
const SPELLINGS = [
  'english',
  'american',
  'british',
  'british_z',
  'canadian',
  'australian',
];
export const SCOWL_SIZES = [10, 20, 35, 40, 50, 55];
/** Letters, with inner hyphens; no apostrophes (possessives, elisions). */
const WORD = /^\p{L}+(?:-\p{L}+)*$/u;

const wanted = new Set(
  SPELLINGS.flatMap((spelling) =>
    SCOWL_SIZES.map((size) => `final/${spelling}-words.${size.toString()}`),
  ),
);
const words = new Set<string>();
let files = 0;
for (const entry of readTarGz(readFileSync(rawFile(SOURCE, ARCHIVE)))) {
  const name = entry.name.replace(/^[^/]+\//u, '');
  if (!wanted.has(name)) continue;
  files += 1;
  for (const line of entry.data.toString('latin1').split('\n')) {
    const word = line.trim();
    if (WORD.test(word)) words.add(word.toLowerCase());
  }
}
if (files === 0) throw new Error('no SCOWL word lists in the archive');
const sorted = [...words].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const text = `{"version":1,"source":"${SOURCE}","sizes":${JSON.stringify(SCOWL_SIZES)},\n"words":[\n${sorted
  .map((word) => JSON.stringify(word))
  .join(',\n')}\n]}\n`;
mkdirSync(COMMON_WORDS, { recursive: true });
writeFileSync(join(COMMON_WORDS, 'en.json'), text);
const sources = readSources();
sources.commonWords = { en: createHash('sha256').update(text).digest('hex') };
writeSources(sources);
console.log(
  `en.json: ${sorted.length.toString()} words from ${files.toString()} lists, ${text.length.toString()} bytes`,
);
