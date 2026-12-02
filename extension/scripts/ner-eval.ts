/**
 * Shared by the NER evaluation scripts (calibrate-ner.ts, measure-names.ts):
 * the shipped model through onnxruntime-node, prediction sentence by
 * sentence as the extension does, the CoNLL-2003 reader and a seeded
 * generator.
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
import { createNerModel } from '../src/offscreen/ner-model.ts';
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
}

export interface Predicted {
  readonly start: number;
  readonly end: number;
  readonly type: Type;
  readonly score: number;
}

// ---------------------------------------------------------------- model

export async function loadModel(): Promise<NerModel> {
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

export function conllExamples(folder: string): Example[] {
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
