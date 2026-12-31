/**
 * The NER model as core/detect/ner/run.ts uses it (`NerModel`), built from a
 * loaded Transformers.js tokenizer and token-classification model: the
 * label list (checked), WordPiece tokenizing, and one prediction (label and
 * softmax probability) per piece, with [CLS] and [SEP] added around them.
 *
 * Shared by the model worker (ner-worker.ts) and the calibration script
 * (scripts/calibrate-ner.ts), so both score spans the same way; the label
 * check and the per-piece step (`labelsFrom`, `predictionsFrom`) are also
 * used by the detection benchmark (scripts/benchmark-promptveil.ts), which
 * runs the model on the WASM runtime directly.
 */
import {
  Tensor,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import type { TokenPrediction } from '../core/detect/ner/decode.ts';
import { parseLabels } from '../core/detect/ner/labels.ts';
import type { NerModel } from '../core/detect/ner/run.ts';

export class NerLoadError extends Error {
  override readonly name = 'NerLoadError';
}

export class NerInferenceError extends Error {
  override readonly name = 'NerInferenceError';
}

function labelList(model: PreTrainedModel): string[] {
  return labelsFrom(Reflect.get(model.config, 'id2label'));
}

/** The label list of a model's config (`id2label`), checked. */
export function labelsFrom(id2label: unknown): string[] {
  if (typeof id2label !== 'object' || id2label === null) {
    throw new NerLoadError('model has no labels');
  }
  const entries = Object.entries(id2label);
  const labels: string[] = [];
  for (const [index, label] of entries) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || typeof label !== 'string') {
      throw new NerLoadError('model labels are malformed');
    }
    labels[i] = label;
  }
  if (labels.length !== entries.length)
    throw new NerLoadError('model labels have gaps');
  return labels;
}

function tokenId(tokenizer: PreTrainedTokenizer, token: string): number {
  const id: unknown = tokenizer.convert_tokens_to_ids(token);
  if (typeof id !== 'number') throw new NerLoadError('special token missing');
  return id;
}

export function createNerModel(
  tokenizer: PreTrainedTokenizer,
  model: PreTrainedModel,
): NerModel {
  const labels = parseLabels(labelList(model));
  const cls = tokenId(tokenizer, '[CLS]');
  const sep = tokenId(tokenizer, '[SEP]');

  const classify = async (
    pieces: readonly string[],
  ): Promise<TokenPrediction[]> => {
    const ids: unknown = tokenizer.convert_tokens_to_ids([...pieces]);
    if (
      !Array.isArray(ids) ||
      ids.length !== pieces.length ||
      !ids.every((id) => typeof id === 'number')
    ) {
      throw new NerInferenceError('token ids missing');
    }
    const all = [cls, ...ids, sep];
    const inputIds = new Tensor(
      'int64',
      BigInt64Array.from(all, (id) => BigInt(id)),
      [1, all.length],
    );
    const attention = new Tensor(
      'int64',
      new BigInt64Array(all.length).fill(1n),
      [1, all.length],
    );
    const output: unknown = await model({
      input_ids: inputIds,
      attention_mask: attention,
    });
    const logits: unknown =
      typeof output === 'object' && output !== null
        ? Reflect.get(output, 'logits')
        : null;
    if (!(logits instanceof Tensor) || logits.dims.length !== 3) {
      throw new NerInferenceError('no logits');
    }
    const [, length, width] = logits.dims;
    const data = logits.data;
    if (
      length !== all.length ||
      width !== labels.length ||
      !(data instanceof Float32Array)
    ) {
      throw new NerInferenceError('unexpected logits shape');
    }
    const predictions = predictionsFrom(data, width, pieces.length);
    // The input tensors live in JS memory; the output's is released here.
    logits.dispose();
    return predictions;
  };

  return {
    labels,
    tokenize: (text) => tokenizer.tokenize(text),
    classify,
  };
}

/**
 * One prediction per piece from a [CLS] + pieces + [SEP] row of logits
 * (`width` labels per row): the best label and its softmax probability.
 */
export function predictionsFrom(
  data: Float32Array,
  width: number,
  pieces: number,
): TokenPrediction[] {
  const predictions: TokenPrediction[] = [];
  // Rows 1 … n: the pieces (row 0 is [CLS], the last row [SEP]).
  for (let row = 1; row <= pieces; row += 1) {
    const offset = row * width;
    let best = 0;
    let max = -Infinity;
    for (let c = 0; c < width; c += 1) {
      const value = data[offset + c] ?? -Infinity;
      if (value > max) {
        max = value;
        best = c;
      }
    }
    let sum = 0;
    for (let c = 0; c < width; c += 1)
      sum += Math.exp((data[offset + c] ?? -Infinity) - max);
    predictions.push({ label: best, score: 1 / sum });
  }
  return predictions;
}
