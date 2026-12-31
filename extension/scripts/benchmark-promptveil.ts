/**
 * Detection benchmark (P13), PromptVeil's side: the shipped detector on the
 * benchmark's inputs (eval/benchmark/build_inputs.py), through the
 * extension's own code.
 *
 * Each prompt is detected as a Send in a fresh conversation with default
 * settings: the detection module (rules, every country pack, the shipped
 * NER model with its calibrated and per-script thresholds, name lists, public names, the merge) via
 * `runtime.analyse`, and the pipeline's own rule for what it masks
 * (`needsMasking`: confirmed values of a masked type; kept public names are
 * not masked). Every type is masked, as the defaults have it. "Possible"
 * values (shown in the Review panel, not masked) are written too, marked,
 * and are not counted by the scorer's headline figures.
 *
 * Home regions (from the browser's locale in the extension): `--home region`
 * (default) uses the prompt's region when it is one of the country packs'
 * and none otherwise; `--home none` uses none for every prompt.
 *
 * Public names: `--public keep` (default, settings.keepPublicNames) leaves
 * well-known public names as written; `--public mask` masks them (the
 * setting switched off), a sensitivity run for news text such as CoNLL.
 *
 * Model runtime: `--backend wasm` (default) runs the int8 model on ONNX
 * Runtime's WASM backend, as the extension does in the browser (the same
 * numbers on every processor); `--backend native` on onnxruntime-node,
 * whose int8 kernels differ between processors (a comparison only).
 *
 * Latency: wall time of analyse() per prompt, the model loaded and warmed
 * on the first prompts beforehand (not timed), results cache cleared before
 * each prompt.
 *
 * Writes <out>/promptveil[-home-none]/{eval,probe,conll,crypto}.jsonl (id, spans
 * with code-point offsets, type, subtype, status, ms) and meta.json
 * (model, hashes, runtime, machine). No prompt text is written.
 *
 * Usage:
 *   node scripts/benchmark-promptveil.ts --inputs ../eval/benchmark/out/inputs
 *     [--out ../eval/benchmark/out/predictions] [--home region|none]
 *     [--public keep|mask] [--sets eval,probe,conll,crypto] [--limit N]
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  createDetection,
  type DetectionConfig,
  type DetectionRuntime,
} from '../src/core/detect/bundle.ts';
import type { NerBatch } from '../src/core/detect/ner/cache.ts';
import { runNer } from '../src/core/detect/ner/run.ts';
import type { Yielder } from '../src/core/detect/schedule.ts';
import { needsMasking } from '../src/core/pipeline.ts';
import { COUNTRY_CODES, type CountryCode } from '../src/shared/country.ts';
import {
  ENTITY_TYPES,
  type Detection,
  type EntityType,
} from '../src/shared/entities.ts';
import { NER_MODEL_ID } from '../src/shared/ner-model.ts';
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts';
import { argument, loadModel, loadWasmModel } from './ner-eval.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(at(path), 'utf8')) as unknown;

interface Input {
  readonly id: string;
  readonly region: string;
  readonly text: string;
}

interface OutSpan {
  readonly start: number;
  readonly end: number;
  readonly type: EntityType;
  readonly subtype: string | null;
  readonly status: 'masked' | 'possible';
}

const SETS = ['eval', 'probe', 'conll', 'crypto'] as const;
type SetName = (typeof SETS)[number];
const isSet = (value: string): value is SetName =>
  (SETS as readonly string[]).includes(value);

const inputsDir = argument('--inputs', at('../../eval/benchmark/out/inputs'));
const outRoot = argument('--out', at('../../eval/benchmark/out/predictions'));
const home = argument('--home', 'region');
if (home !== 'region' && home !== 'none') {
  throw new Error('--home is region or none');
}
const sets = argument('--sets', SETS.join(',')).split(',');
const unknownSet = sets.find((name) => !isSet(name));
if (unknownSet !== undefined) throw new Error(`unknown set ${unknownSet}`);
const limitArg = argument('--limit', '');
const limit = limitArg === '' ? Infinity : Number(limitArg);
const publicNames = argument('--public', 'keep');
if (publicNames !== 'keep' && publicNames !== 'mask') {
  throw new Error('--public is keep or mask');
}
const tool =
  publicNames === 'mask'
    ? 'promptveil-public-masked'
    : home === 'region'
      ? 'promptveil'
      : 'promptveil-home-none';
const outDir = `${outRoot}/${tool}`;
mkdirSync(outDir, { recursive: true });

// ------------------------------------------------------------- detector

const backend = argument('--backend', 'wasm');
if (backend !== 'wasm' && backend !== 'native') {
  throw new Error('--backend is wasm or native');
}
const model = backend === 'wasm' ? await loadWasmModel() : await loadModel();
const batch: NerBatch = async (texts) => {
  const out = [];
  for (const text of texts) out.push((await runNer(text, model)).spans);
  return out;
};
const immediate: Yielder = { now: () => 0, yieldNow: () => Promise.resolve() };
const types = new Set<EntityType>(ENTITY_TYPES);
const nerAccess = {
  batch,
  loadPublicNames: () =>
    Promise.resolve(readJson('../public/lists/public-names.json')),
  loadCommonWords: () =>
    Promise.resolve(readJson('../public/lists/common-words.json')),
  loadOrdinaryWords: () =>
    Promise.resolve(readJson('../public/lists/ordinary-words.json')),
};
const wordLoader = (name: string): Promise<unknown> =>
  Promise.resolve(readJson(`../public/data/${name}.json`));

const isCountry = (value: string): value is CountryCode =>
  (COUNTRY_CODES as readonly string[]).includes(value);

/** One runtime per home region, as one browser profile would have. */
const runtimes = new Map<string, DetectionRuntime>();
function runtimeFor(region: string): DetectionRuntime {
  const homeRegions: CountryCode[] =
    home === 'region' && isCountry(region) ? [region] : [];
  const key = homeRegions.join(',');
  const existing = runtimes.get(key);
  if (existing !== undefined) return existing;
  const config: DetectionConfig = {
    homeRegions,
    preferredRegions: [],
    entityTypes: types,
    idPacks: DEFAULT_SETTINGS.idPacks,
    keepCity: DEFAULT_SETTINGS.keepCity,
    maskPrivateIps: DEFAULT_SETTINGS.maskPrivateIps,
    nerThreshold: DEFAULT_SETTINGS.nerThreshold,
    keepPublicNames: publicNames === 'keep',
  };
  const runtime = createDetection(config, immediate, wordLoader, nerAccess);
  runtimes.set(key, runtime);
  return runtime;
}

