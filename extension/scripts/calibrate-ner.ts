/**
 * NER threshold calibration and regional coverage (P7.3).
 *
 * Runs the shipped model (public/models/<id>, onnxruntime-node on the CPU;
 * the same weights, tokenizer, classification code (src/offscreen/
 * ner-model.ts) and span decoding (core/detect/ner/run.ts, one sentence at a
 * time as the extension does) on:
 * 1. the CoNLL-2003 English test set (a local copy, research use only, never
 *    committed: see ml/convert/release/MODEL_CARD.md), PER → PERSON and
 *    ORG → ORG;
 * 2. a fictional multi-region prompt set built here at run time: six
 *    templates (CV, email, support ticket, reference letter, meeting notes,
 *    a lower-case chat message) filled with names and organisations drawn,
 *    seeded, from the stand-in word lists of every bundled locale.
 *
 * Entity level, exact span and type (conlleval style); also "overlap"
 * recall (some predicted span of the type overlaps the gold one: the value
 * would be partly masked). Thresholds 0.30–0.90 in steps of 0.05 on the
 * span score (mean of its words' probabilities, as the extension computes
 * it). Writes ml/calibration/results.json and results.md (aggregates and
 * fictional examples only).
 *
 * Usage: node scripts/calibrate-ner.ts [--conll <folder with test.txt>]
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  AutoModelForTokenClassification,
  AutoTokenizer,
  env,
} from '@huggingface/transformers';
import { runNer, type NerModel } from '../src/core/detect/ner/run.ts';
import { nerUnits } from '../src/core/detect/ner/units.ts';
import { createNerModel } from '../src/offscreen/ner-model.ts';
import { NER_MODEL_ID } from '../src/shared/ner-model.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const OUT = at('../../ml/calibration/');
const DATA = at('../public/data/');

/** Precision the chosen threshold must keep on the multi-region set. */
export const PRECISION_FLOOR = 0.85;
/** Recall points within which thresholds count as equally good. */
export const RECALL_TOLERANCE = 0.5;
/** Precision of the spans in the "possible" band (more likely real than not). */
export const POSSIBLE_PRECISION = 0.5;
const THRESHOLDS = Array.from({ length: 13 }, (_, i) =>
  Number((0.3 + i * 0.05).toFixed(2)),
);
const PER_TEMPLATE = 10;

type Type = 'PERSON' | 'ORG';

interface Gold {
  readonly start: number;
  readonly end: number;
  readonly type: Type;
}

interface Example {
  readonly text: string;
  readonly gold: readonly Gold[];
  readonly locale: string;
  readonly lowercase: boolean;
}

interface Predicted {
  readonly start: number;
  readonly end: number;
  readonly type: Type;
  readonly score: number;
}

// ---------------------------------------------------------------- model

async function loadModel(): Promise<NerModel> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = at('../public/models/');
  const tokenizer = await AutoTokenizer.from_pretrained(NER_MODEL_ID);
  const model = await AutoModelForTokenClassification.from_pretrained(
    NER_MODEL_ID,
    { dtype: 'q8', device: 'cpu' },
  );
  return createNerModel(tokenizer, model);
}

