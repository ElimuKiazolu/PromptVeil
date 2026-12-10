/**
 * Development builds only: watches the properties the net guards
 * (src/net/wrappers.ts) and reports when the page changes one, and whether
 * a call through the property's current value still reaches the guard.
 *
 * The test call carries a one-time marker the guard recognises
 * (`NetProbe.claim`): a guard that receives it returns at once, so nothing
 * is sent. A call that does not reach the guard can send nothing either:
 * fetch gets an aborted signal, XHR send runs on a request that was never
 * opened, WebSocket send on an object that is not a socket, and the beacon
 * a URL scheme browsers do not send beacons to; each fails in the browser.
 * Reports carry fixed codes only.
 */
import type {
  GuardedName,
  RedefinedBy,
  RedefinedReport,
} from '@/src/shared/net-protocol.ts';
import type { GuardedProperty, NetProbe } from './wrappers.ts';

/** URL scheme of the test calls' marker (never fetched). */
export const PROBE_SCHEME = 'promptveil-probe:';
/** First check after start-up, then one every CHECK_EVERY_MS ... */
export const FIRST_CHECK_MS = 1_000;
export const CHECK_EVERY_MS = 5_000;
/** ... until this long after start-up; later checks follow sends. */
export const WATCH_FOR_MS = 60_000;
/** Time a page wrapper gets to call through asynchronously. */
export const PROBE_SETTLE_MS = 250;
/** Checks triggered by requests come at most this often. */
export const MIN_CHECK_GAP_MS = 1_000;

/** The probe the guards consult, with the watch's side of it. */
export interface ArmedProbe extends NetProbe {
  /** Expects a test call for `name` carrying `marker`. */
  arm(name: GuardedName, marker: string): void;
  /** Stops expecting it; true if the guard received it. */
  disarm(name: GuardedName): boolean;
}

export function createNetProbe(): ArmedProbe {
  const armed = new Map<GuardedName, { marker: string; reached: boolean }>();
  return {
    claim(name, marker) {
      const entry = armed.get(name);
      if (entry === undefined) return false;
      const text =
        typeof marker === 'string'
          ? marker
          : marker instanceof URL
            ? marker.href
            : null;
      if (text !== entry.marker) return false;
      entry.reached = true;
      return true;
    },
    arm(name, marker) {
      armed.set(name, { marker, reached: false });
    },
    disarm(name) {
      const entry = armed.get(name);
      armed.delete(name);
      return entry?.reached ?? false;
    },
  };
}

/** The page globals the test calls use, captured at start-up. */
export interface ProbeWindow {
  XMLHttpRequest: { new (): XMLHttpRequest; prototype: XMLHttpRequest };
  WebSocket: { prototype: WebSocket };
  navigator: Navigator;
  AbortController: new () => AbortController;
  crypto: { getRandomValues<T extends Uint8Array>(array: T): T };
}

export interface WatchEnv {
  setTimer(handler: () => void, ms: number): void;
  now(): number;
  report(report: RedefinedReport): void;
}

export interface RedefineWatch {
  /** A send or other notable request: checks again (rate-limited). */
  onRequest(): void;
  /** Runs a check now (tests). */
  check(): void;
}

/** How the property changed, or null while it is our untouched accessor. */
export function changeOf(property: GuardedProperty): RedefinedBy | null {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(property.owner, property.key);
  } catch (error) {
    // A proxy in the chain refused: the property cannot be read.
    if (error instanceof Error) return 'unknown';
    throw error;
  }
  if (descriptor === undefined) return 'unknown';
  if (descriptor.get === property.getter) {
    return property.assigned() ? 'assignment' : null;
  }
  return 'defineProperty';
}

export function startRedefineWatch(
  win: ProbeWindow,
  properties: readonly GuardedProperty[],
  probe: ArmedProbe,
  env: WatchEnv,
): RedefineWatch {
  const XhrCtor = win.XMLHttpRequest;
  const wsProto = win.WebSocket.prototype;
  const { navigator } = win;
  const AbortCtor = win.AbortController;
  const started = env.now();
  const lastReported = new Map<GuardedName, string>();
  let running = false;
  let lastCheck = -Infinity;

  const marker = (): string => {
    const bytes = win.crypto.getRandomValues(new Uint8Array(12));
    let hex = '';
    for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
    return `${PROBE_SCHEME}${hex}`;
  };

  /** Calls the property's current value with the marker; never sends. */
  const testCall = (property: GuardedProperty, token: string): void => {
    const fn: unknown = Reflect.get(property.owner, property.key);
    if (typeof fn !== 'function') return;
    let target: unknown;
    let args: unknown[];
    switch (property.name) {
      case 'fetch': {
        const controller = new AbortCtor();
        controller.abort();
        target = win;
        args = [token, { signal: controller.signal }];
        break;
      }
      case 'xhr-open':
        target = new XhrCtor();
        args = ['GET', token];
        break;
      case 'xhr-send':
        target = new XhrCtor();
        args = [token];
        break;
      case 'websocket-send':
        target = Object.create(wsProto) as WebSocket;
        args = [token];
        break;
      case 'beacon':
      case 'navigator-beacon':
        target = navigator;
        args = [token];
        break;
    }
    try {
      const result: unknown = Reflect.apply(fn, target, args);
      if (result instanceof Promise) {
        result.catch(() => {
          // A call that missed the guard rejects (aborted); the outcome is
          // read from the probe, not from this result.
        });
      }
    } catch (error) {
      // Missing the guard, the browser's own function throws on the test
      // call (never opened, not a socket, not an HTTP URL): expected, and
      // the outcome is read from the probe. Anything else is a fault.
      if (!(error instanceof Error) && !isDomException(error)) throw error;
    }
  };

  const check = (): void => {
    if (running) return;
    lastCheck = env.now();
    const changed: { property: GuardedProperty; by: RedefinedBy }[] = [];
    for (const property of properties) {
      const by = changeOf(property);
      if (by !== null) changed.push({ property, by });
    }
    if (changed.length === 0) return;
    running = true;
    for (const { property } of changed) {
      const token = marker();
      probe.arm(property.name, token);
      testCall(property, token);
    }
    env.setTimer(() => {
      running = false;
      for (const { property, by } of changed) {
        const reaches = probe.disarm(property.name);
        const state = `${by}:${String(reaches)}`;
        if (lastReported.get(property.name) === state) continue;
        lastReported.set(property.name, state);
        env.report({ property: property.name, by, reaches });
      }
    }, PROBE_SETTLE_MS);
  };

  const tick = (): void => {
    check();
    if (env.now() - started + CHECK_EVERY_MS <= WATCH_FOR_MS) {
      env.setTimer(tick, CHECK_EVERY_MS);
    }
  };
  env.setTimer(tick, FIRST_CHECK_MS);

  return {
    onRequest() {
      if (env.now() - lastCheck < MIN_CHECK_GAP_MS) return;
      lastCheck = env.now();
      // Later, outside the request the page is making.
      env.setTimer(check, 0);
    },
    check,
  };
}

function isDomException(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.prototype.toString.call(value) === '[object DOMException]'
  );
}
