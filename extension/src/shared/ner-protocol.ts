/**
 * NER messages.
 *
 * Runtime messages (content script or the dev test page → service worker):
 * - `ner.detect {texts}` → for each text its spans (offsets, kind, score),
 *   or a failure code. The texts are sentences (core/detect/ner/units.ts);
 *   the reply never repeats them.
 * - `ner.warm {}` → the model is loaded (or why not).
 * - `ner.embed {texts}` → for each text its sentence embedding (FB-1.4
 *   concept masking; src/shared/embed-model.ts), or a failure code. The
 *   embedding model is loaded on the first such request only.
 *
 * The service worker relays requests to the offscreen document over a port
 * (`NER_PORT`), never by runtime messages, so the offscreen document has no
 * runtime message listener and never sees other messages (vault traffic).
 * Port messages are `NerPortRequest` (service worker → offscreen) and
 * `NerPortEvent` (offscreen → service worker).
 */
import { EMBED_DIMENSIONS } from './embed-model.ts';
import type { ProtocolSpec } from './messaging.ts';
import {
  NER_KINDS,
  NER_MAX_CHARS,
  NER_MAX_TEXTS,
  type NerKind,
} from './ner-constants.ts';

export const NER_PORT = 'promptveil-ner';

export const NER_ERROR_CODES = [
  /** NER is not part of this build. */
  'unavailable',
  /** The sender may not use NER. */
  'forbidden',
  /** The texts are longer than NER_MAX_CHARS together, or too many. */
  'too-long',
  /** The offscreen document could not be created or reached. */
  'offscreen-failed',
  /** Tokenizer or model failed to load. */
  'load-failed',
  /** The worker stopped (crash, out of memory). */
  'worker-crashed',
  /** No progress within the stall limit (see ner-constants.ts). */
  'timeout',
  /** The offscreen document went away during the request. */
  'port-lost',
  /** Tokens could not be mapped back to the text. */
  'align-failed',
  /** The model's output could not be read. */
  'inference-failed',
] as const;

export type NerErrorCode = (typeof NER_ERROR_CODES)[number];

export interface NerSpanMessage {
  readonly start: number;
  readonly end: number;
  readonly kind: NerKind;
  readonly score: number;
}

export interface NerTimings {
  /** Model load inside this request (0 when it was already loaded). */
  readonly loadMs: number;
  /** Tokenizing, windows and inference. */
  readonly inferMs: number;
}

/** The spans of one text of a request (offsets in that text). */
export interface NerTextResult {
  readonly spans: readonly NerSpanMessage[];
}

export interface NerDetected {
  readonly status: 'ok';
  /** One per text, in order. */
  readonly results: readonly NerTextResult[];
  readonly windows: number;
  readonly tokens: number;
  readonly timings: NerTimings;
}

export interface NerFailure {
  readonly status: 'error';
  readonly code: NerErrorCode;
}

export interface NerWarmed {
  readonly status: 'ok';
  readonly threads: number;
  readonly crossOriginIsolated: boolean;
  readonly loadMs: number;
}

export interface Embedded {
  readonly status: 'ok';
  /** One per text, in order: EMBED_DIMENSIONS values, length 1. */
  readonly vectors: readonly (readonly number[])[];
  readonly timings: NerTimings;
}

