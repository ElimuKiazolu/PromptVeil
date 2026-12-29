/**
 * NER threshold calibration and regional coverage (P7.3; validation sets
 * since P12).
 *
 * Runs a model under public/models/ (the shipped one by default;
 * onnxruntime-node on the CPU; the same weights, tokenizer, classification
 * code (src/offscreen/ner-model.ts) and span decoding (core/detect/ner/
 * run.ts, one sentence at a time as the extension does) on two validation
 * sets, never on the sets results are reported on:
 * 1. CoNLL-2003 English valid (a local copy, research use only, never
 *    committed: see ml/convert/release/MODEL_CARD.md), PER → PERSON and
 *    ORG → ORG;
 * 2. the validation split of the generated multi-region dataset
 *    (eval/dataset/out/validation.jsonl: its own templates and names, apart
 *    from the evaluation split's).
 *
 * Entity level, exact span and type (conlleval style); also "overlap"
 * recall (some predicted span of the type overlaps the gold one: the value
 * would be partly masked). Thresholds 0.20–0.90 in steps of 0.05 on the
 * span score (mean of its words' probabilities, as the extension computes
 * it). Writes ml/calibration/<out>.json and <out>.md (aggregates and
 * fictional examples only).
 *
 * Per script (P12.3): for Han, Arabic, Devanagari and Thai, the validation
 * split's name-free prompts written wholly in that script choose the
 * script's own threshold: the lowest from the chosen one up to 0.99 at
 * which no span in the script is masked there (the fewest when none
 * reaches zero), and its "possible" floor: the lowest from the model's at
 * which no span is possible there either. A script whose values equal the
 * model's gets none of its own (src/core/detect/ner/scripts.ts).
 *
 * Usage: node scripts/calibrate-ner.ts [--model <id>] [--out results]
 *   [--conll <folder with valid.txt>]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  argument,
  conllExamples,
  datasetExamples,
  loadModel,
  predict,
  type Example,
  type Gold,
  type Predicted,
  type Type,
} from './ner-eval.ts';
import { scriptOf } from '../src/core/detect/ner/scripts.ts';
import { NER_MODEL_ID, type NerScript } from '../src/shared/ner-model.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const OUT = at('../../ml/calibration/');
const MODEL_ID = argument('--model', NER_MODEL_ID);
const OUT_NAME = argument('--out', 'results');

/** Precision the chosen threshold must keep on the multi-region set. */
export const PRECISION_FLOOR = 0.85;
/** Recall points within which thresholds count as equally good. */
export const RECALL_TOLERANCE = 0.5;
/** Precision of the spans in the "possible" band (more likely real than not). */
export const POSSIBLE_PRECISION = 0.5;
const THRESHOLDS = Array.from({ length: 15 }, (_, i) =>
  Number((0.2 + i * 0.05).toFixed(2)),
);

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

const conllFolder = argument('--conll', at('../../ml/convert/out/conll2003'));

const model = await loadModel(MODEL_ID);
const started = performance.now();
const scoreSet = async (examples: readonly Example[]): Promise<Scored[]> => {
  const out: Scored[] = [];
  for (const example of examples) {
    out.push({ example, predicted: await predict(model, example.text) });
  }
  return out;
};
const conll = await scoreSet(conllExamples(conllFolder, 'valid.txt'));
const regional = await scoreSet(datasetExamples('validation'));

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

// ------------------------------------------------ per-script limits

const NATIVE_SCRIPTS: readonly NerScript[] = [
  'Han',
  'Arabic',
  'Devanagari',
  'Thai',
];
const NO_NAME = 'native-no-name';
const steps = (from: number, to: number): number[] =>
  [...new Set([...THRESHOLDS, 0.93, 0.95, 0.97, 0.98, 0.99, from, to])]
    .filter((t) => t >= from && t <= to)
    .sort((a, b) => a - b);
const inScript = (script: NerScript, e: Example, p: Predicted): boolean =>
  scriptOf(e.text.slice(p.start, p.end)) === script;

