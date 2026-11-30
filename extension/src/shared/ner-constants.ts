/**
 * NER constants shared by the content script, the service worker, the
 * offscreen document and the model worker: what a span can be, how long a
 * request's text may be, and how long to wait for progress.
 */

/** What a tagged span is, in PromptVeil's terms (see core/detect/ner/labels.ts). */
export type NerKind = 'person' | 'organisation' | 'location' | 'misc';

export const NER_KINDS: readonly NerKind[] = [
  'person',
  'organisation',
  'location',
  'misc',
];

/** Longest text one NER request may carry (characters). */
export const NER_MAX_CHARS = 100_000;

/**
 * NER timeouts, set from the slowest case measured on the target device
 * (Celeron N4120, P1 benchmark, single-thread WASM), never from a faster
 * development machine. A healthy but slow device must never hit them; they
 * exist to end a request whose worker has stopped making progress.
 *
 * Reference figures (P1, Celeron): cold model load ≤ 4.5 s; 300 words p95
 * 4.7–6.6 s. One window holds at most 256 + 2 × 64 tokens, about the size of
 * that 300-word input. Re-tune from the Celeron run of this build.
 *
 * The limits are stall limits: each is the longest wait for the next sign of
 * progress (model ready, a window done), not a cap on a whole request, so a
 * long text that keeps making progress is never cut off.
 */

/** Creating the offscreen document and connecting to it. */
export const NER_OFFSCREEN_START_MS = 20_000;

/** Worker start, WASM compile, tokenizer and model load (≥ 10 × the 4.5 s cold load). */
export const NER_LOAD_STALL_MS = 60_000;

/** One window's inference (≥ 4 × the slowest 300-word p95, 6.6 s). */
export const NER_WINDOW_STALL_MS = 30_000;

/**
 * Most characters of sentences sent to the model in one request. Sentences
 * asked for while a request runs wait for the next one; keeping requests
 * short keeps a Send from waiting behind a long pre-pass batch.
 */
export const NER_MAX_BATCH_CHARS = 8_000;

/** Most sentences in one request. */
export const NER_MAX_TEXTS = 1_000;
