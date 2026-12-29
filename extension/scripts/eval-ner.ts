/**
 * NER evaluation per region (P12): a model under public/models/ through
 * onnxruntime-node with the extension's own classification and decoding
 * (one sentence at a time), on
 * 1. the evaluation split of the generated multi-region dataset
 *    (eval/dataset/out/eval.jsonl; never used for training, model choice or
 *    calibration), PERSON and ORG;
 * 2. CoNLL-2003 English test (local copy, research use only), PER and ORG.
 *
 * A span counts when its score reaches the model's masking threshold
 * (--threshold, the value calibrate-ner.ts chose on the validation sets;
 * at that value a model's per-script thresholds apply too, as in the
 * extension: src/core/detect/ner/scripts.ts).
 * Entity level, exact span and type; "overlap R" counts a value as found
 * when a span of its type overlaps it. Writes ml/evaluation/<model>.json.
 *
 * With --compare a,b,…: reads those result files and writes
 * ml/evaluation/comparison.md (F1 per region, hard case and on CoNLL).
 *
 * Usage:
 *   node scripts/eval-ner.ts --model <id> --threshold 0.40 [--conll <folder>]
 *   node scripts/eval-ner.ts --compare <id>,<id>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  argument,
  conllExamples,
  datasetExamples,
  loadModel,
  predict,
  type Example,
  type Predicted,
  type Type,
} from './ner-eval.ts';
import { limitsFor } from '../src/core/detect/ner/scripts.ts';
import {
  NER_MODELS,
  NER_MODEL_ID,
  isNerModelId,
  type NerModelInfo,
} from '../src/shared/ner-model.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const OUT = at('../../ml/evaluation/');

interface Counts {
  tp: number;
  fp: number;
  fn: number;
  overlap: number;
  gold: number;
  /** Kept spans that overlap no gold value of any type (false alarms). */
  stray: number;
  examples: number;
}

interface Score {
  precision: number;
  recall: number;
  f1: number;
  overlapRecall: number;
  gold: number;
  /** Stray spans (see Counts) and the prompts they were counted over. */
  stray: number;
  examples: number;
}

interface Result {
  model: string;
  threshold: number;
  /** The model's per-script thresholds, when it has them and they applied. */
  byScript?: NerModelInfo['byScript'];
  cpu: string;
  seconds: number;
  prompts: number;
  overall: Record<Type | 'ALL', Score>;
  byRegion: Record<string, Record<Type | 'ALL', Score>>;
  byHard: Record<string, Score>;
  conll: Record<Type | 'ALL', Score>;
}

interface Scored {
  readonly example: Example;
  /** The spans the extension would mask. */
  readonly kept: readonly Predicted[];
}

function count(
  scored: readonly Scored[],
  type: Type | 'ALL',
  filter: (example: Example) => boolean = () => true,
): Counts {
  const c: Counts = {
    tp: 0,
    fp: 0,
    fn: 0,
    overlap: 0,
    gold: 0,
    stray: 0,
    examples: 0,
  };
  for (const { example, kept: all } of scored) {
    if (!filter(example)) continue;
    c.examples += 1;
    const kept = all.filter((p) => type === 'ALL' || p.type === type);
    const gold = example.gold.filter((g) => type === 'ALL' || g.type === type);
    c.gold += gold.length;
    for (const g of gold) {
      if (
        kept.some(
          (p) => p.start === g.start && p.end === g.end && p.type === g.type,
        )
      )
        c.tp += 1;
      else c.fn += 1;
      if (
        kept.some(
          (p) => p.type === g.type && p.start < g.end && g.start < p.end,
        )
      )
        c.overlap += 1;
    }
    for (const p of kept) {
      if (
        !gold.some(
          (g) => g.start === p.start && g.end === p.end && g.type === p.type,
        )
      )
        c.fp += 1;
      if (!example.gold.some((g) => p.start < g.end && g.start < p.end))
        c.stray += 1;
    }
  }
  return c;
}

const ratio = (a: number, b: number): number => (b === 0 ? 0 : a / b);
const round = (n: number): number => Number((n * 100).toFixed(2));
function score(c: Counts): Score {
  const precision = ratio(c.tp, c.tp + c.fp);
  const recall = ratio(c.tp, c.tp + c.fn);
  return {
    precision: round(precision),
    recall: round(recall),
    f1: round(ratio(2 * precision * recall, precision + recall)),
    overlapRecall: round(ratio(c.overlap, c.gold)),
    gold: c.gold,
    stray: c.stray,
    examples: c.examples,
  };
}

const types = (
  scored: readonly Scored[],
  filter?: (e: Example) => boolean,
): Record<Type | 'ALL', Score> => ({
  PERSON: score(count(scored, 'PERSON', filter)),
  ORG: score(count(scored, 'ORG', filter)),
  ALL: score(count(scored, 'ALL', filter)),
});

