/**
 * The NER model's Web Worker (TR-N1), started by the offscreen document.
 *
 * Loads the tokenizer and the int8 model from the extension's own files
 * (`allowRemoteModels = false`, ONNX Runtime's WASM from `ort/`; nothing is
 * fetched from the network), then answers detect requests one at a time with
 * spans in the text it was given. Text and spans exist only in memory; the
 * worker never logs them.
 *
 * Messages in: `NerWorkerInit` once, then `NerWorkerRequest`s. Messages out:
 * `NerWorkerEvent`s (see ner-worker-protocol.ts).
 */
import {
  AutoModelForTokenClassification,
  AutoTokenizer,
  env,
  Tensor,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { NerAlignmentError } from '../core/detect/ner/align.ts';
import type { TokenPrediction } from '../core/detect/ner/decode.ts';
import { NerLabelError, parseLabels } from '../core/detect/ner/labels.ts';
import {
  NerTooLongError,
  runNer,
  type NerModel,
  type NerSpan,
} from '../core/detect/ner/run.ts';
import type { NerErrorCode } from '../shared/ner-protocol.ts';
import {
  isNerWorkerInit,
  isNerWorkerRequest,
  type NerWorkerEvent,
  type NerWorkerInit,
} from './ner-worker-protocol.ts';

const post = (event: NerWorkerEvent): void => {
  self.postMessage(event);
};

class NerLoadError extends Error {
  override readonly name = 'NerLoadError';
}

class NerInferenceError extends Error {
  override readonly name = 'NerInferenceError';
}

function errorCode(error: unknown): NerErrorCode {
  if (error instanceof NerLoadError || error instanceof NerLabelError)
    return 'load-failed';
  if (error instanceof NerAlignmentError) return 'align-failed';
  if (error instanceof NerTooLongError) return 'too-long';
  return 'inference-failed';
}

interface Loaded {
  readonly model: NerModel;
}

function labelList(model: PreTrainedModel): string[] {
  const id2label: unknown = Reflect.get(model.config, 'id2label');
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

async function load(init: NerWorkerInit): Promise<Loaded> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = init.modelBase;
  env.useBrowserCache = false;
  env.useWasmCache = false;
  const wasm = env.backends.onnx.wasm;
  if (!wasm) throw new NerLoadError('ONNX Runtime WASM backend missing');
  // A string prefix: ONNX Runtime loads ort-wasm-simd-threaded.{mjs,wasm}
  // from the extension (an object form would make it use blob: URLs, which
  // the extension's CSP refuses for workers).
  wasm.wasmPaths = init.wasmBase;
  wasm.numThreads = init.threads;
  let tokenizer: PreTrainedTokenizer;
  let model: PreTrainedModel;
  try {
    tokenizer = await AutoTokenizer.from_pretrained(init.modelId);
    model = await AutoModelForTokenClassification.from_pretrained(
      init.modelId,
      {
        dtype: 'q8',
        device: 'wasm',
      },
    );
  } catch (error) {
    throw new NerLoadError(error instanceof Error ? error.name : 'load failed');
  }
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
    const predictions: TokenPrediction[] = [];
    // Rows 1 … n: the pieces (row 0 is [CLS], the last row [SEP]).
    for (let row = 1; row <= pieces.length; row += 1) {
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
  };

  return {
    model: {
      labels,
      tokenize: (text) => tokenizer.tokenize(text),
      classify,
    },
  };
}

let init: NerWorkerInit | null = null;
let loading: Promise<Loaded> | null = null;
/** Requests run one at a time, in arrival order. */
let queue: Promise<void> = Promise.resolve();

function loaded(): { promise: Promise<Loaded>; fresh: boolean } {
  if (loading) return { promise: loading, fresh: false };
  if (!init) throw new NerLoadError('worker not initialised');
  const promise = load(init);
  loading = promise;
  // A failed load is not kept: the next request tries again.
  promise.catch(() => {
    if (loading === promise) loading = null;
  });
  return { promise, fresh: true };
}

async function timedLoad(): Promise<{ loaded: Loaded; loadMs: number }> {
  const start = performance.now();
  const { promise, fresh } = loaded();
  const result = await promise;
  const loadMs = fresh ? performance.now() - start : 0;
  if (fresh) post({ type: 'progress', loaded: true });
  return { loaded: result, loadMs };
}

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const data = event.data;
  if (isNerWorkerInit(data)) {
    init ??= data;
    return;
  }
  if (!isNerWorkerRequest(data)) return;
  queue = queue.then(async () => {
    try {
      if (data.type === 'warm') {
        const { loadMs } = await timedLoad();
        post({ type: 'warmed', id: data.id, loadMs });
        return;
      }
      const { loaded: ready, loadMs } = await timedLoad();
      const start = performance.now();
      const results: { spans: NerSpan[] }[] = [];
      let windows = 0;
      let tokens = 0;
      for (const text of data.texts) {
        const result = await runNer(text, ready.model, {
          onWindow: () => {
            post({ type: 'progress', loaded: true });
          },
        });
        results.push({ spans: [...result.spans] });
        windows += result.windows;
        tokens += result.tokens;
      }
      post({
        type: 'detected',
        id: data.id,
        results,
        windows,
        tokens,
        timings: { loadMs, inferMs: performance.now() - start },
      });
    } catch (error) {
      post({ type: 'failed', id: data.id, code: errorCode(error) });
    }
  });
});

// Anything escaping the handlers (e.g. thrown inside ONNX Runtime callbacks)
// is reported; the offscreen document then treats the worker as crashed.
self.addEventListener('error', () => {
  post({ type: 'crashed' });
});
self.addEventListener('unhandledrejection', () => {
  post({ type: 'crashed' });
});

export {};
