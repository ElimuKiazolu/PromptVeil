/**
 * Extracts the public-name lists from the QLever query results in
 * opendata/raw/wikidata-public/ into opendata/public-names/public-names.json and
 * records its checksum in opendata/sources.json (see scripts/public-names.ts).
 * Run after `npm run opendata:fetch`; then `npm run generate:public-names`.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { extractRows, type ExtractedPublicNames } from '../public-names.ts';
import { PUBLIC_NAMES, rawFile, readSources, writeSources } from './sources.ts';

const extracted: ExtractedPublicNames = {
  version: 1,
  people: extractRows(
    readFileSync(rawFile('wikidata-public', 'public-people.tsv'), 'utf8'),
    'people',
  ),
  organisations: extractRows(
    readFileSync(
      rawFile('wikidata-public', 'public-organisations.tsv'),
      'utf8',
    ),
    'organisations',
  ),
};
// One entry per line, so a refresh shows as a readable diff.
const text = `{"version":1,\n"people":[\n${extracted.people
  .map((entry) => JSON.stringify(entry))
  .join(',\n')}\n],\n"organisations":[\n${extracted.organisations
  .map((entry) => JSON.stringify(entry))
  .join(',\n')}\n]}\n`;
writeFileSync(PUBLIC_NAMES, text);
const sources = readSources();
sources.publicNames = createHash('sha256').update(text).digest('hex');
writeSources(sources);
console.log(
  `public-names.json: ${extracted.people.length.toString()} people names, ${extracted.organisations.length.toString()} organisation names, ${text.length.toString()} bytes`,
);
