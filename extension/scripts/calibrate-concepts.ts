/**
 * Concept-matching calibration and evaluation (FB-1.4): the shipped
 * sentence-embedding model (onnxruntime-node; the same tokenizer, model and
 * pooling as the extension: src/offscreen/embed-model.ts) and the
 * extension's matcher (src/core/concepts/match.ts) on the labelled set of
 * eval/concepts (python generate.py first).
 *
 * Every sentence is matched against all six concepts, as one user with six
 * concepts would see it. A sentence counts as found when the concept it is
 * about matches it (exact concept); a match on a sentence about no concept,
 * or about another one, is a false alarm.
 *
 * Threshold: on the validation split, the highest F1 among thresholds whose
 * precision is at least PRECISION_FLOOR (ties: the higher threshold, fewer
 * false alarms). The evaluation split is read only to report the chosen
 * threshold's precision, recall and F1 (by keywords and meaning together,
 * and by meaning alone), per concept and per group ("plain" ordinary
 * prompts; "general": the concept's subject asked in general).
 *
 * Writes ml/calibration/concepts-results.json and .md.
 *
 * Usage: node scripts/calibrate-concepts.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadEmbedModel } from './embed-eval.ts';
import {
  anchorTexts,
  indexConcept,
  isMeaningUnit,
  matchUnits,
  type ConceptIndex,
} from '../src/core/concepts/match.ts';
import type { Concept } from '../src/core/concepts/types.ts';
import { EMBED_MODEL_ID } from '../src/shared/embed-model.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const DATA = at('../../eval/concepts/out/');
const OUT = at('../../ml/calibration/');

/**
 * Precision the threshold must keep on validation. The "general" sentences
 * (a concept's subject asked in general) count as false alarms, and even
 * keywords alone reach only about 88 % on them, so the floor is below the
 * NER model's 85 % stray precision would suggest for ordinary text.
 */
export const PRECISION_FLOOR = 0.8;
const THRESHOLDS = Array.from({ length: 29 }, (_, i) =>
  Number((0.2 + i * 0.025).toFixed(3)),
);

interface Row {
  readonly id: string;
  readonly split: 'validation' | 'evaluation';
  readonly text: string;
  readonly concept: string | null;
  readonly group: 'about' | 'plain' | 'general';
}

interface Defined {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly keywords: string[];
  readonly examples: string[];
}

function readRows(name: string): Row[] {
  return readFileSync(`${DATA}${name}.jsonl`, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Row);
}

const defined = JSON.parse(
  readFileSync(`${DATA}concepts.json`, 'utf8'),
) as Defined[];
const concepts: Concept[] = defined.map((c) => ({
  ...c,
  action: 'mask',
  standIn: `[a private ${c.label} matter]`,
  profile: null,
  createdAt: 0,
}));

const model = await loadEmbedModel();
const started = performance.now();
const cache = new Map<string, Float32Array>();
const embed = async (text: string): Promise<Float32Array> => {
  const known = cache.get(text);
  if (known !== undefined) return known;
  const vector = await model.embed(text);
  cache.set(text, vector);
  return vector;
};

const indexes: ConceptIndex[] = [];
for (const concept of concepts) {
  const anchors: Float32Array[] = [];
  for (const text of anchorTexts(concept)) anchors.push(await embed(text));
  indexes.push(indexConcept(concept, anchors));
}
const withoutKeywords: ConceptIndex[] = concepts.map((concept, i) =>
  indexConcept({ ...concept, keywords: [] }, indexes[i]?.anchors ?? []),
);

interface Scored {
  readonly row: Row;
  readonly vector: Float32Array | null;
}

const score = async (rows: readonly Row[]): Promise<Scored[]> => {
  const out: Scored[] = [];
  for (const row of rows) {
    out.push({
      row,
      vector: isMeaningUnit(row.text) ? await embed(row.text) : null,
    });
  }
  return out;
};

const validation = await score(readRows('validation'));
const evaluation = await score(readRows('evaluation'));

