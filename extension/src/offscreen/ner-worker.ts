/**
 * The NER model's Web Worker (TR-N1), started by the offscreen document.
 *
 * Loads the tokenizer and the int8 model from the extension's own files
 * (`allowRemoteModels = false`, ONNX Runtime's WASM from `ort/`; nothing is
 * fetched from the network), then answers detect requests one at a time with
 * spans in the text it was given. Embed requests (FB-1.4 concept masking)
 * load the sentence-embedding model the same way, on the first one only, so
 * a user without concepts never loads it. Text, spans and embeddings exist
 * only in memory; the worker never logs them.
 *
 * Messages in: `NerWorkerInit` once, then `NerWorkerRequest`s. Messages out:
 * `NerWorkerEvent`s (see ner-worker-protocol.ts).
 */
import {
  AutoModel,
  AutoModelForTokenClassification,
  AutoTokenizer,
  env,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { NerAlignmentError } from '../core/detect/ner/align.ts';
import { NerLabelError } from '../core/detect/ner/labels.ts';
import {
  NerTooLongError,
  runNer,
  type NerModel,
  type NerSpan,
} from '../core/detect/ner/run.ts';
import type { NerErrorCode } from '../shared/ner-protocol.ts';
import { createEmbedModel, type EmbedModel } from './embed-model.ts';
import { createNerModel, NerLoadError } from './ner-model.ts';
import {
  isNerWorkerInit,
  isNerWorkerRequest,
  type NerWorkerEvent,
  type NerWorkerInit,
} from './ner-worker-protocol.ts';

const post = (event: NerWorkerEvent): void => {
  self.postMessage(event);
};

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

/** The runtime's settings: the extension's own files only. */
function configure(init: NerWorkerInit): void {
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
}

async function load(init: NerWorkerInit): Promise<Loaded> {
  configure(init);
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
  return { model: createNerModel(tokenizer, model) };
}

async function loadEmbed(init: NerWorkerInit): Promise<EmbedModel> {
  configure(init);
  try {
    const tokenizer = await AutoTokenizer.from_pretrained(init.embedModelId);
    const model = await AutoModel.from_pretrained(init.embedModelId, {
      dtype: 'q8',
      device: 'wasm',
    });
    return createEmbedModel(tokenizer, model);
  } catch (error) {
    throw new NerLoadError(error instanceof Error ? error.name : 'load failed');
  }
}

let init: NerWorkerInit | null = null;
let loading: Promise<Loaded> | null = null;
let embedLoading: Promise<EmbedModel> | null = null;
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

async function timedEmbedLoad(): Promise<{
  model: EmbedModel;
  loadMs: number;
}> {
  const start = performance.now();
  let fresh = false;
  if (!embedLoading) {
    if (!init) throw new NerLoadError('worker not initialised');
    const promise = loadEmbed(init);
    embedLoading = promise;
    fresh = true;
    // A failed load is not kept: the next request tries again.
    promise.catch(() => {
      if (embedLoading === promise) embedLoading = null;
    });
  }
  const model = await embedLoading;
  if (fresh) post({ type: 'progress', loaded: true });
  return { model, loadMs: fresh ? performance.now() - start : 0 };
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
      if (data.type === 'embed') {
        const { model, loadMs } = await timedEmbedLoad();
        const start = performance.now();
        const vectors: number[][] = [];
        for (const text of data.texts) {
          vectors.push(Array.from(await model.embed(text)));
          post({ type: 'progress', loaded: true });
        }
        post({
          type: 'embedded',
          id: data.id,
          vectors,
          timings: { loadMs, inferMs: performance.now() - start },
        });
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
