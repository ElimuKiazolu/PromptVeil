/**
 * Writes public/lists/public-names.json (the shipped list of well-known
 * public names) from opendata/public-names/public-names.json and the stand-in
 * name index (public/data/names.json; see scripts/public-names.ts). A test
 * fails while the file differs from what this produces.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildPublicNameList,
  knownNamesFrom,
  type ExtractedPublicNames,
} from './public-names.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const extracted = JSON.parse(
  readFileSync(at('../opendata/public-names/public-names.json'), 'utf8'),
) as ExtractedPublicNames;
const index = JSON.parse(
  readFileSync(at('../public/data/names.json'), 'utf8'),
) as { groups: Record<string, string> };
const { list, stats } = buildPublicNameList(extracted, knownNamesFrom(index));
const text = `${JSON.stringify(list)}\n`;
writeFileSync(at('../public/lists/public-names.json'), text);
console.log(
  `public-names.json: ${stats.people.toString()} people, ${stats.organisations.toString()} organisations (${stats.commonDropped.toString()} common-looking people names below the stricter threshold left out), ${text.length.toString()} bytes`,
);
