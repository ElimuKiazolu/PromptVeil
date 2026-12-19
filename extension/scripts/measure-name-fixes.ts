/**
 * The two name-span repairs of P8.4 (src/core/detect/names/fix-spans.ts),
 * before and after, on the shipped model (onnxruntime-node, sentence by
 * sentence as the extension runs it, confirmed at the masking threshold):
 *
 * C. Partial names: how often a person's whole name is masked (exact span),
 *    only partly (overlap), and how many PERSON spans grow over words that
 *    are no part of any real name (stray growth).
 * D. Persons read as organisations: PERSON recall gained, and real
 *    organisations wrongly turned into persons (gold ORG spans that become
 *    PERSON), incl. organisations named after people ("Morgan Stanley",
 *    "Johnson & Johnson") from the public-name list.
 *
 * Sets: CoNLL-2003 English test (a local copy, research use only, never
 * committed: ml/convert/out/conll2003) and a fictional set built here from
 * the stand-in word lists (seeded): names mid-sentence, after "with", before
 * ", who works at", and public organisations named after people. Writes
 * ml/calibration/name-fixes-results.json and .md (aggregates; fictional
 * examples only).
 *
 * Usage: npm run measure:name-fixes [-- --conll <folder with test.txt>]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  extendNameSpans,
  personsReadAsOrgs,
} from '../src/core/detect/names/fix-spans.ts';
import { NER_CONFIDENCE_THRESHOLD } from '../src/core/detect/ner/labels.ts';
import {
  createPublicNames,
  parsePublicNameList,
} from '../src/core/detect/public-names.ts';
import { blockingCheckpoint } from '../src/core/detect/schedule.ts';
import { lookUpName } from '../src/core/names/parts.ts';
import { hasOrgWords } from '../src/core/surrogate/org.ts';
import { createWordStore } from '../src/core/surrogate/words/store.ts';
import type { Detection } from '../src/shared/entities.ts';
import {
  conllExamples,
  loadModel,
  predict,
  seeded,
  type Example,
  type Gold,
} from './ner-eval.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const OUT = at('../../ml/calibration/');
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(at(path), 'utf8')) as unknown;

// ------------------------------------------------------------- lists

const words = createWordStore((name) =>
  Promise.resolve(readJson(`../public/data/${name}.json`)),
);
const index = await words.loadIndex();
const listEn = (path: string): string[] =>
  (readJson(path) as { words: Record<string, string[]> }).words.en ?? [];
const ordinary = new Set([
  ...listEn('../public/lists/ordinary-words.json'),
  ...listEn('../public/lists/common-words.json'),
]);
const names = {
  isGiven: (word: string) => lookUpName(index, word).given !== 0,
  isFamily: (word: string) => lookUpName(index, word).family !== 0,
  isOrdinary: (word: string) => ordinary.has(word),
};
const publicNames = await createPublicNames(
  parsePublicNameList(readJson('../public/lists/public-names.json')),
  blockingCheckpoint(),
);
const orgs = {
  hasOrgWords: (value: string) => hasOrgWords(value, index),
  isPublicOrg: (value: string) => publicNames.isPublic('ORG', value),
};

// ------------------------------------------------------ fictional set

interface LocaleFile {
  given: { female: string[]; male: string[] };
  family: { any: string[] };
}

const LOCALES = ['en_GB', 'en_US', 'en_IN', 'de', 'fr', 'es', 'it', 'nl'];
const PERSON_TEMPLATES = [
  'Please plan the rota with {P} for next week.',
  '{P}, who works at the depot, will join the call.',
  'I met {P} at the conference yesterday.',
  'Send the invoice to the supplier and copy {P}.',
  'Can you write a reference for {P}?',
];
/** Organisations named after people, from the public list (well known). */
const PUBLIC_ORGS = [
  'Morgan Stanley',
  'Goldman Sachs',
  'Johnson & Johnson',
  'Procter & Gamble',
  'Marks & Spencer',
  'Ernst & Young',
  'Dow Jones',
  'Charles Schwab',
  'Ralph Lauren',
  'Tommy Hilfiger',
];
const ORG_TEMPLATES = [
  'The analysts at {O} published a note.',
  'We compared the offers from {O} and others.',
];

