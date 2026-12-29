/**
 * Native-script probe (P12): models under public/models/ through
 * onnxruntime-node with the extension's own decoding, on the generated
 * dataset's independent probe set (eval/dataset/out/probe-native.jsonl:
 * whole prompts in Chinese, Arabic, Hindi and Thai, with templates of its
 * own and names never used in training or validation).
 *
 * Per script:
 * - name-free prompts: spans the extension would mask (score at least the
 *   model's threshold, or its threshold for the span's script) and
 *   "possible" spans (from its possibleFrom up to the threshold; they open
 *   the Review panel), and the prompts with any;
 * - prompts with names: PERSON and ORG recall at the threshold (exact span
 *   and type; "overlap" when a kept span of the type overlaps the value)
 *   and stray spans (kept, overlapping no value).
 *
 * Writes ml/evaluation/probe-native.md and .json.
 *
 * Usage: node scripts/eval-ner-probe.ts --models <id>,<id>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  argument,
  datasetExamples,
  loadModel,
  predict,
  type Example,
  type Predicted,
} from './ner-eval.ts';
import { limitsFor, type NerLimits } from '../src/core/detect/ner/scripts.ts';
import {
  NER_MODELS,
  NER_MODEL_ID,
  isNerModelId,
  type NerModelInfo,
} from '../src/shared/ner-model.ts';

const OUT = fileURLToPath(new URL('../../ml/evaluation/', import.meta.url));
const NO_NAME = 'native-no-name';

interface ScriptResult {
  /** Name-free prompts and what the extension would do with them. */
  plainPrompts: number;
  masked: number;
  possible: number;
  promptsMasked: number;
  promptsPossible: number;
  /** Prompts with names. */
  namedPrompts: number;
  gold: number;
  exact: number;
  overlap: number;
  stray: number;
}

interface ModelResult {
  model: string;
  threshold: number;
  possibleFrom: number;
  /** The model's per-script thresholds, when it has them. */
  limits?: NerModelInfo['byScript'];
  byScript: Record<string, ScriptResult>;
}

function empty(): ScriptResult {
  return {
    plainPrompts: 0,
    masked: 0,
    possible: 0,
    promptsMasked: 0,
    promptsPossible: 0,
    namedPrompts: 0,
    gold: 0,
    exact: 0,
    overlap: 0,
    stray: 0,
  };
}

function tally(
  into: ScriptResult,
  example: Example,
  predicted: readonly Predicted[],
  info: NerModelInfo,
): void {
  const limits = (p: Predicted): NerLimits =>
    limitsFor(info, example.text.slice(p.start, p.end), info.threshold);
  const kept = predicted.filter((p) => p.score >= limits(p).threshold);
  if ((example.hard ?? []).includes(NO_NAME)) {
    const possible = predicted.filter((p) => {
      const l = limits(p);
      return p.score >= l.possibleFrom && p.score < l.threshold;
    });
    into.plainPrompts += 1;
    into.masked += kept.length;
    into.possible += possible.length;
    if (kept.length > 0) into.promptsMasked += 1;
    if (possible.length > 0) into.promptsPossible += 1;
    return;
  }
  into.namedPrompts += 1;
  into.gold += example.gold.length;
  for (const g of example.gold) {
    if (
      kept.some(
        (p) => p.start === g.start && p.end === g.end && p.type === g.type,
      )
    )
      into.exact += 1;
    if (
      kept.some((p) => p.type === g.type && p.start < g.end && g.start < p.end)
    )
      into.overlap += 1;
  }
  for (const p of kept)
    if (!example.gold.some((g) => p.start < g.end && g.start < p.end))
      into.stray += 1;
}

async function run(
  id: string,
  examples: readonly Example[],
): Promise<ModelResult> {
  if (!isNerModelId(id)) throw new Error(`unknown model ${id}`);
  const info: NerModelInfo = NER_MODELS[id];
  const model = await loadModel(id);
  const byScript: Record<string, ScriptResult> = {};
  for (const example of examples) {
    const script = example.script ?? 'unknown';
    const into = (byScript[script] ??= empty());
    tally(into, example, await predict(model, example.text), info);
  }
  return {
    model: id,
    threshold: info.threshold,
    possibleFrom: info.possibleFrom,
    ...(info.byScript === undefined ? {} : { limits: info.byScript }),
    byScript,
  };
}

const percent = (a: number, b: number): string =>
  b === 0 ? '–' : ((100 * a) / b).toFixed(1);

function report(results: readonly ModelResult[], prompts: number): string {
  const first = results[0];
  if (first === undefined) throw new Error('no model');
  const scripts = Object.keys(first.byScript).sort();
  const head = `| Script | ${results.map((r) => `\`${r.model}\``).join(' | ')} |`;
  const rule = `| --- | ${results.map(() => '---:').join(' | ')} |`;
  const rows = (cell: (s: ScriptResult) => string): string =>
    scripts
      .map(
        (script) =>
          `| ${script} | ${results
            .map((r) => {
              const s = r.byScript[script];
              return s === undefined ? '–' : cell(s);
            })
            .join(' | ')} |`,
      )
      .join('\n');
  const thresholds = results
    .map(
      (r) =>
        `\`${r.model}\` masks from ${r.threshold.toFixed(2)}, possible from ${r.possibleFrom.toFixed(2)}${
          r.limits === undefined
            ? ''
            : ` (${Object.entries(r.limits)
                .map(
                  ([script, l]) =>
                    `${script}: ${l.threshold.toFixed(2)}, possible from ${l.possibleFrom.toFixed(2)}`,
                )
                .join('; ')})`
        }`,
    )
    .join('; ');
  return `# Native-script probe

Written by \`node scripts/eval-ner-probe.ts\`: ${prompts.toString()} prompts of eval/dataset/out/probe-native.jsonl, whole prompts in Chinese (Han), Arabic, Hindi (Devanagari) and Thai, from templates of their own and names never used in training or validation; the extension's own decoding, one sentence at a time. ${thresholds}.

## Name-free prompts: false alarms

Masked spans (prompts with any) and "possible" spans, which open the Review panel at send (prompts with any).

${head}
${rule}
${rows((s) => `${s.masked.toString()} (${s.promptsMasked.toString()}/${s.plainPrompts.toString()}); possible ${s.possible.toString()} (${s.promptsPossible.toString()})`)}

## Prompts with names: recall

PERSON and ORG values found with exact span and type, percent (overlap in brackets), and stray spans.

${head}
${rule}
${rows((s) => `${percent(s.exact, s.gold)} (${percent(s.overlap, s.gold)}) of ${s.gold.toString()}; stray ${s.stray.toString()}`)}
`;
}

const ids = argument('--models', NER_MODEL_ID).split(',');
const examples = datasetExamples('probe-native');
const results: ModelResult[] = [];
for (const id of ids) results.push(await run(id, examples));
mkdirSync(OUT, { recursive: true });
writeFileSync(
  `${OUT}probe-native.json`,
  `${JSON.stringify(results, null, 2)}\n`,
);
writeFileSync(`${OUT}probe-native.md`, report(results, examples.length));
for (const r of results)
  console.log(
    r.model,
    Object.entries(r.byScript)
      .map(
        ([script, s]) =>
          `${script}: masked ${s.masked.toString()} possible ${s.possible.toString()} / ${s.plainPrompts.toString()}, exact ${percent(s.exact, s.gold)}%`,
      )
      .join('; '),
  );
