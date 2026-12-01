/**
 * NER over a whole text: tokenize once, align the tokens to the text, plan
 * windows, classify each window, decode, and keep each entity in the window
 * that owns its first token. Spans are exact offsets in the text given.
 *
 * The model is injected (`NerModel`), so this runs unchanged in the worker
 * (Transformers.js) and in tests (fakes). Every failure throws; the caller
 * blocks rather than send text whose names were not checked.
 */
import { alignTokens, type TokenSpan } from './align.ts';
import {
  decodeEntities,
  type DecodedEntity,
  type TokenPrediction,
} from './decode.ts';
import type { NerKind, ParsedLabel } from './labels.ts';
import { NER_MAX_CHARS } from '../../../shared/ner-constants.ts';
import { sentenceBoundaries } from './sentences.ts';
import {
  DEFAULT_WINDOW_OPTIONS,
  planWindows,
  type WindowOptions,
} from './windows.ts';

export interface NerModel {
  readonly labels: readonly ParsedLabel[];
  /** WordPiece pieces of `text`, without special tokens. */
  tokenize(text: string): readonly string[];
  /** One prediction per piece (special tokens added and removed inside). */
  classify(pieces: readonly string[]): Promise<readonly TokenPrediction[]>;
}

export interface NerSpan {
  readonly start: number;
  readonly end: number;
  readonly kind: NerKind;
  readonly score: number;
}

export interface NerRunResult {
  readonly spans: readonly NerSpan[];
  readonly windows: number;
  readonly tokens: number;
}

export { NER_MAX_CHARS };

export class NerTooLongError extends Error {
  override readonly name = 'NerTooLongError';
}

export interface NerRunOptions {
  readonly windows?: WindowOptions;
  /** Called after each window, for progress and stall detection. */
  readonly onWindow?: (done: number, total: number) => void;
}

/** Overlapping entities (an entity running into the next core): the higher score wins, then the earlier. */
function resolveOverlaps(spans: NerSpan[]): NerSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: NerSpan[] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span.start < last.end) {
      if (span.score > last.score) out[out.length - 1] = span;
      continue;
    }
    out.push(span);
  }
  return out;
}

export async function runNer(
  text: string,
  model: NerModel,
  options: NerRunOptions = {},
): Promise<NerRunResult> {
  if (text.length > NER_MAX_CHARS)
    throw new NerTooLongError('text too long for NER');
  const pieces = model.tokenize(text);
  const tokens: TokenSpan[] = alignTokens(text, pieces);
  if (tokens.length === 0) return { spans: [], windows: 0, tokens: 0 };
  const windows = planWindows(
    tokens,
    sentenceBoundaries(text),
    options.windows ?? DEFAULT_WINDOW_OPTIONS,
  );
  const spans: NerSpan[] = [];
  for (let w = 0; w < windows.length; w += 1) {
    const window = windows[w];
    if (!window) continue;
    const slice = tokens.slice(window.start, window.end);
    const predictions = await model.classify(slice.map((token) => token.piece));
    const entities: DecodedEntity[] = decodeEntities(
      text,
      slice,
      predictions,
      model.labels,
    );
    for (const entity of entities) {
      const first = window.start + entity.firstToken;
      if (first < window.coreStart || first >= window.coreEnd) continue;
      spans.push({
        start: entity.start,
        end: entity.end,
        kind: entity.kind,
        score: entity.score,
      });
    }
    options.onWindow?.(w + 1, windows.length);
  }
  return {
    spans: resolveOverlaps(spans),
    windows: windows.length,
    tokens: tokens.length,
  };
}
