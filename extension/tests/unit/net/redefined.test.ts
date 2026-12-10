import { beforeEach, describe, expect, it } from 'vitest';
import type { RedefinedReport } from '@/src/shared/net-protocol.ts';
import { captureCodecs } from '@/src/net/body.ts';
import {
  CHECK_EVERY_MS,
  FIRST_CHECK_MS,
  MIN_CHECK_GAP_MS,
  PROBE_SCHEME,
  PROBE_SETTLE_MS,
  WATCH_FOR_MS,
  changeOf,
  createNetProbe,
  startRedefineWatch,
  type ArmedProbe,
  type ProbeWindow,
  type RedefineWatch,
} from '@/src/net/redefined.ts';
import {
  wrapNetwork,
  type GuardedProperty,
  type NetWindow,
} from '@/src/net/wrappers.ts';

/** Page globals whose transports record every call that reaches them. */
function fakeWindow() {
  const reached: string[] = [];
  class FakeXhr extends EventTarget {
    open(): void {
      reached.push('xhr-open');
    }
    send(): void {
      reached.push('xhr-send');
    }
  }
  class FakeWebSocket extends EventTarget {
    url = 'wss://chatgpt.com/socket';
    send(): void {
      reached.push('websocket-send');
    }
  }
  class FakeNavigator {
    sendBeacon(): boolean {
      reached.push('beacon');
      return true;
    }
  }
  const win = {
    fetch: () => {
      reached.push('fetch');
      return Promise.resolve(new Response('ok'));
    },
    XMLHttpRequest: FakeXhr,
    WebSocket: FakeWebSocket,
    Navigator: FakeNavigator,
    navigator: new FakeNavigator(),
    ProgressEvent: Event,
    location: { href: 'https://chatgpt.com/c/abc' },
    setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
    AbortController,
    crypto,
  };
  return {
    win: win as unknown as NetWindow & ProbeWindow,
    reached,
    FakeXhr,
    FakeWebSocket,
    FakeNavigator,
  };
}

/** A manual clock: timers run only when the test advances it. */
function manualTimers() {
  let now = 0;
  let queue: { at: number; run: () => void }[] = [];
  return {
    now: () => now,
    setTimer(run: () => void, ms: number) {
      queue.push({ at: now + ms, run });
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = queue
          .filter((timer) => timer.at <= until)
          .sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        queue = queue.filter((timer) => timer !== due);
        now = due.at;
        due.run();
      }
      now = until;
    },
  };
}

/** Defines a wrapper of the current value in its place (polyfill style). */
function redefineOnTop(owner: object, key: string): void {
  const current: unknown = Reflect.get(owner, key);
  if (typeof current !== 'function') throw new TypeError(key);
  Object.defineProperty(owner, key, {
    configurable: true,
    writable: true,
    value: function (this: unknown, ...args: unknown[]) {
      return Reflect.apply(current, this, args) as unknown;
    },
  });
}

describe('createNetProbe', () => {
  it('claims only an armed call carrying its marker, once disarmed reports it', () => {
    const probe = createNetProbe();
    expect(probe.claim('fetch', `${PROBE_SCHEME}a`)).toBe(false);
    probe.arm('fetch', `${PROBE_SCHEME}a`);
    expect(probe.claim('xhr-send', `${PROBE_SCHEME}a`)).toBe(false);
    expect(probe.claim('fetch', `${PROBE_SCHEME}b`)).toBe(false);
    expect(probe.claim('fetch', new URL(`${PROBE_SCHEME}a`))).toBe(true);
    expect(probe.disarm('fetch')).toBe(true);
    expect(probe.claim('fetch', `${PROBE_SCHEME}a`)).toBe(false);
    expect(probe.disarm('fetch')).toBe(false);
  });
});

