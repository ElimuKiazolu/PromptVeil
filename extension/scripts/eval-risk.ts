/**
 * Risk-meter agreement (P13), the meter's side: the extension's own risk
 * meter on the agreement prompts (eval/risk/prompts.jsonl), each scored as
 * a Send with default settings would score it before the Review panel
 * opens: the detection module finds the values, the ones the pipeline masks
 * (and "possible" ones, which the panel offers to mask) are left out, kept
 * public names count as direct identifiers sent as written (as in
 * pipeline.ts's initial risk), and `scoreRisk` gives the level.
 *
 * Writes
 * - <out>/meter.csv: id, level, score, clues (the meter's output);
 * - <sheet> (only when it does not exist yet, so labels are never
 *   overwritten): the raters' blind sheet, one row per prompt with the text
 *   as the AI would receive it (each masked value shown as [TYPE]) and
 *   empty rater columns; the meter's levels are not in it.
 *
 * The prompts are fictional (tests/fixtures/identities.json); the text is
 * written to the sheet on purpose, for the raters.
 *
 * Usage:
 *   node scripts/eval-risk.ts [--prompts ../eval/risk/prompts.jsonl]
 *     [--out ../eval/results/risk] [--sheet ../eval/risk/labels.csv]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { needsMasking } from '../src/core/pipeline.ts';
import { scoreRisk } from '../src/core/risk/score.ts';
import type { Detection } from '../src/shared/entities.ts';
import { argument } from './ner-eval.ts';
import { createNodeDetection } from './node-detection.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

/** SHA-256 of eval/risk/prompts.jsonl as build_prompts.py writes it. */
const PROMPTS_SHA256 =
  '16448841204c47fdbbfd3f827f4e6a8c05cf98469ff6f288837c0357f6c0a5cf';

interface Prompt {
  readonly id: string;
  readonly text: string;
}

const promptsPath = argument('--prompts', at('../../eval/risk/prompts.jsonl'));
const outDir = argument('--out', at('../../eval/results/risk'));
const sheetPath = argument('--sheet', at('../../eval/risk/labels.csv'));

const bytes = readFileSync(promptsPath);
const digest = createHash('sha256').update(bytes).digest('hex');
if (digest !== PROMPTS_SHA256) {
  throw new Error(
    `prompts.jsonl is not the agreement set (sha256 ${digest}); rebuild it with eval/risk/build_prompts.py`,
  );
}
const prompts = bytes
  .toString('utf8')
  .split('\n')
  .filter((line) => line.length > 0)
  .map((line) => JSON.parse(line) as Prompt);

/** A CSV field, quoted when it needs to be. */
function csv(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** The text with each masked span replaced by its type in brackets. */
function sentView(
  text: string,
  masked: readonly { start: number; end: number; type: string }[],
): string {
  let out = '';
  let cursor = 0;
  for (const span of [...masked].sort((a, b) => a.start - b.start)) {
    if (span.start < cursor) continue;
    out += `${text.slice(cursor, span.start)}[${span.type}]`;
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

const detection = await createNodeDetection({ backend: 'wasm' });
const runtime = detection.runtimeFor([]);
const meterRows = ['id,level,score,clues'];
const sheetRows = ['id,text,rater_a,rater_b'];
for (const prompt of prompts) {
  runtime.clear();
  const found = await runtime.analyse(prompt.text);
  const masked: Detection[] = [];
  const asWritten: Detection[] = [];
  for (const item of found) {
    if (!detection.types.has(item.type)) continue;
    if (item.kept !== undefined) asWritten.push(item);
    else if (
      needsMasking(item, detection.types, () => false) ||
      item.status !== 'confirmed'
    ) {
      masked.push(item);
    }
  }
  const risk = scoreRisk(prompt.text, masked, asWritten);
  meterRows.push(
    [prompt.id, risk.level, risk.score.toString(), risk.clues.join(' ')].join(
      ',',
    ),
  );
  sheetRows.push(
    [prompt.id, csv(sentView(prompt.text, masked)), '', ''].join(','),
  );
}
detection.dispose();

mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/meter.csv`, meterRows.join('\n') + '\n', 'utf8');
console.log(`meter: ${prompts.length.toString()} prompts scored`);
if (existsSync(sheetPath)) {
  console.log('sheet exists; left as it is (labels are never overwritten)');
} else {
  writeFileSync(sheetPath, sheetRows.join('\n') + '\n', 'utf8');
  console.log('sheet written');
}