interface Counts {
  tp: number;
  fp: number;
  fn: number;
  /** False alarms by group. */
  alarms: Record<Row['group'], number>;
  /** Sentences per group. */
  sizes: Record<Row['group'], number>;
}

function count(
  scored: readonly Scored[],
  threshold: number,
  index: readonly ConceptIndex[],
  filter: (row: Row) => boolean = () => true,
  /** Count only this concept's matches (its own row of the table). */
  only?: string,
): Counts {
  const c: Counts = {
    tp: 0,
    fp: 0,
    fn: 0,
    alarms: { about: 0, plain: 0, general: 0 },
    sizes: { about: 0, plain: 0, general: 0 },
  };
  for (const { row, vector } of scored) {
    if (!filter(row)) continue;
    c.sizes[row.group] += 1;
    const unit = { start: 0, end: row.text.length, text: row.text };
    const hit = matchUnits([unit], [vector], index, threshold)[0];
    const matched = hit?.concept.id ?? null;
    const found = only === undefined || matched === only ? matched : null;
    if (row.concept !== null && found === row.concept) c.tp += 1;
    else {
      if (row.concept !== null) c.fn += 1;
      if (found !== null) {
        c.fp += 1;
        c.alarms[row.group] += 1;
      }
    }
  }
  return c;
}

const ratio = (a: number, b: number): number => (b === 0 ? 0 : a / b);
function prf(c: Counts) {
  const precision = ratio(c.tp, c.tp + c.fp);
  const recall = ratio(c.tp, c.tp + c.fn);
  const pct = (n: number): number => Number((n * 100).toFixed(2));
  return {
    precision: pct(precision),
    recall: pct(recall),
    f1: pct(ratio(2 * precision * recall, precision + recall)),
    tp: c.tp,
    fp: c.fp,
    fn: c.fn,
    alarms: c.alarms,
    sizes: c.sizes,
  };
}

const curve = (scored: readonly Scored[], index: readonly ConceptIndex[]) =>
  THRESHOLDS.map((threshold) => ({
    threshold,
    ...prf(count(scored, threshold, index)),
  }));

const validationCurve = curve(validation, indexes);
const meaningCurve = curve(validation, withoutKeywords);
const eligible = validationCurve.filter(
  (row) => row.precision >= PRECISION_FLOOR * 100,
);
const best = Math.max(...eligible.map((row) => row.f1));
const chosen = eligible
  .filter((row) => row.f1 === best)
  .sort((a, b) => b.threshold - a.threshold)[0];
if (chosen === undefined)
  throw new Error('no threshold meets the precision floor');
const threshold = chosen.threshold;

const keywordOnly = (scored: readonly Scored[]) =>
  prf(
    count(
      scored.map((s) => ({ ...s, vector: null })),
      threshold,
      indexes,
    ),
  );
const report = (scored: readonly Scored[]) => ({
  combined: prf(count(scored, threshold, indexes)),
  meaningOnly: prf(count(scored, threshold, withoutKeywords)),
  keywordsOnly: keywordOnly(scored),
  byConcept: Object.fromEntries(
    concepts.map((concept) => [
      concept.id,
      prf(
        count(
          scored,
          threshold,
          indexes,
          (row) => row.concept === concept.id || row.concept === null,
          concept.id,
        ),
      ),
    ]),
  ),
});

const results = {
  model: EMBED_MODEL_ID,
  runtime:
    'onnxruntime-node (CPU), same weights, tokenizer and pooling as the extension',
  cpu: cpus()[0]?.model ?? 'unknown',
  seconds: Math.round((performance.now() - started) / 1000),
  precisionFloor: PRECISION_FLOOR,
  chosenThreshold: threshold,
  sizes: {
    validation: chosen.sizes,
    evaluation: prf(count(evaluation, threshold, indexes)).sizes,
  },
  validation: {
    curve: validationCurve,
    meaningCurve,
    atThreshold: report(validation),
  },
  evaluation: report(evaluation),
};

