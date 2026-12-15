/**
 * Short saved texts (owner, P8.3 fix): how often the write check blocks a
 * plain chat title, and whether titles with personal data are still
 * blocked, before and after the short-text organisation rule
 * (src/core/detect/ner/short-org.ts).
 *
 * The extension's own detector (rules, the shipped model through
 * onnxruntime-node, name lists, public names, the merge) runs on each title
 * through the write check (src/core/net/write-check.ts) with the send
 * pipeline's rule in a fresh conversation:
 * - before: the scanner a message request's check uses (no short-text
 *   rule), which is how every write was checked until this fix;
 * - after: the write scanner, with the rule.
 *
 * Titles are built here from templates, seeded: plain titles (topics,
 * tasks, "Notes for …", "Draft …", in Title Case and sentence case) and
 * titles with a fictional person, organisation (with a legal form, with a
 * kind word, or a bare name) or email. Writes ml/calibration/
 * titles-results.json and .md (aggregates and the fictional titles that
 * changed).
 *
 * Usage: npm run measure:titles
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createDetection,
  type DetectionConfig,
  type ScanUrgency,
} from '../src/core/detect/bundle.ts';
import type { NerBatch } from '../src/core/detect/ner/cache.ts';
import { runNer } from '../src/core/detect/ner/run.ts';
import {
  keepUnevidencedOrgs,
  ordinaryWordTest,
  SHORT_ORG_HIGH_SCORE,
} from '../src/core/detect/ner/short-org.ts';
import { isFamilyNameIn } from '../src/core/surrogate/words/infer.ts';
import { hasOrgWords } from '../src/core/surrogate/org.ts';
import { createWordStore } from '../src/core/surrogate/words/store.ts';
import type { Yielder } from '../src/core/detect/schedule.ts';
import { checkUserTexts } from '../src/core/net/write-check.ts';
import { needsMasking } from '../src/core/pipeline.ts';
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts';
import type { EntityType } from '../src/shared/entities.ts';
import { loadModel, seeded } from './ner-eval.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const OUT = at('../../ml/calibration/');
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(at(path), 'utf8')) as unknown;

// ------------------------------------------------------------- titles

const TOPICS = [
  'rota notes',
  'weekly plan',
  'meeting notes',
  'project kickoff',
  'budget review',
  'holiday packing list',
  'garden ideas',
  'python debugging',
  'marketing strategy',
  'dinner recipes',
  'job interview prep',
  'travel itinerary',
  'quarterly goals',
  'sprint retrospective',
  'onboarding checklist',
  'reading list',
  'workout routine',
  'birthday party plan',
  'tax return questions',
  'kitchen renovation',
  'product roadmap',
  'customer feedback summary',
  'lesson plan',
  'essay outline',
  'cover letter',
  'grocery list',
  'team offsite agenda',
  'data cleaning script',
  'website redesign',
  'wedding speech',
  'moving house checklist',
  'book club questions',
  'spanish vocabulary',
  'car maintenance',
  'sql query help',
  'board game rules',
  'newsletter ideas',
  'research summary',
  'volunteer schedule',
  'office move',
  'release notes',
  'bug triage',
  'pricing page copy',
  'podcast episode ideas',
  'study timetable',
];
const TASKS = [
  'fix the login bug',
  'write a thank you note',
  'plan the rota',
  'summarise the report',
  'compare two laptops',
  'draft a complaint letter',
  'explain recursion',
  'translate a menu',
  'improve my CV',
  'name a new product',
  'prepare for the exam',
  'organise the shed',
  'write unit tests',
  'choose a paint colour',
  'reply to the landlord',
  'tidy the spreadsheet',
  'set up the router',
  'learn chess openings',
  'write a haiku',
  'calculate the mortgage',
];
const DOCS = [
  'email to the team',
  'project proposal',
  'press release',
  'blog post',
  'policy update',
  'job advert',
  'meeting agenda',
  'apology letter',
  'product description',
  'speech',
  'report summary',
  'grant application',
];
const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4', '2026', 'March', 'next week'];

const titleCase = (text: string): string =>
  text.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
const sentenceCase = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

function plainTitles(): string[] {
  const out = new Set<string>();
  const both = (text: string): void => {
    out.add(titleCase(text));
    out.add(sentenceCase(text));
  };
  for (const topic of TOPICS) {
    both(topic);
    both(`notes for ${topic}`);
    both(`${topic} ideas`);
    both(`questions about ${topic}`);
  }
  for (const task of TASKS) {
    both(`help to ${task}`);
    both(`how to ${task}`);
  }
  for (const doc of DOCS) {
    both(`draft ${doc}`);
    both(`${doc} review`);
  }
  const next = seeded(20261215);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(next() * list.length)] as T;
  for (let i = 0; i < 60; i += 1) {
    out.add(`${titleCase(pick(TOPICS))} ${pick(QUARTERS)}`);
  }
  return [...out];
}

interface LocaleFile {
  given: { female: string[]; male: string[] };
  family: { any: string[] };
}

const GB = readJson('../public/data/en_GB.json') as LocaleFile;

interface Sensitive {
  readonly kind: string;
  readonly text: string;
}

const ORG_FORMS: readonly [string, (family: string) => string][] = [
  ['org with legal form', (f) => `${f} Analytics Ltd`],
  ['org with kind word', (f) => `${f} Foundation`],
  ['bare org name', (f) => `${f} Logistics`],
];

function sensitiveTitles(): Sensitive[] {
  const next = seeded(20261216);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(next() * list.length)] as T;
  const given = [...GB.given.female, ...GB.given.male];
  const family = GB.family.any;
  const out: Sensitive[] = [];
  for (let i = 0; i < 40; i += 1) {
    const person = `${pick(given)} ${pick(family)}`;
    out.push(
      { kind: 'person', text: `Reference for ${person}` },
      { kind: 'person', text: `Call with ${person}` },
    );
    for (const [kind, form] of ORG_FORMS) {
      const org = form(pick(family));
      out.push({
        kind,
        text: pick([`${org} contract review`, `Notes on ${org}`]),
      });
    }
    const local = `${pick(given)}.${pick(family)}`.toLowerCase();
    out.push({ kind: 'email', text: `Email to ${local}@example.org` });
  }
  return out;
}

// ------------------------------------------------------------ detector

const model = await loadModel();
const batch: NerBatch = async (texts) => {
  const out = [];
  for (const text of texts) out.push((await runNer(text, model)).spans);
  return out;
};
const immediate: Yielder = { now: () => 0, yieldNow: () => Promise.resolve() };
const types = new Set<EntityType>(
  (
    Object.entries(DEFAULT_SETTINGS.entityTypes) as [EntityType, boolean][]
  ).flatMap(([type, on]) => (on ? [type] : [])),
);
const config: DetectionConfig = {
  homeRegions: ['GB'],
  preferredRegions: [],
  entityTypes: types,
  idPacks: {},
  keepCity: true,
  maskPrivateIps: false,
  nerThreshold: DEFAULT_SETTINGS.nerThreshold,
  keepPublicNames: true,
};
const runtime = createDetection(
  config,
  immediate,
  (name) => Promise.resolve(readJson(`../public/data/${name}.json`)),
  {
    batch,
    loadPublicNames: () =>
      Promise.resolve(readJson('../public/lists/public-names.json')),
    loadCommonWords: () =>
      Promise.resolve(readJson('../public/lists/common-words.json')),
    loadOrdinaryWords: () =>
      Promise.resolve(readJson('../public/lists/ordinary-words.json')),
  },
);

/** The write check's verdict on one title, in a fresh conversation. */
async function blocks(
  text: string,
  urgency: ScanUrgency,
): Promise<{ block: boolean; kinds: string[] }> {
  const result = await checkUserTexts([text], {
    scan: (window) => runtime.scan(window, urgency),
    needsMasking: (found) => needsMasking(found, types, () => false),
    isMaskedType: (found) => types.has(found.type),
  });
  return { block: result.block, kinds: result.items.map((item) => item.type) };
}

