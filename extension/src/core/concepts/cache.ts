/**
 * Sentence embeddings per text (FB-1.4), like the NER cache: typing and
 * Send share one cache keyed by the exact sentence, so a Send after typing
 * only waits for sentences not embedded yet, and concept anchors
 * (descriptions, examples) are embedded once. A text asked for while its
 * request runs waits for that request; it is never sent twice.
 *
 * Failures are not cached: every caller of a failed request gets its error
 * and the next one tries again (a Send fails closed, a later one retries).
 *
 * The cache holds real text and its embeddings: memory only, at most
 * `limit` texts (the oldest dropped first), cleared on request
 * (conversation change, dispose). Results of a request that ends after a
 * clear go to their callers but are not kept.
 */
import { NER_MAX_BATCH_CHARS } from '../../shared/ner-constants.ts';

/** Embeds several texts; one vector per text, in order. */
export type EmbedBatch = (
  texts: readonly string[],
) => Promise<readonly Float32Array[]>;

export interface EmbedCache {
  /** One embedding per text, in order: cached ones at once. */
  vectors(texts: readonly string[]): Promise<Float32Array[]>;
  clear(): void;
  /** Texts held (for tests). */
  readonly size: () => number;
}

export const EMBED_CACHE_LIMIT = 2_000;

/** Texts in groups of at most `maxChars` characters (one text alone may be more). */
export function chunks(texts: readonly string[], maxChars: number): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const text of texts) {
    if (current.length > 0 && chars + text.length > maxChars) {
      out.push(current);
      current = [];
      chars = 0;
    }
    current.push(text);
    chars += text.length;
  }
  if (current.length > 0) out.push(current);
  return out;
}

export function createEmbedCache(
  batch: EmbedBatch,
  limit = EMBED_CACHE_LIMIT,
): EmbedCache {
  const done = new Map<string, Float32Array>();
  const running = new Map<string, Promise<Float32Array>>();
  let generation = 0;

  const keep = (text: string, vector: Float32Array): void => {
    done.delete(text);
    done.set(text, vector);
    while (done.size > limit) {
      const oldest = done.keys().next();
      if (oldest.done === true) break;
      done.delete(oldest.value);
    }
  };

  const request = (texts: readonly string[]): void => {
    const started = generation;
    const reply = batch(texts);
    for (const [i, text] of texts.entries()) {
      const one = reply.then((vectors) => {
        if (vectors.length !== texts.length) {
          throw new RangeError('one embedding per text expected');
        }
        const vector = vectors[i];
        if (vector === undefined) throw new RangeError('embedding missing');
        if (started === generation) keep(text, vector);
        return vector;
      });
      running.set(text, one);
      void one
        .finally(() => {
          if (running.get(text) === one) running.delete(text);
        })
        .catch(() => undefined);
    }
  };

  return {
    async vectors(texts) {
      const missing = [
        ...new Set(texts.filter((t) => !done.has(t) && !running.has(t))),
      ];
      for (const group of chunks(missing, NER_MAX_BATCH_CHARS)) request(group);
      return Promise.all(
        texts.map((text) => {
          const known = done.get(text);
          if (known !== undefined) {
            keep(text, known);
            return Promise.resolve(known);
          }
          const pending = running.get(text);
          if (pending === undefined) {
            return Promise.reject(new RangeError('embedding not requested'));
          }
          return pending;
        }),
      );
    },
    clear() {
      generation += 1;
      done.clear();
    },
    size: () => done.size,
  };
}