/** Spans in `text` as the extension finds them: sentence by sentence. */
async function predict(model: NerModel, text: string): Promise<Predicted[]> {
  const out: Predicted[] = [];
  for (const unit of nerUnits(text)) {
    const { spans } = await runNer(unit.text, model);
    for (const span of spans) {
      if (span.kind !== 'person' && span.kind !== 'organisation') continue;
      out.push({
        start: span.start + unit.start,
        end: span.end + unit.start,
        type: span.kind === 'person' ? 'PERSON' : 'ORG',
        score: span.score,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------ CoNLL-2003

function conllExamples(folder: string): Example[] {
  const lines = readFileSync(`${folder}/test.txt`, 'utf8').split(/\r?\n/u);
  const out: Example[] = [];
  let words: string[] = [];
  let tags: string[] = [];
  const flush = (): void => {
    if (words.length === 0) return;
    let text = '';
    const offsets: [number, number][] = [];
    for (const word of words) {
      if (text.length > 0) text += ' ';
      offsets.push([text.length, text.length + word.length]);
      text += word;
    }
    const gold: Gold[] = [];
    let open: { type: string; start: number; end: number } | null = null;
    const close = (): void => {
      if (open !== null && (open.type === 'PER' || open.type === 'ORG')) {
        gold.push({
          start: open.start,
          end: open.end,
          type: open.type === 'PER' ? 'PERSON' : 'ORG',
        });
      }
      open = null;
    };
    tags.forEach((tag, i) => {
      const [startAt = 0, endAt = 0] = offsets[i] ?? [];
      if (tag === 'O') {
        close();
        return;
      }
      const [prefix = '', type = ''] = tag.split('-');
      // IOB1 and IOB2: a B-, or a type change, starts a chunk.
      if (prefix === 'B' || open?.type !== type) {
        close();
        open = { type, start: startAt, end: endAt };
      } else {
        open.end = endAt;
      }
    });
    close();
    out.push({ text, gold, locale: 'conll', lowercase: false });
    words = [];
    tags = [];
  };
  for (const line of lines) {
    if (line.trim() === '') {
      flush();
      continue;
    }
    const columns = line.split(' ');
    if (columns[0] === '-DOCSTART-') continue;
    words.push(columns[0] ?? '');
    tags.push(columns[columns.length - 1] ?? 'O');
  }
  flush();
  return out;
}

// ------------------------------------------------------ multi-region set

/** mulberry32: small seeded generator for sampling. */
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
  legal: string[];
}

/** Scripts written without spaces between family and given name. */
const NO_SPACE = new Set(['zh_CN', 'ja', 'ko']);
/** Locales whose names are written family name first. */
const FAMILY_FIRST = new Set(['zh_CN', 'zh_Latn', 'ja', 'ko']);

const SECTORS = [
  'Logistics',
  'Consulting',
  'Foods',
  'Systems',
  'Textiles',
  'Partners',
  'Engineering',
  'Pharma',
  'Media',
  'Holdings',
];

/** Templates; {P1}, {P2} people, {O1} an organisation. */
const TEMPLATES: readonly { id: string; text: string; lowercase: boolean }[] = [
  {
    id: 'cv',
    text: 'Curriculum vitae: {P1}. From 2019 to 2023 I worked at {O1} as a project manager, reporting to {P2}.',
    lowercase: false,
  },
  {
    id: 'email',
    text: 'Hi {P1}, could you send the signed contract to {P2} at {O1} before Friday? Thanks.',
    lowercase: false,
  },
  {
    id: 'ticket',
    text: 'Ticket 4821: the customer {P1} says {O1} charged the invoice twice. Please assign it to {P2}.',
    lowercase: false,
  },
  {
    id: 'reference',
    text: 'To whom it may concern, I am glad to recommend {P1}, who worked with me at {O1} for three years.',
    lowercase: false,
  },
  {
    id: 'meeting',
    text: 'Meeting notes: {P1} and {P2} from {O1} agreed to review the budget next week.',
    lowercase: false,
  },
  {
    id: 'chat',
    text: 'can you write a short thank you note to {P1} from {O1}',
    lowercase: true,
  },
];

function multiRegionExamples(): Example[] {
  const out: Example[] = [];
  const files = readdirSync(DATA)
    .filter((name) => name.endsWith('.json') && name !== 'names.json')
    .sort();
  for (const file of files) {
    const data = JSON.parse(
      readFileSync(`${DATA}${file}`, 'utf8'),
    ) as LocaleFile;
    const given = [
      ...data.given.female,
      ...data.given.male,
      ...(data.given.neutral ?? []),
    ];
    const family = [
      ...data.family.any,
      ...(data.family.female ?? []),
      ...(data.family.male ?? []),
    ];
    const next = seeded(20261130);
    const pick = <T>(list: readonly T[]): T =>
      list[Math.floor(next() * list.length)] as T;
    const person = (): string => {
      const g = pick(given);
      const f = pick(family);
      const parts = FAMILY_FIRST.has(data.locale) ? [f, g] : [g, f];
      return parts.join(NO_SPACE.has(data.locale) ? '' : ' ');
    };
    const organisation = (): string => {
      const legal =
        data.legal.length > 0 && next() < 0.6 ? pick(data.legal) : '';
      return [pick(family), pick(SECTORS), legal].filter(Boolean).join(' ');
    };
    for (const template of TEMPLATES) {
      for (let i = 0; i < PER_TEMPLATE; i += 1) {
        const values: Record<string, { value: string; type: Type }> = {
          P1: { value: person(), type: 'PERSON' },
          P2: { value: person(), type: 'PERSON' },
          O1: { value: organisation(), type: 'ORG' },
        };
        let text = '';
        const gold: Gold[] = [];
        for (const part of template.text.split(/(\{[A-Z0-9]+\})/u)) {
          const slot = /^\{([A-Z0-9]+)\}$/u.exec(part)?.[1];
          const filled = slot === undefined ? undefined : values[slot];
          if (filled === undefined) {
            text += part;
            continue;
          }
          const value = template.lowercase
            ? filled.value.toLowerCase()
            : filled.value;
          gold.push({
            start: text.length,
            end: text.length + value.length,
            type: filled.type,
          });
          text += value;
        }
        out.push({
          text,
          gold,
          locale: data.locale,
          lowercase: template.lowercase,
        });
      }
    }
  }
  return out;
}

// ----------------------------------------------------------- scoring

interface Counts {
  tp: number;
  fp: number;
  /** Predicted spans that overlap no real name or organisation at all. */
  stray: number;
  fn: number;
  overlap: number;
  gold: number;
}

const empty = (): Counts => ({
  tp: 0,
  fp: 0,
  stray: 0,
  fn: 0,
  overlap: 0,
  gold: 0,
});

interface Scored {
  readonly example: Example;
  readonly predicted: readonly Predicted[];
}

function count(
  scored: readonly Scored[],
  threshold: number,
  type: Type | 'ALL',
  filter: (example: Example) => boolean = () => true,
  band?: [number, number],
): Counts {
  const c = empty();
  for (const { example, predicted } of scored) {
    if (!filter(example)) continue;
    const kept = predicted.filter(
      (p) =>
        (type === 'ALL' || p.type === type) &&
        (band === undefined
          ? p.score >= threshold
          : p.score >= band[0] && p.score < band[1]),
    );
    const gold = example.gold.filter((g) => type === 'ALL' || g.type === type);
    c.gold += gold.length;
    for (const g of gold) {
      const exact = kept.some(
        (p) => p.start === g.start && p.end === g.end && p.type === g.type,
      );
      if (exact) c.tp += 1;
      else c.fn += 1;
      if (
        kept.some(
          (p) => p.type === g.type && p.start < g.end && g.start < p.end,
        )
      ) {
        c.overlap += 1;
      }
    }
    for (const p of kept) {
      if (
        !gold.some(
          (g) => g.start === p.start && g.end === p.end && g.type === p.type,
        )
      ) {
        c.fp += 1;
      }
      if (!example.gold.some((g) => p.start < g.end && g.start < p.end)) {
        c.stray += 1;
      }
    }
  }
  return c;
}

const ratio = (a: number, b: number): number => (b === 0 ? 0 : a / b);
function prf(c: Counts) {
  const precision = ratio(c.tp, c.tp + c.fp);
  const recall = ratio(c.tp, c.tp + c.fn);
  const f1 = ratio(2 * precision * recall, precision + recall);
  return {
    precision: Number((precision * 100).toFixed(2)),
    recall: Number((recall * 100).toFixed(2)),
    f1: Number((f1 * 100).toFixed(2)),
    overlapRecall: Number((ratio(c.overlap, c.gold) * 100).toFixed(2)),
    /** Precision counting only stray spans as wrong (see Counts.stray). */
    strayPrecision: Number(
      (ratio(c.tp + c.fp - c.stray, c.tp + c.fp) * 100).toFixed(2),
    ),
    gold: c.gold,
  };
}

/** Why a gold value was missed at `threshold` (for the coverage report). */
function missKind(
  g: Gold,
  predicted: readonly Predicted[],
  threshold: number,
): string {
  const over = predicted.filter((p) => p.start < g.end && g.start < p.end);
  if (over.length === 0) return 'not found';
  if (over.some((p) => p.type === g.type && p.score < threshold))
    return 'below threshold';
  if (over.some((p) => p.type !== g.type && p.score >= threshold))
    return 'other type';
  return 'partial span';
}

// --------------------------------------------------------------- main

const conllFolder = (() => {
  const i = process.argv.indexOf('--conll');
  return i === -1
    ? at('../../ml/convert/out/conll2003')
    : (process.argv[i + 1] ?? '');
})();

const model = await loadModel();
const started = performance.now();
const scoreSet = async (examples: readonly Example[]): Promise<Scored[]> => {
  const out: Scored[] = [];
  for (const example of examples) {
    out.push({ example, predicted: await predict(model, example.text) });
  }
  return out;
};
const conll = await scoreSet(conllExamples(conllFolder));
const regional = await scoreSet(multiRegionExamples());

const curve = (scored: readonly Scored[], filter?: (e: Example) => boolean) =>
  THRESHOLDS.map((threshold) => ({
    threshold,
    PERSON: prf(count(scored, threshold, 'PERSON', filter)),
    ORG: prf(count(scored, threshold, 'ORG', filter)),
    ALL: prf(count(scored, threshold, 'ALL', filter)),
  }));

const regionalCurve = curve(regional);
const conllCurve = curve(conll);
// Highest recall (PERSON and ORG together) with precision at the floor on
// the multi-region set; ties go to the higher threshold.
const eligible = regionalCurve.filter(
  (row) =>
    row.ALL.strayPrecision >= PRECISION_FLOOR * 100 &&
    (conllCurve.find((c) => c.threshold === row.threshold)?.ALL
      .strayPrecision ?? 0) >=
      PRECISION_FLOOR * 100,
);
// Recall (exact and overlap) within RECALL_TOLERANCE points of the best of
// them counts as the best (smaller differences are a handful of values);
// among those, the highest threshold, for the fewest false positives.
const bestExact = Math.max(...eligible.map((row) => row.ALL.recall));
const bestOverlap = Math.max(...eligible.map((row) => row.ALL.overlapRecall));
const chosen = eligible
  .filter(
    (row) =>
      row.ALL.recall >= bestExact - RECALL_TOLERANCE &&
      row.ALL.overlapRecall >= bestOverlap - RECALL_TOLERANCE,
  )
  .sort((a, b) => b.threshold - a.threshold)[0];
if (chosen === undefined)
  throw new Error('no threshold meets the precision floor');
const threshold = chosen.threshold;
// The "possible" band: from the lowest threshold whose spans between it and
// the chosen one are still at least POSSIBLE_PRECISION precise.
let possibleFrom = threshold;
for (const lower of [...THRESHOLDS].reverse()) {
  if (lower >= threshold) continue;
  const band = count(regional, 0, 'ALL', undefined, [lower, threshold]);
  const bandConll = count(conll, 0, 'ALL', undefined, [lower, threshold]);
  const precise = (c: Counts) =>
    ratio(c.tp + c.fp - c.stray, c.tp + c.fp) >= POSSIBLE_PRECISION ||
    c.tp + c.fp === 0;
  if (!precise(band) || !precise(bandConll)) break;
  possibleFrom = lower;
}

const locales = [...new Set(regional.map((s) => s.example.locale))];
const byLocale = locales.map((locale) => {
  const cased = (e: Example) => e.locale === locale && !e.lowercase;
  const lower = (e: Example) => e.locale === locale && e.lowercase;
  return {
    locale,
    PERSON: prf(count(regional, threshold, 'PERSON', cased)),
    ORG: prf(count(regional, threshold, 'ORG', cased)),
    lowercasePERSON: prf(count(regional, threshold, 'PERSON', lower)),
  };
});
const misses: Record<string, number> = {};
const missExamples: Record<string, string[]> = {};
for (const { example, predicted } of regional) {
  for (const g of example.gold) {
    const kept = predicted.filter((p) => p.score >= threshold);
    if (
      kept.some(
        (p) => p.start === g.start && p.end === g.end && p.type === g.type,
      )
    )
      continue;
    const kind = `${g.type} ${example.lowercase ? 'lower-case' : 'cased'}: ${missKind(g, predicted, threshold)}`;
    misses[kind] = (misses[kind] ?? 0) + 1;
    const list = (missExamples[kind] ??= []);
    if (list.length < 6)
      list.push(`${example.locale} "${example.text.slice(g.start, g.end)}"`);
  }
}

const results = {
  model: NER_MODEL_ID,
  runtime: 'onnxruntime-node (CPU), same weights and decoding as the extension',
  cpu: cpus()[0]?.model ?? 'unknown',
  seconds: Math.round((performance.now() - started) / 1000),
  precisionFloor: PRECISION_FLOOR,
  possiblePrecision: POSSIBLE_PRECISION,
  chosenThreshold: threshold,
  possibleFrom,
  sets: {
    conll: { sentences: conll.length, curve: conllCurve },
    multiRegion: {
      prompts: regional.length,
      locales: locales.length,
      curve: regionalCurve,
      casedCurve: curve(regional, (e) => !e.lowercase),
      lowercaseCurve: curve(regional, (e) => e.lowercase),
    },
  },
  byLocale,
  misses,
  missExamples,
};

const pct = (n: number): string => n.toFixed(1);
const table = (rows: typeof regionalCurve): string =>
  [
    '| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |',
    '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(
      (r) =>
        `| ${r.threshold.toFixed(2)}${r.threshold === threshold ? ' ◀' : ''} | ${pct(r.PERSON.precision)} | ${pct(r.PERSON.recall)} | ${pct(r.PERSON.f1)} | ${pct(r.ORG.precision)} | ${pct(r.ORG.recall)} | ${pct(r.ORG.f1)} | ${pct(r.ALL.precision)} | ${pct(r.ALL.recall)} | ${pct(r.ALL.f1)} | ${pct(r.ALL.overlapRecall)} | ${pct(r.ALL.strayPrecision)} |`,
    ),
  ].join('\n');
const md = `# NER threshold calibration and regional coverage

Model \`${NER_MODEL_ID}\` (${results.runtime}), run by \`node scripts/calibrate-ner.ts\` in \`extension/\` on ${results.cpu} (${results.seconds.toString()} s). Entity level, exact span and type; "overlap R" counts a value as found when a span of its type overlaps it (it would be partly masked). Span score = mean of its words' probabilities, as the extension computes it; one sentence at a time.

"Stray P" counts as wrong only spans that overlap no real name or organisation (a span over ordinary words, which garbles the prompt or blocks a save); a span cut too short or too long, or of the other type, still masks a real value and counts as right there.

Choice: among thresholds whose stray precision is at least ${pct(PRECISION_FLOOR * 100)} % on both sets, those whose recall (PERSON and ORG together, exact and overlap) is within ${RECALL_TOLERANCE.toString()} points of the best on the multi-region set; of these the highest: **${threshold.toFixed(2)}**. "Possible" band (shown in Review, P9, never masked automatically): scores from **${possibleFrom.toFixed(2)}** up to it, the lowest bound at which spans in the band are still at least ${pct(POSSIBLE_PRECISION * 100)} % stray-precise on both sets.

## Multi-region prompt set (fictional, generated at run time)

${regional.length.toString()} prompts, ${locales.length.toString()} locales, ${PER_TEMPLATE.toString()} per template (CV, email, support ticket, reference letter, meeting notes, lower-case chat message); names and organisations from the stand-in word lists, seed 20261130.

${table(regionalCurve)}

Cased prompts only:

${table(results.sets.multiRegion.casedCurve)}

Lower-case chat prompts only:

${table(results.sets.multiRegion.lowercaseCurve)}

## CoNLL-2003 English test (${conll.length.toString()} sentences, local copy, research use only)

${table(conllCurve)}

## Coverage by locale at ${threshold.toFixed(2)} (cased prompts; lower-case PERSON separately)

| Locale | PERSON R | PERSON overlap R | ORG R | ORG overlap R | lower-case PERSON R |
| --- | ---: | ---: | ---: | ---: | ---: |
${byLocale
  .map(
    (r) =>
      `| ${r.locale} | ${pct(r.PERSON.recall)} | ${pct(r.PERSON.overlapRecall)} | ${pct(r.ORG.recall)} | ${pct(r.ORG.overlapRecall)} | ${pct(r.lowercasePERSON.recall)} |`,
  )
  .join('\n')}

## Misses at ${threshold.toFixed(2)}

| Kind | Count | Fictional examples |
| --- | ---: | --- |
${Object.entries(misses)
  .sort((a, b) => b[1] - a[1])
  .map(
    ([kind, n]) =>
      `| ${kind} | ${n.toString()} | ${(missExamples[kind] ?? []).join('; ')} |`,
  )
  .join('\n')}
`;
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}results.json`, `${JSON.stringify(results, null, 2)}\n`);
writeFileSync(`${OUT}results.md`, md);
console.log(
  `chosen ${threshold.toFixed(2)}, possible from ${possibleFrom.toFixed(2)}; ${results.seconds.toString()} s`,
);