const f = (n: number): string => n.toFixed(1);
const line = (name: string, r: ReturnType<typeof prf>): string =>
  `| ${name} | ${f(r.precision)} | ${f(r.recall)} | ${f(r.f1)} | ${r.tp.toString()} | ${r.fp.toString()} | ${r.fn.toString()} | ${r.alarms.plain.toString()} / ${r.sizes.plain.toString()} | ${r.alarms.general.toString()} / ${r.sizes.general.toString()} |`;
const head =
  '| | Precision | Recall | F1 | Found | False alarms | Missed | Alarms on plain prompts | Alarms on general questions |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |';
const md = `# Concept matching: calibration and evaluation

Model \`${EMBED_MODEL_ID}\` (${results.runtime}), run by \`node scripts/calibrate-concepts.ts\` in \`extension/\` on ${results.cpu} (${results.seconds.toString()} s). Data: eval/concepts (\`python generate.py\`): six fictional concepts with a description, keywords and two example sentences each, as a user would define them; sentences about one of them ("about"), ordinary prompts ("plain") and the concepts' subjects asked in general, not about the user ("general", labelled no match). Validation and evaluation come from disjoint templates and fillers. Validation: ${results.sizes.validation.about.toString()} about, ${results.sizes.validation.plain.toString()} plain, ${results.sizes.validation.general.toString()} general sentences; evaluation: ${results.sizes.evaluation.about.toString()}, ${results.sizes.evaluation.plain.toString()}, ${results.sizes.evaluation.general.toString()}.

Every sentence is matched against all six concepts. Found: the sentence's own concept matched; a false alarm: a concept matched a sentence about no concept or about another one. Meaning: cosine of the sentence's embedding and the closest of the concept's description and examples; sentences of fewer than three words are matched by keywords only.

Choice: on the validation split, the highest F1 among thresholds with precision at least ${f(PRECISION_FLOOR * 100)} % (ties: the higher threshold): **${threshold.toFixed(3)}**. The evaluation split is used only for the figures below.

## Evaluation split at ${threshold.toFixed(3)}

${head}
${line('Keywords and meaning (as shipped)', results.evaluation.combined)}
${line('Meaning only', results.evaluation.meaningOnly)}
${line('Keywords only', results.evaluation.keywordsOnly)}

Per concept (its own sentences and every sentence about no concept; false alarms: this concept matching a sentence about none):

${head}
${concepts.map((c) => line(c.label, results.evaluation.byConcept[c.id] ?? prf(count([], 0, indexes)))).join('\n')}

## Validation split

At ${threshold.toFixed(3)}:

${head}
${line('Keywords and meaning', results.validation.atThreshold.combined)}
${line('Meaning only', results.validation.atThreshold.meaningOnly)}
${line('Keywords only', results.validation.atThreshold.keywordsOnly)}

Curve (keywords and meaning; meaning only):

| Threshold | P | R | F1 | Meaning-only P | R | F1 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${validationCurve
  .map((row, i) => {
    const m = meaningCurve[i];
    return `| ${row.threshold.toFixed(3)}${row.threshold === threshold ? ' ◀' : ''} | ${f(row.precision)} | ${f(row.recall)} | ${f(row.f1)} | ${m === undefined ? '–' : `${f(m.precision)} | ${f(m.recall)} | ${f(m.f1)}`} |`;
  })
  .join('\n')}
`;
mkdirSync(OUT, { recursive: true });
writeFileSync(
  `${OUT}concepts-results.json`,
  `${JSON.stringify(results, null, 2)}\n`,
);
writeFileSync(`${OUT}concepts-results.md`, md);
const e = results.evaluation.combined;
console.log(
  `threshold ${threshold.toFixed(3)}: evaluation P ${f(e.precision)} R ${f(e.recall)} F1 ${f(e.f1)} (meaning only F1 ${f(results.evaluation.meaningOnly.f1)}); ${results.seconds.toString()} s`,
);