const scriptRows = NATIVE_SCRIPTS.flatMap((script) => {
  const plain = regional.filter(
    ({ example }) =>
      example.script === script && (example.hard ?? []).includes(NO_NAME),
  );
  if (plain.length === 0) return [];
  // Spans in the script scoring from lo up to (not including) hi, in the
  // script's name-free prompts: each one a false alarm.
  const alarms = (lo: number, hi: number): number =>
    plain.reduce(
      (n, { example, predicted }) =>
        n +
        predicted.filter(
          (p) => inScript(script, example, p) && p.score >= lo && p.score < hi,
        ).length,
      0,
    );
  // Exact recall of the split's values written in the script.
  let gold = 0;
  for (const { example } of regional)
    for (const g of example.gold)
      if (scriptOf(example.text.slice(g.start, g.end)) === script) gold += 1;
  const recall = (t: number): number => {
    let found = 0;
    for (const { example, predicted } of regional)
      for (const g of example.gold)
        if (
          scriptOf(example.text.slice(g.start, g.end)) === script &&
          predicted.some(
            (p) =>
              p.score >= t &&
              p.start === g.start &&
              p.end === g.end &&
              p.type === g.type,
          )
        )
          found += 1;
    return Number((ratio(found, gold) * 100).toFixed(2));
  };
  const curve = steps(threshold, 0.99).map((t) => ({
    threshold: t,
    masked: alarms(t, Infinity),
    recall: recall(t),
  }));
  const fewest = Math.min(...curve.map((row) => row.masked));
  const own = curve.find((row) => row.masked === fewest);
  if (own === undefined) throw new Error(`no threshold for ${script}`);
  const floor =
    steps(possibleFrom, own.threshold).find(
      (lo) => alarms(lo, own.threshold) === 0,
    ) ?? own.threshold;
  return [
    {
      script,
      prompts: plain.length,
      gold,
      threshold: own.threshold,
      possibleFrom: floor,
      masked: own.masked,
      possible: alarms(floor, own.threshold),
      curve,
    },
  ];
});
const byScript = Object.fromEntries(
  scriptRows
    .filter(
      (row) => row.threshold !== threshold || row.possibleFrom !== possibleFrom,
    )
    .map((row) => [
      row.script,
      { threshold: row.threshold, possibleFrom: row.possibleFrom },
    ]),
);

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
  model: MODEL_ID,
  runtime: 'onnxruntime-node (CPU), same weights and decoding as the extension',
  cpu: cpus()[0]?.model ?? 'unknown',
  seconds: Math.round((performance.now() - started) / 1000),
  precisionFloor: PRECISION_FLOOR,
  possiblePrecision: POSSIBLE_PRECISION,
  chosenThreshold: threshold,
  possibleFrom,
  byScript,
  scripts: scriptRows,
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

Model \`${MODEL_ID}\` (${results.runtime}), run by \`node scripts/calibrate-ner.ts --model ${MODEL_ID}\` in \`extension/\` on ${results.cpu} (${results.seconds.toString()} s). Entity level, exact span and type; "overlap R" counts a value as found when a span of its type overlaps it (it would be partly masked). Span score = mean of its words' probabilities, as the extension computes it; one sentence at a time.

"Stray P" counts as wrong only spans that overlap no real name or organisation (a span over ordinary words, which garbles the prompt or blocks a save); a span cut too short or too long, or of the other type, still masks a real value and counts as right there.

Choice: among thresholds whose stray precision is at least ${pct(PRECISION_FLOOR * 100)} % on both sets, those whose recall (PERSON and ORG together, exact and overlap) is within ${RECALL_TOLERANCE.toString()} points of the best on the multi-region validation split; of these the highest: **${threshold.toFixed(2)}**. "Possible" band (shown in Review, P9, never masked automatically): scores from **${possibleFrom.toFixed(2)}** up to it, the lowest bound at which spans in the band are still at least ${pct(POSSIBLE_PRECISION * 100)} % stray-precise on both sets.

## Per-script limits

Name-free validation prompts written wholly in one script: spans in that script masked at each threshold (each one a false alarm), and exact recall of the split's values written in it. Chosen per script: the lowest threshold from ${threshold.toFixed(2)} at which none is masked (the fewest when none reaches zero), and the lowest "possible" floor from ${possibleFrom.toFixed(2)} at which none is possible either. A script whose values equal the model's uses the model's.

| Script | Name-free prompts | Values | Threshold | Possible from | Masked there | Possible there |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
${scriptRows
  .map(
    (r) =>
      `| ${r.script} | ${r.prompts.toString()} | ${r.gold.toString()} | ${r.threshold.toFixed(2)} | ${r.possibleFrom.toFixed(2)} | ${r.masked.toString()} | ${r.possible.toString()} |`,
  )
  .join('\n')}

| Script | ${steps(threshold, 0.99)
  .map((t) => t.toFixed(2))
  .join(' | ')} |
| --- | ${steps(threshold, 0.99)
  .map(() => '---:')
  .join(' | ')} |
${scriptRows
  .map(
    (r) =>
      `| ${r.script} masked / recall | ${r.curve.map((c) => `${c.masked.toString()} / ${pct(c.recall)}`).join(' | ')} |`,
  )
  .join('\n')}

## Multi-region validation split (fictional, eval/dataset)

${regional.length.toString()} prompts, ${locales.length.toString()} locales: the generated dataset's validation split (its own templates and name words; see eval/dataset/DATA-CARD.md). Calibration never reads the evaluation split.

${table(regionalCurve)}

Cased prompts only:

${table(results.sets.multiRegion.casedCurve)}

Lower-case chat prompts only:

${table(results.sets.multiRegion.lowercaseCurve)}

## CoNLL-2003 English valid (${conll.length.toString()} sentences, local copy, research use only)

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
writeFileSync(
  `${OUT}${OUT_NAME}.json`,
  `${JSON.stringify(results, null, 2)}\n`,
);
writeFileSync(`${OUT}${OUT_NAME}.md`, md);
console.log(
  `chosen ${threshold.toFixed(2)}, possible from ${possibleFrom.toFixed(2)}; per script ${JSON.stringify(byScript)}; ${results.seconds.toString()} s`,
);
