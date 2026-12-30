import { describe, expect, it } from 'vitest';
import { NER_MAX_CHARS, NER_MAX_TEXTS } from '@/src/shared/ner-constants.ts';
import {
  isNerPortEvent,
  isNerPortRequest,
  NER_PROTOCOL,
} from '@/src/shared/ner-protocol.ts';
import {
  isNerWorkerEvent,
  isNerWorkerInit,
  isNerWorkerRequest,
} from '@/src/offscreen/ner-worker-protocol.ts';

const SPAN = { start: 0, end: 4, kind: 'person', score: 0.9 };
const TIMINGS = { loadMs: 0, inferMs: 3 };

describe('NER runtime messages', () => {
  const detect = NER_PROTOCOL['ner.detect'];
  const warm = NER_PROTOCOL['ner.warm'];

  it('accepts texts up to the limits and nothing else', () => {
    expect(detect.request({ texts: ['Dana'] })).toBe(true);
    expect(detect.request({ texts: [] })).toBe(true);
    expect(detect.request({ texts: ['a'.repeat(NER_MAX_CHARS)] })).toBe(true);
    // The limit is on all texts together.
    expect(
      detect.request({
        texts: [
          'a'.repeat(NER_MAX_CHARS / 2),
          'a'.repeat(NER_MAX_CHARS / 2 + 1),
        ],
      }),
    ).toBe(false);
    expect(
      detect.request({
        texts: Array.from({ length: NER_MAX_TEXTS + 1 }, () => 'a'),
      }),
    ).toBe(false);
    expect(detect.request({ texts: [3] })).toBe(false);
    expect(detect.request({ text: 'Dana' })).toBe(false);
    expect(warm.request({})).toBe(true);
    expect(warm.request({ x: 1 })).toBe(false);
  });

  it('checks responses: spans, counts, timings, failure codes', () => {
    expect(
      detect.response({
        status: 'ok',
        results: [{ spans: [SPAN] }],
        windows: 1,
        tokens: 2,
        timings: TIMINGS,
      }),
    ).toBe(true);
    expect(
      detect.response({
        status: 'ok',
        results: [{ spans: [{ ...SPAN, end: 0 }] }],
        windows: 1,
        tokens: 2,
        timings: TIMINGS,
      }),
    ).toBe(false);
    expect(
      detect.response({
        status: 'ok',
        results: [{ spans: [{ ...SPAN, kind: 'date' }] }],
        windows: 1,
        tokens: 2,
        timings: TIMINGS,
      }),
    ).toBe(false);
    expect(
      detect.response({
        status: 'ok',
        results: [{ spans: [{ ...SPAN, score: 1.5 }] }],
        windows: 1,
        tokens: 2,
        timings: TIMINGS,
      }),
    ).toBe(false);
    expect(detect.response({ status: 'error', code: 'timeout' })).toBe(true);
    expect(detect.response({ status: 'error', code: 'nope' })).toBe(false);
    expect(
      warm.response({
        status: 'ok',
        threads: 3,
        crossOriginIsolated: true,
        loadMs: 700,
      }),
    ).toBe(true);
    expect(
      warm.response({
        status: 'ok',
        threads: 0,
        crossOriginIsolated: true,
        loadMs: 700,
      }),
    ).toBe(false);
  });
});

describe('NER port and worker messages', () => {
  it('checks port requests and events', () => {
    expect(isNerPortRequest({ type: 'detect', id: 1, texts: ['Dana'] })).toBe(
      true,
    );
    expect(isNerPortRequest({ type: 'detect', id: 1, text: 'Dana' })).toBe(
      false,
    );
    expect(isNerPortRequest({ type: 'warm', id: 1 })).toBe(true);
    expect(isNerPortRequest({ type: 'detect', id: 1.5, texts: ['Dana'] })).toBe(
      false,
    );
    expect(
      isNerPortEvent({ type: 'ready', threads: 2, crossOriginIsolated: false }),
    ).toBe(true);
    expect(isNerPortEvent({ type: 'progress', loaded: true })).toBe(true);
    expect(
      isNerPortEvent({
        type: 'detected',
        id: 1,
        results: [{ spans: [SPAN] }],
        windows: 1,
        tokens: 1,
        timings: TIMINGS,
      }),
    ).toBe(true);
    expect(isNerPortEvent({ type: 'failed', id: 1, code: 'port-lost' })).toBe(
      true,
    );
    expect(isNerPortEvent({ type: 'failed', id: 1, code: 'other' })).toBe(
      false,
    );
    expect(isNerPortEvent({ type: 'crashed' })).toBe(false);
  });

  it('checks worker init, requests and events', () => {
    const init = {
      type: 'init',
      modelBase: 'x/',
      wasmBase: 'y/',
      modelId: 'm',
      embedModelId: 'e',
      threads: 1,
    };
    expect(isNerWorkerInit(init)).toBe(true);
    expect(isNerWorkerInit({ ...init, embedModelId: 3 })).toBe(false);
    expect(isNerWorkerInit({ ...init, modelBase: 'x' })).toBe(false);
    expect(isNerWorkerInit({ ...init, threads: 0 })).toBe(false);
    expect(isNerWorkerRequest({ type: 'warm', id: 0 })).toBe(true);
    expect(isNerWorkerEvent({ type: 'crashed' })).toBe(true);
    expect(isNerWorkerEvent({ type: 'warmed', id: 1, loadMs: -1 })).toBe(false);
    // Sentence embeddings (FB-1.4): one vector of the model's size per text.
    expect(isNerWorkerRequest({ type: 'embed', id: 2, texts: ['a b c'] })).toBe(
      true,
    );
    const vector = Array.from({ length: 384 }, () => 0.05);
    const timings = { loadMs: 0, inferMs: 1 };
    expect(
      isNerWorkerEvent({ type: 'embedded', id: 2, vectors: [vector], timings }),
    ).toBe(true);
    expect(
      isNerWorkerEvent({
        type: 'embedded',
        id: 2,
        vectors: [vector.slice(1)],
        timings,
      }),
    ).toBe(false);
  });
});
