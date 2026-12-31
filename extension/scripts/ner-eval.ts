/**
 * Shared by the NER evaluation scripts (calibrate-ner.ts, eval-ner.ts,
 * measure-names.ts): a model under public/models/ (the shipped one by
 * default) through onnxruntime-node, prediction sentence by sentence as the
 * extension does, the CoNLL-2003 reader, the generated dataset's reader
 * (eval/dataset) and a seeded generator.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AutoModelForTokenClassification,
  AutoTokenizer,
  env,
} from '@huggingface/transformers';
import { runNer, type NerModel } from '../src/core/detect/ner/run.ts';
import { nerUnits } from '../src/core/detect/ner/units.ts';
import {
  createNerModel,
  labelsFrom,
  NerInferenceError,
  NerLoadError,
  predictionsFrom,
} from '../src/offscreen/ner-model.ts';
import { parseLabels } from '../src/core/detect/ner/labels.ts';
import * as ort from 'onnxruntime-web';
import { NER_MODEL_ID } from '../src/shared/ner-model.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

export type Type = 'PERSON' | 'ORG';

export interface Gold {
  readonly start: number;
  readonly end: number;
  readonly type: Type;
}

export interface Example {
  readonly text: string;
  readonly gold: readonly Gold[];
  readonly locale: string;
  readonly lowercase: boolean;
  /** Generated dataset only: region key, script and hard-case tags. */
  readonly region?: string;
  readonly script?: string;
  readonly hard?: readonly string[];
}

export interface Predicted {
  readonly start: number;
  readonly end: number;
  readonly type: Type;
  readonly score: number;
}

// ---------------------------------------------------------------- model

export async function loadModel(id: string = NER_MODEL_ID): Promise<NerModel> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = at('../public/models/');
  const tokenizer = await AutoTokenizer.from_pretrained(id);
  const model = await AutoModelForTokenClassification.from_pretrained(id, {
    dtype: 'q8',
    device: 'cpu',
  });
  return createNerModel(tokenizer, model);
}

/**
 * The model as the extension runs it in the browser: the same int8 weights
 * on ONNX Runtime's WASM backend (onnxruntime-web, the version the build
 * ships), so its numbers do not depend on the CPU's instruction set (the
 * native backend's int8 kernels differ between processors). Tokenizer and
 * the per-piece step are the extension's (src/offscreen/ner-model.ts).
 * One WASM thread.
 */
export async function loadWasmModel(
  id: string = NER_MODEL_ID,
): Promise<NerModel> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = at('../public/models/');
  const tokenizer = await AutoTokenizer.from_pretrained(id);
  const config: unknown = JSON.parse(
    readFileSync(at(`../public/models/${id}/config.json`), 'utf8'),
  );
  const labelNames = labelsFrom(
    typeof config === 'object' && config !== null
      ? Reflect.get(config, 'id2label')
      : null,
  );
  const labels = parseLabels(labelNames);
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(
    readFileSync(at(`../public/models/${id}/onnx/model_quantized.onnx`)),
    { executionProviders: ['wasm'] },
  );
  const special = (token: string): number => {
    const value: unknown = tokenizer.convert_tokens_to_ids(token);
    if (typeof value !== 'number')
      throw new NerLoadError('special token missing');
    return value;
  };
  const cls = special('[CLS]');
  const sep = special('[SEP]');
  const ints = (values: readonly number[]): ort.Tensor =>
    new ort.Tensor(
      'int64',
      BigInt64Array.from(values, (v) => BigInt(v)),
      [1, values.length],
    );
  return {
    labels,
    tokenize: (text) => tokenizer.tokenize(text),
    classify: async (pieces) => {
      const ids: unknown = tokenizer.convert_tokens_to_ids([...pieces]);
      if (
        !Array.isArray(ids) ||
        ids.length !== pieces.length ||
        !ids.every((value) => typeof value === 'number')
      ) {
        throw new NerInferenceError('token ids missing');
      }
      const all = [cls, ...ids, sep];
      const output = await session.run({
        input_ids: ints(all),
        attention_mask: ints(all.map(() => 1)),
      });
      const logits = output.logits;
      const data = logits?.data;
      if (logits === undefined || !(data instanceof Float32Array)) {
        throw new NerInferenceError('no logits');
      }
      const [, length, width] = logits.dims;
      if (
        length !== all.length ||
        width === undefined ||
        width !== labels.length
      ) {
        throw new NerInferenceError('unexpected logits shape');
      }
      const predictions = predictionsFrom(data, width, pieces.length);
      logits.dispose();
      return predictions;
    },
  };
}

/** Spans in `text` as the extension finds them: sentence by sentence. */
export async function predict(
  model: NerModel,
  text: string,
): Promise<Predicted[]> {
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

export function conllExamples(
  folder: string,
  file: 'test.txt' | 'valid.txt' = 'test.txt',
): Example[] {
  const lines = readFileSync(`${folder}/${file}`, 'utf8').split(/\r?\n/u);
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

// ------------------------------------------------- generated dataset

interface DatasetRecord {
  text: string;
  region: string;
  locale: string;
  script: string;
  hard: string[];
  spans: { start: number; end: number; label: string }[];
}

/**
 * A split of the generated dataset (eval/dataset/out, built by its
 * generate.py): PERSON and ORG spans are the gold values (public figures
 * included: the model should find them; the extension keeps them later).
 * "probe-native" is its independent native-script probe set.
 */
export function datasetExamples(
  split: 'eval' | 'validation' | 'probe-native',
): Example[] {
  const path = at(`../../eval/dataset/out/${split}.jsonl`);
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const record = JSON.parse(line) as DatasetRecord;
      return {
        text: record.text,
        gold: record.spans
          .filter((s) => s.label === 'PERSON' || s.label === 'ORG')
          .map((s) => ({
            start: s.start,
            end: s.end,
            type: s.label === 'PERSON' ? ('PERSON' as const) : ('ORG' as const),
          })),
        locale: record.locale,
        lowercase: record.hard.includes('lowercase'),
        region: record.region,
        script: record.script,
        hard: record.hard,
      };
    });
}

/** Command-line value after `flag`, or the fallback. */
export function argument(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

/** mulberry32: small seeded generator for sampling. */
export function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