// ------------------------------------------------------ threshold sweep

const SWEEP = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.01];
const store = createWordStore((name) =>
  Promise.resolve(readJson(`../public/data/${name}.json`)),
);
const index = await store.loadIndex();
const listEn = (path: string): string[] =>
  (readJson(path) as { words: Record<string, string[]> }).words.en ?? [];
// As the extension's rule reads them (core/detect/bundle.ts): SCOWL's
// ordinary words and Faker's, a family name of the writer's locale (en_GB
// for home region GB) never ordinary.
const isOrdinary = ordinaryWordTest(
  new Set([
    ...listEn('../public/lists/ordinary-words.json'),
    ...listEn('../public/lists/common-words.json'),
  ]),
  (word) => isFamilyNameIn(index, word, ['en_GB']),
);

/** Per high score: does the rule leave a blocking value in `text`? */
async function sweep(text: string): Promise<boolean[]> {
  const found = await runtime.scan(text, 'message');
  return SWEEP.map((highScore) =>
    keepUnevidencedOrgs(text, found, {
      hasOrgWords: (value) => hasOrgWords(value, index),
      isCommonWord: isOrdinary,
      highScore,
    }).some((detection) => needsMasking(detection, types, () => false)),
  );
}

// ------------------------------------------------------------- measure

interface Rate {
  n: number;
  before: number;
  after: number;
}

