/**
 * The user's concepts (FB-1.4) in a site's tab: read from the service
 * worker once and again after every change, held in memory only, like the
 * value rules (policies.ts). A send waits for them; if they cannot be read,
 * the send is blocked (a sentence the user chose to protect must never go
 * out because the list failed to load), and the next send asks again.
 */
import { conceptsFor, type Concept } from '@/src/core/concepts/types.ts';
import { devlog } from '@/src/shared/devlog.ts';
import {
  listenForNotices,
  type Messenger,
  type Protocol,
  type RuntimeLike,
} from '@/src/shared/messaging.ts';
import { isConceptNotice } from '@/src/shared/concept-protocol.ts';

/** The concepts could not be read. */
export class ConceptListError extends Error {
  constructor() {
    super('concepts');
    this.name = 'ConceptListError';
  }
}

export interface ConceptClient {
  /** The concepts in force for the site's active profile; rejects when they cannot be read. */
  ready(): Promise<Concept[]>;
  /** The concepts in force as last read (empty before the first read). */
  current(): Concept[];
  /** Called with the concepts in force after every read. */
  subscribe(listener: (concepts: Concept[]) => void): () => void;
  dispose(): void;
}

export interface ConceptClientOptions {
  readonly messenger: Messenger<Protocol>;
  readonly runtime: RuntimeLike;
  /** The site's active work profile (FB-1.3), read on every use. */
  readonly profile: () => string;
}

const TIMEOUT_MS = 10_000;
const RETRY_MS = 300;

export function createConceptClient({
  messenger,
  runtime,
  profile,
}: ConceptClientOptions): ConceptClient {
  let raw: readonly Concept[] | null = null;
  let loading: Promise<Concept[]> | null = null;
  let generation = 0;
  let disposed = false;
  const listeners = new Set<(concepts: Concept[]) => void>();
  const inForce = (all: readonly Concept[]): Concept[] =>
    conceptsFor(all, profile());

  const load = (): Promise<Concept[]> => {
    const started = generation;
    const run = (async () => {
      let result = await messenger.send(
        'concept.list',
        {},
        { timeoutMs: TIMEOUT_MS },
      );
      if (!result.ok || result.value.status !== 'ok') {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        result = await messenger.send(
          'concept.list',
          {},
          { timeoutMs: TIMEOUT_MS },
        );
      }
      if (!result.ok || result.value.status !== 'ok') {
        devlog('concept.failed', {
          reason: 'policy-failed',
          ...(result.ok ? {} : { error: new Error(result.error) }),
        });
        throw new ConceptListError();
      }
      const all: readonly Concept[] = result.value.concepts;
      if (started === generation && !disposed) {
        raw = all;
        const next = inForce(all);
        devlog('concept.loaded', { count: next.length });
        for (const listener of listeners) listener(next);
      }
      return inForce(all);
    })();
    loading = run;
    run.catch(() => {
      if (loading === run) loading = null;
    });
    return run;
  };

  const stop = listenForNotices(runtime, isConceptNotice, () => {
    generation += 1;
    loading = null;
    void load().catch(() => undefined);
  });

  return {
    ready: () => {
      if (disposed) return Promise.reject(new ConceptListError());
      if (loading !== null) {
        return loading.then(() => inForce(raw ?? []));
      }
      return load();
    },
    current: () => inForce(raw ?? []),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      stop();
      listeners.clear();
    },
  };
}