async function evaluate(id: string, threshold: number): Promise<Result> {
  if (!isNerModelId(id)) throw new Error(`unknown model ${id}`);
  const info: NerModelInfo = NER_MODELS[id];
  const model = await loadModel(id);
  const started = performance.now();
  const run = async (examples: readonly Example[]): Promise<Scored[]> => {
    const out: Scored[] = [];
    for (const example of examples) {
      const predicted = await predict(model, example.text);
      const kept = predicted.filter(
        (p) =>
          p.score >=
          limitsFor(info, example.text.slice(p.start, p.end), threshold)
            .threshold,
      );
      out.push({ example, kept });
    }
    return out;
  };
  const prompts = await run(datasetExamples('eval'));
  const conll = await run(
    conllExamples(argument('--conll', at('../../ml/convert/out/conll2003'))),
  );
  const regions = [...new Set(prompts.map((s) => s.example.region ?? ''))];
  const hard = [
    ...new Set(prompts.flatMap((s) => s.example.hard ?? [])),
  ].sort();
  return {
    model: id,
    threshold,
    ...(threshold === info.threshold && info.byScript !== undefined
      ? { byScript: info.byScript }
      : {}),
    cpu: cpus()[0]?.model ?? 'unknown',
    seconds: Math.round((performance.now() - started) / 1000),
    prompts: prompts.length,
    overall: types(prompts),
    byRegion: Object.fromEntries(
      regions.map((r) => [r, types(prompts, (e) => e.region === r)]),
    ),
    byHard: Object.fromEntries(
      ['none', ...hard].map((h): [string, Score] => [
        h,
        score(
          count(prompts, 'ALL', (e) =>
            h === 'none'
              ? (e.hard ?? []).length === 0
              : (e.hard ?? []).includes(h),
          ),
        ),
      ]),
    ),
    conll: types(conll),
  };
}

function compare(ids: readonly string[]): string {
  const results = ids.map(
    (id) => JSON.parse(readFileSync(`${OUT}${id}.json`, 'utf8')) as Result,
  );
  const scripts = (r: Result): string =>
    r.byScript === undefined
      ? ''
      : `; ${Object.entries(r.byScript)
          .map(([script, l]) => `${script} ${l.threshold.toFixed(2)}`)
          .join(', ')}`;
  const head = `| | ${results.map((r) => `\`${r.model}\` (${r.threshold.toFixed(2)}${scripts(r)})`).join(' | ')} |`;
  const rule = `| --- | ${results.map(() => '---:').join(' | ')} |`;
  const row = (label: string, pick: (r: Result) => Score | undefined): string =>
    `| ${label} | ${results.map((r) => pick(r)?.f1.toFixed(1) ?? '–').join(' | ')} |`;
  const strayRow = (
    label: string,
    pick: (r: Result) => Score | undefined,
  ): string =>
    `| ${label} | ${results
      .map((r) => {
        const s = pick(r);
        return s === undefined || s.examples === 0
          ? '–'
          : `${((100 * s.stray) / s.examples).toFixed(1)} (${s.stray.toString()})`;
      })
      .join(' | ')} |`;
  const first = results[0];
  if (first === undefined) throw new Error('nothing to compare');
  const regions = Object.keys(first.byRegion);
  const hard = Object.keys(first.byHard);
  return `# NER evaluation: comparison

Entity F1 (exact span and type, PERSON and ORG) at each model's masking threshold (in brackets), through the extension's own decoding, written by \`node scripts/eval-ner.ts --compare\`. Evaluation split of eval/dataset (never trained on, never used to choose a model or a threshold) and CoNLL-2003 English test (PER and ORG only; the CoNLL figure for the release gate is eval_conll.py's argmax F1 over all four types).

## By region (PERSON and ORG)

${head}
${rule}
${regions.map((r) => row(r, (x) => x.byRegion[r]?.ALL)).join('\n')}
${row('**All regions**', (x) => x.overall.ALL)}
${row('PERSON', (x) => x.overall.PERSON)}
${row('ORG', (x) => x.overall.ORG)}

## Hard cases (PERSON and ORG)

${head}
${rule}
${hard.map((h) => row(h, (x) => x.byHard[h])).join('\n')}

## False alarms: stray spans per 100 prompts

Spans at the threshold that overlap no real name or organisation (an ordinary word masked, or a save blocked). The "ordinary-words" prompts hold no names at all, so this is the only figure for them (their F1 is 0 by definition).

${head}
${rule}
${strayRow('All prompts', (x) => x.overall.ALL)}
${hard.map((h) => strayRow(h, (x) => x.byHard[h])).join('\n')}

## CoNLL-2003 test (PER and ORG, at the threshold)

${head}
${rule}
${row('PERSON', (x) => x.conll.PERSON)}
${row('ORG', (x) => x.conll.ORG)}
${row('Both', (x) => x.conll.ALL)}
`;
}

mkdirSync(OUT, { recursive: true });
const compareIds = argument('--compare', '');
if (compareIds !== '') {
  writeFileSync(`${OUT}comparison.md`, compare(compareIds.split(',')));
  console.log(`wrote ${OUT}comparison.md`);
} else {
  const id = argument('--model', NER_MODEL_ID);
  const threshold = Number(argument('--threshold', ''));
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold >= 1)
    throw new Error('--threshold <0..1> is required (from calibrate-ner.ts)');
  const result = await evaluate(id, threshold);
  writeFileSync(`${OUT}${id}.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log(
    `${id} at ${threshold.toFixed(2)}: F1 ${result.overall.ALL.f1.toFixed(1)} (lowest region ${Math.min(...Object.values(result.byRegion).map((r) => r.ALL.f1)).toFixed(1)}), CoNLL PER+ORG ${result.conll.ALL.f1.toFixed(1)}; ${result.seconds.toString()} s`,
  );
}