const plain = plainTitles();
const sensitive = sensitiveTitles();
const plainRate: Rate = { n: plain.length, before: 0, after: 0 };
const sweepPlain = SWEEP.map(() => 0);
const sweepSensitive = new Map<string, number[]>();
const changed: { text: string; before: string[]; after: string[] }[] = [];
for (const text of plain) {
  const before = await blocks(text, 'message');
  const after = await blocks(text, 'write');
  if (before.block) plainRate.before += 1;
  if (after.block) plainRate.after += 1;
  (await sweep(text)).forEach((block, i) => {
    if (block) sweepPlain[i] = (sweepPlain[i] ?? 0) + 1;
  });
  if (before.block !== after.block || after.block) {
    changed.push({ text, before: before.kinds, after: after.kinds });
  }
}
const byKind = new Map<string, Rate>();
const missed: { kind: string; text: string }[] = [];
for (const sample of sensitive) {
  const rate = byKind.get(sample.kind) ?? { n: 0, before: 0, after: 0 };
  const before = await blocks(sample.text, 'message');
  const after = await blocks(sample.text, 'write');
  rate.n += 1;
  if (before.block) rate.before += 1;
  if (after.block) rate.after += 1;
  if (before.block && !after.block) missed.push(sample);
  const row = sweepSensitive.get(sample.kind) ?? SWEEP.map(() => 0);
  (await sweep(sample.text)).forEach((block, i) => {
    if (block) row[i] = (row[i] ?? 0) + 1;
  });
  sweepSensitive.set(sample.kind, row);
  byKind.set(sample.kind, rate);
}

const pct = (part: number, n: number): string =>
  n === 0 ? '-' : `${((100 * part) / n).toFixed(1)} %`;
const results = {
  measured: new Date().toISOString().slice(0, 10),
  highScore: SHORT_ORG_HIGH_SCORE,
  plain: plainRate,
  sensitive: Object.fromEntries(byKind),
  plainStillBlocked: changed.filter((row) => row.after.length > 0),
  plainUnblocked: changed.filter(
    (row) => row.before.length > 0 && row.after.length === 0,
  ),
  sensitiveNoLongerBlocked: missed,
  sweep: {
    highScores: SWEEP,
    plain: sweepPlain,
    sensitive: Object.fromEntries(sweepSensitive),
  },
};
writeFileSync(
  `${OUT}titles-results.json`,
  `${JSON.stringify(results, null, 2)}\n`,
);
const lines = [
  '# Short saved texts: write-check blocks on chat titles',
  '',
  `Measured ${results.measured} with \`node scripts/measure-titles.ts\` (shipped model, onnxruntime-node). Before = the check every write had until the P8.3 fix (no short-text rule); after = the write check with the rule (high score ${SHORT_ORG_HIGH_SCORE.toString()}). Fresh conversation, home region GB. All titles are made up.`,
  '',
  '| Titles | n | blocked before | blocked after |',
  '| --- | ---: | ---: | ---: |',
  `| plain (no personal data) | ${plainRate.n.toString()} | ${pct(plainRate.before, plainRate.n)} | ${pct(plainRate.after, plainRate.n)} |`,
  ...[...byKind].map(
    ([kind, rate]) =>
      `| ${kind} | ${rate.n.toString()} | ${pct(rate.before, rate.n)} | ${pct(rate.after, rate.n)} |`,
  ),
  '',
  '## Blocked by high score (the rule with other thresholds; 1.01 = no high-score evidence)',
  '',
  `| Titles | n | ${SWEEP.map((t) => t.toFixed(2)).join(' | ')} |`,
  `| --- | ---: | ${SWEEP.map(() => '---:').join(' | ')} |`,
  `| plain | ${plainRate.n.toString()} | ${sweepPlain.map((c) => pct(c, plainRate.n)).join(' | ')} |`,
  ...[...sweepSensitive].map(
    ([kind, row]) =>
      `| ${kind} | ${(byKind.get(kind)?.n ?? 0).toString()} | ${row.map((c) => pct(c, byKind.get(kind)?.n ?? 0)).join(' | ')} |`,
  ),
  '',
  '## Plain titles still blocked after',
  '',
  ...results.plainStillBlocked.map(
    (row) => `- ${row.text}: ${row.after.join(', ')}`,
  ),
  '',
  '## Plain titles no longer blocked',
  '',
  ...results.plainUnblocked.map(
    (row) => `- ${row.text}: was ${row.before.join(', ')}`,
  ),
  '',
  '## Titles with personal data no longer blocked',
  '',
  ...(missed.length === 0
    ? ['None.']
    : missed.map((row) => `- ${row.kind}: ${row.text}`)),
  '',
];
writeFileSync(`${OUT}titles-results.md`, lines.join('\n'));
console.log(lines.slice(0, 24).join('\n'));