function fictional(): Example[] {
  const next = seeded(20261217);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(next() * list.length)] as T;
  const out: Example[] = [];
  for (const locale of LOCALES) {
    const file = readJson(`../public/data/${locale}.json`) as LocaleFile;
    const given = [...file.given.female, ...file.given.male];
    for (const template of PERSON_TEMPLATES) {
      for (let i = 0; i < 8; i += 1) {
        const name = `${pick(given)} ${pick(file.family.any)}`;
        const start = template.indexOf('{P}');
        out.push({
          text: template.replace('{P}', name),
          gold: [{ start, end: start + name.length, type: 'PERSON' }],
          locale,
          lowercase: false,
        });
      }
    }
  }
  for (const org of PUBLIC_ORGS) {
    for (const template of ORG_TEMPLATES) {
      const start = template.indexOf('{O}');
      out.push({
        text: template.replace('{O}', org),
        gold: [{ start, end: start + org.length, type: 'ORG' }],
        locale: 'public-org',
        lowercase: false,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------- scoring

const model = await loadModel();

async function detections(text: string): Promise<Detection[]> {
  return (await predict(model, text))
    .filter((span) => span.score >= NER_CONFIDENCE_THRESHOLD)
    .map((span) => ({
      type: span.type,
      subtype: null,
      country: null,
      start: span.start,
      end: span.end,
      value: text.slice(span.start, span.end),
      confidence: span.score,
      validated: false,
      source: 'ner' as const,
      status: 'confirmed' as const,
      alternatives: [],
    }));
}

interface Score {
  persons: number;
  exact: number;
  overlap: number;
  orgs: number;
  /** Gold organisations predicted ORG. */
  orgKept: number;
  /** Gold organisations predicted PERSON (exact or overlapping). */
  orgAsPerson: number;
  /** PERSON spans covering characters of no gold PERSON span. */
  strayPerson: number;
}

const zero = (): Score => ({
  persons: 0,
  exact: 0,
  overlap: 0,
  orgs: 0,
  orgKept: 0,
  orgAsPerson: 0,
  strayPerson: 0,
});

function score(target: Score, gold: readonly Gold[], found: Detection[]): void {
  const persons = found.filter((span) => span.type === 'PERSON');
  for (const entry of gold) {
    const touching = found.filter(
      (span) => span.start < entry.end && entry.start < span.end,
    );
    if (entry.type === 'PERSON') {
      target.persons += 1;
      const exact = persons.some(
        (span) => span.start === entry.start && span.end === entry.end,
      );
      if (exact) target.exact += 1;
      else if (touching.some((span) => span.type === 'PERSON')) {
        target.overlap += 1;
      }
    } else {
      target.orgs += 1;
      if (touching.some((span) => span.type === 'ORG')) target.orgKept += 1;
      if (touching.some((span) => span.type === 'PERSON')) {
        target.orgAsPerson += 1;
      }
    }
  }
  const goldPersons = gold.filter((entry) => entry.type === 'PERSON');
  for (const span of persons) {
    const covered = goldPersons.some(
      (entry) => entry.start <= span.start && span.end <= entry.end,
    );
    if (!covered) target.strayPerson += 1;
  }
}

async function measure(
  examples: readonly Example[],
): Promise<{ before: Score; after: Score; changed: string[] }> {
  const before = zero();
  const after = zero();
  const changed: string[] = [];
  for (const example of examples) {
    const found = await detections(example.text);
    const fixed = extendNameSpans(
      example.text,
      personsReadAsOrgs(example.text, found, names, orgs),
      names,
    );
    score(before, example.gold, found);
    score(after, example.gold, fixed);
    if (
      example.locale !== 'conll' &&
      JSON.stringify(found) !== JSON.stringify(fixed)
    ) {
      changed.push(example.text);
    }
  }
  return { before, after, changed };
}

// -------------------------------------------------------------- output

const conllArg = process.argv.indexOf('--conll');
const conllFolder =
  conllArg === -1
    ? at('../../ml/convert/out/conll2003')
    : (process.argv[conllArg + 1] ?? '');
const sets: [string, Example[]][] = [['fictional', fictional()]];
if (existsSync(`${conllFolder}/test.txt`)) {
  sets.push(['CoNLL-2003 test', conllExamples(conllFolder)]);
}

const pct = (part: number, n: number): string =>
  n === 0 ? '-' : `${((100 * part) / n).toFixed(1)} %`;
const results: Record<string, unknown> = {
  measured: new Date().toISOString().slice(0, 10),
  threshold: NER_CONFIDENCE_THRESHOLD,
};
const lines = [
  '# Name-span repairs (P8.4): partial names and persons read as organisations',
  '',
  `Measured ${String(results.measured)} with \`npm run measure:name-fixes\` (shipped model, onnxruntime-node, confirmed spans at ${NER_CONFIDENCE_THRESHOLD.toString()}). Before = the model's spans; after = with the repairs (src/core/detect/names/fix-spans.ts).`,
  '',
  '| Set | PERSON n | exact before | exact after | partial before | partial after | stray PERSON spans before | after | ORG n | ORG read as PERSON before | after |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];
const examples: string[] = [];
for (const [name, set] of sets) {
  const { before, after, changed } = await measure(set);
  results[name] = { before, after };
  lines.push(
    `| ${name} | ${before.persons.toString()} | ${pct(before.exact, before.persons)} | ${pct(after.exact, after.persons)} | ${pct(before.overlap, before.persons)} | ${pct(after.overlap, after.persons)} | ${before.strayPerson.toString()} | ${after.strayPerson.toString()} | ${before.orgs.toString()} | ${pct(before.orgAsPerson, before.orgs)} | ${pct(after.orgAsPerson, after.orgs)} |`,
  );
  if (name === 'fictional') examples.push(...changed.slice(0, 20));
}
lines.push('', '## Fictional sentences the repairs changed (first 20)', '');
lines.push(...examples.map((text) => `- ${text}`), '');
writeFileSync(
  `${OUT}name-fixes-results.json`,
  `${JSON.stringify(results, null, 2)}\n`,
);
writeFileSync(`${OUT}name-fixes-results.md`, lines.join('\n'));
console.log(lines.slice(0, 8).join('\n'));
