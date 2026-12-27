/**
 * The user's per-value rules in a site's tab: read from the service worker
 * once and again after every change (this tab's or another's), held in
 * memory only. A send waits for them; if they cannot be read, the send is
 * blocked (an always-mask value the detector would miss must never go out
 * because a list failed to load), and the next send asks again.
 */
import { PolicyIndex, type ValuePolicy } from '@/src/core/policy/types.ts';
import { devlog } from '@/src/shared/devlog.ts';
import {
  listenForNotices,
  type Messenger,
  type Protocol,
  type RuntimeLike,
} from '@/src/shared/messaging.ts';
import {
  isPolicyNotice,
  type PolicySaveRequest,
} from '@/src/shared/policy-protocol.ts';
import type { SiteId } from '@/src/shared/settings.ts';

/** The rules could not be read or saved. */
export class PolicyError extends Error {
  constructor() {
    super('policy');
    this.name = 'PolicyError';
  }
}

export interface PolicyClient {
  /** The rules in force on this site; rejects when they cannot be read. */
  ready(): Promise<PolicyIndex>;
  /** The rules as last read, or null before the first read. */
  current(): PolicyIndex | null;
  /** Stores a rule (this tab's site or every site) and reads them again. */
  save(request: PolicySaveRequest): Promise<void>;
  /** Called with the rules after every read. */
  subscribe(listener: (index: PolicyIndex) => void): () => void;
  dispose(): void;
}

export interface PolicyClientOptions {
  readonly site: SiteId;
  readonly messenger: Messenger<Protocol>;
  readonly runtime: RuntimeLike;
  /** The site's active work profile (FB-1.3), read on every use. */
  readonly profile?: () => string;
}

const TIMEOUT_MS = 10_000;
const RETRY_MS = 300;

export function createPolicyClient({
  site,
  messenger,
  runtime,
  profile = () => 'personal',
}: PolicyClientOptions): PolicyClient {
  /** The rules as last read (every profile). */
  let raw: readonly ValuePolicy[] | null = null;
  /** The index for these rules and the profile in force, built once. */
  let built: {
    rules: readonly ValuePolicy[];
    profile: string;
    index: PolicyIndex;
  } | null = null;
  const indexOf = (rules: readonly ValuePolicy[]): PolicyIndex => {
    const active = profile();
    if (built?.rules !== rules || built.profile !== active) {
      built = {
        rules,
        profile: active,
        index: new PolicyIndex(rules, site, active),
      };
    }
    return built.index;
  };
  let loading: Promise<PolicyIndex> | null = null;
  /** Bumped by every change notice, so an older read is not kept. */
  let generation = 0;
  let disposed = false;
  const listeners = new Set<(next: PolicyIndex) => void>();

  const load = (): Promise<PolicyIndex> => {
    const started = generation;
    const run = (async () => {
      let result = await messenger.send(
        'policy.list',
        {},
        { timeoutMs: TIMEOUT_MS },
      );
      // One more try after a moment (a service worker that was starting).
      if (!result.ok || result.value.status !== 'ok') {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        result = await messenger.send(
          'policy.list',
          {},
          { timeoutMs: TIMEOUT_MS },
        );
      }
      if (!result.ok || result.value.status !== 'ok') {
        devlog('policy.failed', {
          reason: 'policy-failed',
          ...(result.ok ? {} : { error: new Error(result.error) }),
        });
        throw new PolicyError();
      }
      const policies: readonly ValuePolicy[] = result.value.policies;
      const next = indexOf(policies);
      if (started === generation && !disposed) {
        raw = policies;
        devlog('policy.loaded', { count: next.size });
        for (const listener of listeners) listener(next);
      }
      return next;
    })();
    loading = run;
    // A failed read is not kept: the next send asks again.
    run.catch(() => {
      if (loading === run) loading = null;
    });
    return run;
  };

  const stop = listenForNotices(runtime, isPolicyNotice, () => {
    generation += 1;
    loading = null;
    void load().catch(() => undefined);
  });

  return {
    ready: () => {
      if (disposed) return Promise.reject(new PolicyError());
      if (loading !== null) {
        return loading.then(() => (raw === null ? indexOf([]) : indexOf(raw)));
      }
      return load();
    },
    current: () => (raw === null ? null : indexOf(raw)),
    async save(request) {
      const result = await messenger.send('policy.save', request, {
        timeoutMs: TIMEOUT_MS,
      });
      if (!result.ok || result.value.status !== 'ok') {
        devlog('policy.failed', { reason: 'policy-failed' });
        throw new PolicyError();
      }
      generation += 1;
      loading = null;
      await load();
    },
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
