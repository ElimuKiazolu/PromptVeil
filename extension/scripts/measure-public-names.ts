/**
 * How often an ordinary (fictional) name would be wrongly kept as "public":
 * for every bundled locale, 1,000 seeded names made of a given name and a
 * family name from the stand-in word lists, checked against the public-name
 * list built without and with the stricter common-name threshold
 * (scripts/public-names.ts). Prints the rates and the colliding names.
 *
 * Usage: node scripts/measure-public-names.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { publicNameKey } from '../src/core/detect/public-names.ts';
import {
  buildPublicNameList,
  knownNamesFrom,
  type ExtractedPublicNames,
} from './public-names.ts';

const SAMPLES = 1000;
const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const extracted = JSON.parse(
  readFileSync(at('../opendata/public-names/public-names.json'), 'utf8'),
) as ExtractedPublicNames;
const known = knownNamesFrom(
  JSON.parse(readFileSync(at('../public/data/names.json'), 'utf8')) as {
    groups: Record<string, string>;
  },
);
const loose = new Set(
  buildPublicNameList(extracted, known, { strict: false }).list.people,
);
const strict = new Set(buildPublicNameList(extracted, known).list.people);

/** mulberry32: a small seeded generator, enough for sampling. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface LocaleFile {
  locale: string;
  given: { female: string[]; male: string[]; neutral?: string[] };
  family: { any: string[]; female?: string[]; male?: string[] };
}

let total = 0;
let looseHits = 0;
let strictHits = 0;
const examples = new Map<string, string[]>();
const rows: string[] = [];
const dir = at('../public/data/');
for (const file of readdirSync(dir).sort()) {
  if (!file.endsWith('.json') || file === 'names.json') continue;
  const data = JSON.parse(readFileSync(`${dir}${file}`, 'utf8')) as LocaleFile;
  const given = [
    ...data.given.female,
    ...data.given.male,
    ...(data.given.neutral ?? []),
  ];
  const family = [
    ...data.family.any,
    ...(data.family.male ?? []),
    ...(data.family.female ?? []),
  ];
  if (given.length === 0 || family.length === 0) continue;
  const next = seeded(20261130);
  let l = 0;
  let s = 0;
  for (let i = 0; i < SAMPLES; i += 1) {
    const g = given[Math.floor(next() * given.length)] ?? '';
    const f = family[Math.floor(next() * family.length)] ?? '';
    const key = publicNameKey(`${g} ${f}`);
    if (loose.has(key)) {
      l += 1;
      const list = examples.get(data.locale) ?? [];
      list.push(`${g} ${f}${strict.has(key) ? ' (kept)' : ''}`);
      examples.set(data.locale, list);
    }
    if (strict.has(key)) s += 1;
  }
  total += SAMPLES;
  looseHits += l;
  strictHits += s;
  rows.push(
    `${data.locale.padEnd(8)} ${l.toString().padStart(3)} → ${s.toString().padStart(3)} of ${SAMPLES.toString()}`,
  );
}
console.log(rows.join('\n'));
console.log(
  `all: ${looseHits.toString()} (${((100 * looseHits) / total).toFixed(2)} %) without, ${strictHits.toString()} (${((100 * strictHits) / total).toFixed(2)} %) with the stricter threshold, of ${total.toString()}`,
);
for (const [locale, list] of examples)
  console.log(`${locale}: ${list.join('; ')}`);
