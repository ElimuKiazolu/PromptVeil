/**
 * Messages between the offscreen document and its NER worker. Both sides are
 * this extension's code in one document, but data still crosses as plain
 * messages, so each side checks shapes.
 */
import {
  isEmbedding,
  isNerErrorCode,
  isNerTexts,
  isNerTextResult,
  isNerTimings,
  type NerErrorCode,
  type NerTextResult,
  type NerTimings,
} from '../shared/ner-protocol.ts';

export interface NerWorkerInit {
  readonly type: 'init';
  /** Model folder (ends in "/"), e.g. chrome-extension://…/models/. */
  readonly modelBase: string;
  /** ONNX Runtime WASM folder (ends in "/"). */
  readonly wasmBase: string;
  readonly modelId: string;
  /** The sentence-embedding model (FB-1.4), loaded on its first request. */
  readonly embedModelId: string;
  readonly threads: number;
}

export type NerWorkerRequest =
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

export type NerWorkerEvent =
  | { readonly type: 'progress'; readonly loaded: boolean }
  | { readonly type: 'warmed'; readonly id: number; readonly loadMs: number }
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
    }
  | { readonly type: 'crashed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function isNerWorkerInit(value: unknown): value is NerWorkerInit {
  return (
    isRecord(value) &&
    value.type === 'init' &&
    typeof value.modelBase === 'string' &&
    value.modelBase.endsWith('/') &&
    typeof value.wasmBase === 'string' &&
    value.wasmBase.endsWith('/') &&
    typeof value.modelId === 'string' &&
    typeof value.embedModelId === 'string' &&
    typeof value.threads === 'number' &&
    Number.isInteger(value.threads) &&
    value.threads >= 1
  );
}

export function isNerWorkerRequest(value: unknown): value is NerWorkerRequest {
  if (!isRecord(value) || !isId(value.id)) return false;
  if (value.type === 'warm') return true;
  return (
    (value.type === 'detect' || value.type === 'embed') &&
    isNerTexts(value.texts)
  );
}

export function isNerWorkerEvent(value: unknown): value is NerWorkerEvent {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'progress':
      return typeof value.loaded === 'boolean';
    case 'warmed':
      return (
        isId(value.id) && typeof value.loadMs === 'number' && value.loadMs >= 0
      );
    case 'detected':
      return (
        isId(value.id) &&
        Array.isArray(value.results) &&
        value.results.every(isNerTextResult) &&
        isId(value.windows) &&
        isId(value.tokens) &&
        isNerTimings(value.timings)
      );
    case 'embedded':
      return (
        isId(value.id) &&
        Array.isArray(value.vectors) &&
        value.vectors.every(isEmbedding) &&
        isNerTimings(value.timings)
      );
    case 'failed':
      return isId(value.id) && isNerErrorCode(value.code);
    case 'crashed':
      return true;
    default:
      return false;
  }
}
