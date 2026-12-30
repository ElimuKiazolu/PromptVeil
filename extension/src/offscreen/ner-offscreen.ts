/**
 * Entry of the NER offscreen document (offscreen-ner.html, built by
 * scripts/build-ner.ts): starts the document logic with the extension's own
 * model and ONNX Runtime files.
 */
import { browser } from 'wxt/browser';
import { EMBED_MODEL_ID } from '../shared/embed-model.ts';
import { NER_MODEL_ID } from '../shared/ner-model.ts';
import { nerThreads, startNerDocument } from './ner-document.ts';

const root = browser.runtime.getURL('/');
const inExtension = (path: string): string => new URL(path, root).href;
const isolated = self.crossOriginIsolated;
// Set only by development builds' service worker (thread comparisons).
const requested = Number(new URL(location.href).searchParams.get('threads'));

startNerDocument({
  runtime: {
    id: browser.runtime.id,
    getURL: inExtension,
    onConnect: browser.runtime.onConnect,
  },
  createWorker: () =>
    new Worker(inExtension('ner-worker.js'), { type: 'module' }),
  init: {
    modelBase: inExtension('models/'),
    wasmBase: inExtension('ort/'),
    modelId: NER_MODEL_ID,
    embedModelId: EMBED_MODEL_ID,
    threads: nerThreads(
      navigator.hardwareConcurrency,
      isolated,
      Number.isInteger(requested) && requested > 0 ? requested : null,
    ),
  },
  crossOriginIsolated: isolated,
});