export interface NerProtocol {
  'ner.detect': {
    request: { texts: readonly string[] };
    response: NerDetected | NerFailure;
  };
  'ner.warm': {
    request: Record<string, never>;
    response: NerWarmed | NerFailure;
  };
  'ner.embed': {
    request: { texts: readonly string[] };
    response: Embedded | NerFailure;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function isNerErrorCode(value: unknown): value is NerErrorCode {
  return (NER_ERROR_CODES as readonly unknown[]).includes(value);
}

export function isNerKind(value: unknown): value is NerKind {
  return (NER_KINDS as readonly unknown[]).includes(value);
}

export function isNerSpan(value: unknown): value is NerSpanMessage {
  return (
    isRecord(value) &&
    isCount(value.start) &&
    isCount(value.end) &&
    value.end > value.start &&
    isNerKind(value.kind) &&
    typeof value.score === 'number' &&
    value.score >= 0 &&
    value.score <= 1
  );
}

function isFailure(value: unknown): value is NerFailure {
  return (
    isRecord(value) && value.status === 'error' && isNerErrorCode(value.code)
  );
}

export function isNerTimings(value: unknown): value is NerTimings {
  return (
    isRecord(value) && isDuration(value.loadMs) && isDuration(value.inferMs)
  );
}

export function isNerTextResult(value: unknown): value is NerTextResult {
  return (
    isRecord(value) &&
    Array.isArray(value.spans) &&
    value.spans.every(isNerSpan)
  );
}

/** Texts one request may carry: at most NER_MAX_TEXTS, NER_MAX_CHARS together. */
export function isNerTexts(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > NER_MAX_TEXTS) return false;
  let chars = 0;
  for (const text of value as unknown[]) {
    if (typeof text !== 'string') return false;
    chars += text.length;
  }
  return chars <= NER_MAX_CHARS;
}

export function isEmbedding(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length === EMBED_DIMENSIONS &&
    value.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

export function isEmbedded(value: unknown): value is Embedded {
  return (
    isRecord(value) &&
    value.status === 'ok' &&
    Array.isArray(value.vectors) &&
    value.vectors.every(isEmbedding) &&
    isNerTimings(value.timings)
  );
}

export function isNerDetected(value: unknown): value is NerDetected {
  return (
    isRecord(value) &&
    value.status === 'ok' &&
    Array.isArray(value.results) &&
    value.results.every(isNerTextResult) &&
    isCount(value.windows) &&
    isCount(value.tokens) &&
    isNerTimings(value.timings)
  );
}

function isWarmed(value: unknown): value is NerWarmed {
  return (
    isRecord(value) &&
    value.status === 'ok' &&
    isCount(value.threads) &&
    value.threads >= 1 &&
    typeof value.crossOriginIsolated === 'boolean' &&
    isDuration(value.loadMs)
  );
}

export const NER_PROTOCOL: ProtocolSpec<NerProtocol> = {
  'ner.detect': {
    request: (value): value is { texts: readonly string[] } =>
      isRecord(value) && isNerTexts(value.texts),
    response: (value): value is NerDetected | NerFailure =>
      isNerDetected(value) || isFailure(value),
  },
  'ner.warm': {
    request: (value): value is Record<string, never> =>
      isRecord(value) && Object.keys(value).length === 0,
    response: (value): value is NerWarmed | NerFailure =>
      isWarmed(value) || isFailure(value),
  },
  'ner.embed': {
    request: (value): value is { texts: readonly string[] } =>
      isRecord(value) && isNerTexts(value.texts),
    response: (value): value is Embedded | NerFailure =>
      isEmbedded(value) || isFailure(value),
  },
};

/** Service worker → offscreen document. */
export type NerPortRequest =
  | { readonly type: 'warm'; readonly id: number }
  | {
      readonly type: 'detect';
      readonly id: number;
      readonly texts: readonly string[];
    }
  | {
      readonly type: 'embed';
      readonly id: number;
      readonly texts: readonly string[];
    };

/** Offscreen document → service worker. */
export type NerPortEvent =
  /** The document is listening; worker settings it will use. */
  | {
      readonly type: 'ready';
      readonly threads: number;
      readonly crossOriginIsolated: boolean;
    }
  /** The worker made progress (model loaded, a window done) on any request. */
  | { readonly type: 'progress'; readonly loaded: boolean }
  | {
      readonly type: 'warmed';
      readonly id: number;
      readonly loadMs: number;
    }
  | {
      readonly type: 'detected';
      readonly id: number;
      readonly results: readonly NerTextResult[];
      readonly windows: number;
      readonly tokens: number;
      readonly timings: NerTimings;
    }
  | {
      readonly type: 'embedded';
      readonly id: number;
      readonly vectors: readonly (readonly number[])[];
      readonly timings: NerTimings;
    }
  | {
      readonly type: 'failed';
      readonly id: number;
      readonly code: NerErrorCode;
    };

export function isNerPortRequest(value: unknown): value is NerPortRequest {
  if (!isRecord(value) || !isCount(value.id)) return false;
  if (value.type === 'warm') return true;
  return (
    (value.type === 'detect' || value.type === 'embed') &&
    isNerTexts(value.texts)
  );
}

export function isNerPortEvent(value: unknown): value is NerPortEvent {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'ready':
      return (
        isCount(value.threads) &&
        value.threads >= 1 &&
        typeof value.crossOriginIsolated === 'boolean'
      );
    case 'progress':
      return typeof value.loaded === 'boolean';
    case 'warmed':
      return isCount(value.id) && isDuration(value.loadMs);
    case 'detected':
      return (
        isCount(value.id) &&
        Array.isArray(value.results) &&
        value.results.every(isNerTextResult) &&
        isCount(value.windows) &&
        isCount(value.tokens) &&
        isNerTimings(value.timings)
      );
    case 'embedded':
      return (
        isCount(value.id) &&
        Array.isArray(value.vectors) &&
        value.vectors.every(isEmbedding) &&
        isNerTimings(value.timings)
      );
    case 'failed':
      return isCount(value.id) && isNerErrorCode(value.code);
    default:
      return false;
  }
}
