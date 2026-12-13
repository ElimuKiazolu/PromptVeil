/**
 * NER results per sentence (D-015): typing, paste, Send and the write check
 * share one cache keyed by the exact text of each unit (units.ts), so a Send
 * after typing only waits for the sentences the model has not seen.
 *
 * Requests go out in batches, one batch at a time (the model runs one
 * request at a time anyway): units asked for while a batch runs are sent
 * together in the next one. A unit already in a batch is never sent again;
 * its callers wait for that batch.
 *
 * Pre-pass requests (`need` false) give way: when a newer draft asks, the
 * older draft's units that have not been sent yet are dropped (their callers
 * get NerSupersededError). Units a Send or a write check needs are never
 * dropped.
 *
 * Failures are not cached: every caller of a failed batch gets its error and
 * the next request tries again, so a Send fails closed and a later one
 * retries.
 *
 * The cache holds real text and the spans in it: memory only, cleared on
 * request (page hidden, conversation change, settings, dispose). Results of a
 * batch that ends after a clear go to their callers but are not kept.
 */
import type { NerSpan } from './run.ts';
import { nerUnits } from './units.ts';

/** Runs NER on several unit texts; one span list per text, in order. */
export type NerBatch = (
  texts: readonly string[],
) => Promise<readonly (readonly NerSpan[])[]>;

export interface NerCache {
  /**
   * The spans in `text` (offsets in `text`): cached units at once, the rest
   * from the model. `need`: a Send or a write check waits for this (never
   * dropped); false for a pre-pass.
   */
  spans(text: string, need: boolean): Promise<NerSpan[]>;
  /** A Send now waits for this text's units: they are no longer dropped. */
  need(text: string): void;
  /** Records the spans of a unit found another way (a rewritten sentence). */
  remember(unit: string, spans: readonly NerSpan[]): void;
  /** The cached spans of a unit, if any (offsets in the unit). */
  cached(unit: string): readonly NerSpan[] | undefined;
  /** Forgets every result and drops units not yet sent. */
  clear(): void;
}

export interface NerCacheOptions {
  /** Units kept (most recently used last out). */
  readonly size?: number;
  /** Most characters in one batch (the model's request limit). */
  readonly maxBatchChars?: number;
}

export class NerSupersededError extends Error {
  override readonly name = 'NerSupersededError';
}

export class NerClearedError extends Error {
  override readonly name = 'NerClearedError';
}

export const DEFAULT_NER_CACHE_SIZE = 256;

interface Waiting {
  readonly text: string;
  need: boolean;
  /** The cache generation it was asked in; results of older ones are not kept. */
  readonly born: number;
  readonly promise: Promise<readonly NerSpan[]>;
  readonly resolve: (spans: readonly NerSpan[]) => void;
  readonly reject: (error: unknown) => void;
}

function waiting(text: string, need: boolean, born: number): Waiting {
  let resolve: (spans: readonly NerSpan[]) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<readonly NerSpan[]>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  // A dropped pre-pass unit may have no one left to listen.
  promise.catch(() => undefined);
  return { text, need, born, promise, resolve, reject };
}

export function createNerCache(
  batch: NerBatch,
  {
    size = DEFAULT_NER_CACHE_SIZE,
    maxBatchChars = 100_000,
  }: NerCacheOptions = {},
): NerCache {
  const results = new Map<string, readonly NerSpan[]>();
  /** Asked for, not sent yet. */
  const queued = new Map<string, Waiting>();
  /** In the batch that runs now. */
  const sent = new Map<string, Waiting>();
  let running = false;
  let generation = 0;

  const keep = (unit: string, spans: readonly NerSpan[]): void => {
    results.delete(unit);
    results.set(unit, spans);
    while (results.size > size) {
      const oldest = results.keys().next();
      if (oldest.done === true) break;
      results.delete(oldest.value);
    }
  };

  const hit = (unit: string): readonly NerSpan[] | undefined => {
    const spans = results.get(unit);
    if (spans !== undefined) keep(unit, spans);
    return spans;
  };

  const takeBatch = (): Waiting[] => {
    const out: Waiting[] = [];
    let chars = 0;
    for (const entry of queued.values()) {
      if (out.length > 0 && chars + entry.text.length > maxBatchChars) break;
      out.push(entry);
      chars += entry.text.length;
    }
    for (const entry of out) {
      queued.delete(entry.text);
      sent.set(entry.text, entry);
    }
    return out;
  };

  const pump = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      while (queued.size > 0) {
        const entries = takeBatch();
        const started = generation;
        let found: readonly (readonly NerSpan[])[];
        try {
          found = await batch(entries.map((entry) => entry.text));
          if (found.length !== entries.length) {
            throw new RangeError('one NER result per text expected');
          }
        } catch (error) {
          for (const entry of entries) {
            sent.delete(entry.text);
            entry.reject(error);
          }
          continue;
        }
        for (const [index, entry] of entries.entries()) {
          const spans = found[index] ?? [];
          sent.delete(entry.text);
          if (started === generation && entry.born === generation) {
            keep(entry.text, spans);
          }
          entry.resolve(spans);
        }
      }
    } finally {
      running = false;
    }
  };

  const want = (unit: string, need: boolean): Promise<readonly NerSpan[]> => {
    const cached = hit(unit);
    if (cached !== undefined) return Promise.resolve(cached);
    const existing = sent.get(unit) ?? queued.get(unit);
    if (existing !== undefined) {
      if (need) existing.need = true;
      return existing.promise;
    }
    const entry = waiting(unit, need, generation);
    queued.set(unit, entry);
    return entry.promise;
  };

  return {
    async spans(text, need) {
      const units = nerUnits(text);
      if (!need) {
        // A newer draft: the older drafts' units not sent yet give way.
        const current = new Set(units.map((unit) => unit.text));
        for (const [unit, entry] of queued) {
          if (!entry.need && !current.has(unit)) {
            queued.delete(unit);
            entry.reject(new NerSupersededError('draft changed'));
          }
        }
      }
      const pending = units.map((unit) => want(unit.text, need));
      void pump();
      const found = await Promise.all(pending);
      const out: NerSpan[] = [];
      for (const [index, unit] of units.entries()) {
        for (const span of found[index] ?? []) {
          out.push({
            ...span,
            start: span.start + unit.start,
            end: span.end + unit.start,
          });
        }
      }
      return out;
    },
    need(text) {
      for (const unit of nerUnits(text)) {
        const entry = queued.get(unit.text) ?? sent.get(unit.text);
        if (entry !== undefined) entry.need = true;
      }
    },
    remember(unit, spans) {
      keep(unit, spans);
    },
    cached: (unit) => results.get(unit),
    clear() {
      generation += 1;
      results.clear();
      // A send or check waiting for a unit still gets its answer (it is not
      // kept); pre-pass units no one needs are dropped.
      for (const [unit, entry] of queued) {
        if (entry.need) continue;
        queued.delete(unit);
        entry.reject(new NerClearedError('cleared'));
      }
    },
  };
}