/** UTF-16 offset → code-point offset, for one text. */
function codePointOffsets(text: string): (offset: number) => number {
  const map = new Int32Array(text.length + 1);
  let points = 0;
  for (let i = 0; i < text.length; i += 1) {
    map[i] = points;
    const code = text.charCodeAt(i);
    const next = text.charCodeAt(i + 1);
    if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      map[i + 1] = points;
      i += 1;
    }
    points += 1;
  }
  map[text.length] = points;
  return (offset) => map[offset] ?? points;
}

function spansOf(text: string, found: readonly Detection[]): OutSpan[] {
  const toPoint = codePointOffsets(text);
  const out: OutSpan[] = [];
  for (const detection of found) {
    const masked = needsMasking(detection, types, () => false);
    const possible =
      !masked &&
      detection.status !== 'confirmed' &&
      detection.kept === undefined &&
      types.has(detection.type);
    if (!masked && !possible) continue;
    out.push({
      start: toPoint(detection.start),
      end: toPoint(detection.end),
      type: detection.type,
      subtype: detection.subtype,
      status: masked ? 'masked' : 'possible',
    });
  }
  return out;
}

function readInputs(name: SetName): Input[] {
  const lines = readFileSync(`${inputsDir}/${name}.jsonl`, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
  return lines
    .map((line) => JSON.parse(line) as Input)
    .slice(0, Number.isFinite(limit) ? limit : undefined);
}

const sha256File = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

// Warm-up (not timed): loads the lists and runs the model's first passes.
const warm = runtimeFor('GB');
for (const text of [
  'Please write to Dana Whitfield at dana.whitfield@example.com.',
  'Mark the date: the review is on Friday.',
]) {
  await warm.analyse(text);
}
warm.clear();

const counts: Record<string, number> = {};
for (const name of sets) {
  if (!isSet(name)) continue;
  const inputs = readInputs(name);
  const lines: string[] = [];
  for (const input of inputs) {
    const runtime = runtimeFor(input.region);
    runtime.clear();
    const begin = performance.now();
    const found = await runtime.analyse(input.text);
    const ms = performance.now() - begin;
    lines.push(
      JSON.stringify({
        id: input.id,
        ms: Math.round(ms * 1000) / 1000,
        spans: spansOf(input.text, found),
      }),
    );
  }
  writeFileSync(`${outDir}/${name}.jsonl`, lines.join('\n') + '\n', 'utf8');
  counts[name] = inputs.length;
  console.log(`${tool} ${name}: ${String(inputs.length)} prompts`);
}

const modelsPin = readJson('./models.json') as {
  models: {
    id: string;
    release: { repo: string; tag: string };
    files: { path: string; sha256: string }[];
  }[];
};
const pin = modelsPin.models.find((entry) => entry.id === NER_MODEL_ID);
const packageJson = readJson('../package.json') as {
  version: string;
  dependencies: Record<string, string>;
};
const cpu = cpus()[0];
const meta = {
  tool,
  version: packageJson.version,
  model: NER_MODEL_ID,
  modelRelease: pin?.release ?? null,
  modelFiles: pin?.files.map((file) => ({
    path: file.path,
    sha256: file.sha256,
    matches:
      sha256File(at(`../public/models/${NER_MODEL_ID}/${file.path}`)) ===
      file.sha256,
  })),
  threshold: DEFAULT_SETTINGS.nerThreshold,
  home,
  publicNames,
  inputs: Object.fromEntries(
    sets.map((name) => [name, sha256File(`${inputsDir}/${name}.jsonl`)]),
  ),
  prompts: counts,
  runtime: {
    node: process.version,
    transformers: packageJson.dependencies['@huggingface/transformers'],
    backend:
      backend === 'wasm'
        ? 'onnxruntime-web (WASM, one thread), int8 weights, as the extension runs it'
        : 'onnxruntime-node (native CPU), int8 weights',
  },
  machine: {
    platform: `${platform()} ${release()}`,
    cpu: cpu?.model ?? 'unknown',
    threads: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
  },
};
writeFileSync(`${outDir}/meta.json`, JSON.stringify(meta, null, 2) + '\n');
for (const runtime of runtimes.values()) runtime.dispose();