describe('the redefinition watch', () => {
  let env: ReturnType<typeof fakeWindow>;
  let timers: ReturnType<typeof manualTimers>;
  let probe: ArmedProbe;
  let properties: GuardedProperty[];
  let allowed: string[];
  let reports: RedefinedReport[];
  let watch: RedefineWatch;

  beforeEach(() => {
    env = fakeWindow();
    timers = manualTimers();
    probe = createNetProbe();
    allowed = [];
    reports = [];
    properties = wrapNetwork(
      env.win,
      captureCodecs(globalThis),
      (_request, transport) => {
        allowed.push(transport);
        return true;
      },
      probe,
    );
    watch = startRedefineWatch(env.win, properties, probe, {
      setTimer: (run, ms) => {
        timers.setTimer(run, ms);
      },
      now: timers.now,
      report: (report) => reports.push(report),
    });
  });

  const nav = (): object => env.win.navigator;

  it('lists every guarded property', () => {
    expect(properties.map((p) => p.name)).toEqual([
      'fetch',
      'xhr-open',
      'xhr-send',
      'websocket-send',
      'beacon',
      'navigator-beacon',
    ]);
    for (const property of properties) expect(changeOf(property)).toBeNull();
  });

  it('tells defineProperty, assignment and deletion apart', () => {
    const byName = (name: string): GuardedProperty => {
      const found = properties.find((p) => p.name === name);
      if (!found) throw new Error(name);
      return found;
    };
    redefineOnTop(env.FakeXhr.prototype, 'send');
    env.win.fetch = () => Promise.resolve(new Response('page'));
    Reflect.deleteProperty(env.FakeWebSocket.prototype, 'send');
    expect(changeOf(byName('xhr-send'))).toBe('defineProperty');
    expect(changeOf(byName('fetch'))).toBe('assignment');
    expect(changeOf(byName('websocket-send'))).toBe('unknown');
    expect(changeOf(byName('xhr-open'))).toBeNull();
  });

  it('reports nothing while no property changed', () => {
    timers.advance(WATCH_FOR_MS);
    expect(reports).toEqual([]);
    expect(env.reached).toEqual([]);
  });

  it('reports a property redefined on top of ours as still reaching the guard, without sending', () => {
    redefineOnTop(env.win, 'fetch');
    redefineOnTop(env.FakeXhr.prototype, 'open');
    redefineOnTop(env.FakeXhr.prototype, 'send');
    redefineOnTop(env.FakeWebSocket.prototype, 'send');
    redefineOnTop(env.FakeNavigator.prototype, 'sendBeacon');
    redefineOnTop(nav(), 'sendBeacon');
    timers.advance(FIRST_CHECK_MS + PROBE_SETTLE_MS);
    expect(reports).toEqual([
      { property: 'fetch', by: 'defineProperty', reaches: true },
      { property: 'xhr-open', by: 'defineProperty', reaches: true },
      { property: 'xhr-send', by: 'defineProperty', reaches: true },
      { property: 'websocket-send', by: 'defineProperty', reaches: true },
      { property: 'beacon', by: 'defineProperty', reaches: true },
      { property: 'navigator-beacon', by: 'defineProperty', reaches: true },
    ]);
    // The guards answered the test calls themselves: nothing was checked
    // as a request, nothing reached a transport.
    expect(allowed).toEqual([]);
    expect(env.reached).toEqual([]);
  });

  it('reports a function the page did not get from us as not reaching the guard', () => {
    const pageCalls: unknown[] = [];
    Object.defineProperty(env.FakeXhr.prototype, 'send', {
      configurable: true,
      writable: true,
      value: (body: unknown) => {
        pageCalls.push(body);
      },
    });
    timers.advance(FIRST_CHECK_MS + PROBE_SETTLE_MS);
    expect(reports).toEqual([
      { property: 'xhr-send', by: 'defineProperty', reaches: false },
    ]);
    expect(pageCalls).toHaveLength(1);
    expect(String(pageCalls[0]).startsWith(PROBE_SCHEME)).toBe(true);
  });

  it('reports an assignment, which stays behind the guard', () => {
    env.win.fetch = () => Promise.resolve(new Response('page'));
    timers.advance(FIRST_CHECK_MS + PROBE_SETTLE_MS);
    expect(reports).toEqual([
      { property: 'fetch', by: 'assignment', reaches: true },
    ]);
  });

  it('reports each state once, and again when it changes', () => {
    redefineOnTop(env.FakeXhr.prototype, 'send');
    timers.advance(FIRST_CHECK_MS + CHECK_EVERY_MS * 3);
    expect(reports).toHaveLength(1);
    Object.defineProperty(env.FakeXhr.prototype, 'send', {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
    timers.advance(CHECK_EVERY_MS + PROBE_SETTLE_MS);
    expect(reports).toEqual([
      { property: 'xhr-send', by: 'defineProperty', reaches: true },
      { property: 'xhr-send', by: 'defineProperty', reaches: false },
    ]);
  });

  it('checks every 5 s for the first minute, then only after requests', () => {
    timers.advance(WATCH_FOR_MS + PROBE_SETTLE_MS);
    redefineOnTop(env.FakeXhr.prototype, 'send');
    timers.advance(CHECK_EVERY_MS * 4);
    expect(reports).toEqual([]);
    watch.onRequest();
    timers.advance(PROBE_SETTLE_MS);
    expect(reports).toHaveLength(1);
  });

  it('checks after requests at most once a second', () => {
    timers.advance(WATCH_FOR_MS + PROBE_SETTLE_MS);
    redefineOnTop(env.FakeXhr.prototype, 'send');
    watch.onRequest();
    timers.advance(PROBE_SETTLE_MS);
    Object.defineProperty(env.FakeXhr.prototype, 'send', {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
    watch.onRequest();
    timers.advance(PROBE_SETTLE_MS);
    expect(reports).toHaveLength(1);
    timers.advance(MIN_CHECK_GAP_MS);
    watch.onRequest();
    timers.advance(PROBE_SETTLE_MS);
    expect(reports).toHaveLength(2);
  });
});
