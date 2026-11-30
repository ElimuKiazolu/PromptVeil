import { describe, expect, it } from 'vitest';
import {
  createNerHost,
  NER_IDLE_CLOSE_MS,
  type HostPort,
  type NerHostDeps,
} from '@/src/background/ner-host.ts';
import {
  NER_LOAD_STALL_MS,
  NER_OFFSCREEN_START_MS,
  NER_WINDOW_STALL_MS,
} from '@/src/shared/ner-constants.ts';
import type {
  NerPortEvent,
  NerPortRequest,
} from '@/src/shared/ner-protocol.ts';

/** A clock with timers that run only when the test advances it. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run: () => void, ms: number): unknown => {
      const id = next;
      next += 1;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (handle: unknown) => {
      if (typeof handle === 'number') timers.delete(handle);
    },
    /** Runs every timer due within `ms`, in time order, letting promises settle between. */
    advance: async (ms: number) => {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
      await flush();
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

interface FakeDocument {
  exists: boolean;
  /** Connections answer ready only once listening. */
  listening: boolean;
  requests: NerPortRequest[];
  ports: { emit: (event: NerPortEvent) => void; drop: () => void }[];
  created: number;
  closed: number;
}

function setup(options: { tabs?: boolean } = {}) {
  const clock = fakeClock();
  const doc: FakeDocument = {
    exists: false,
    listening: true,
    requests: [],
    ports: [],
    created: 0,
    closed: 0,
  };
  const alarms = { started: 0, stopped: 0 };
  const deps: NerHostDeps = {
    hasDocument: () => Promise.resolve(doc.exists),
    createDocument: () => {
      doc.exists = true;
      doc.created += 1;
      return Promise.resolve();
    },
    closeDocument: () => {
      doc.exists = false;
      doc.closed += 1;
      for (const port of doc.ports) port.drop();
      return Promise.resolve();
    },
    connect: () => {
      const messageListeners: ((message: unknown) => void)[] = [];
      const disconnectListeners: (() => void)[] = [];
      let open = true;
      const drop = (): void => {
        if (!open) return;
        open = false;
        for (const l of disconnectListeners) l();
      };
      const port: HostPort = {
        postMessage: (message) => {
          if (!open) throw new Error('disconnected');
          doc.requests.push(message as NerPortRequest);
        },
        disconnect: () => {
          open = false;
        },
        onMessage: { addListener: (l) => messageListeners.push(l) },
        onDisconnect: { addListener: (l) => disconnectListeners.push(l) },
      };
      const emit = (event: NerPortEvent): void => {
        if (open) for (const l of messageListeners) l(event);
      };
      doc.ports.push({ emit, drop });
      void Promise.resolve().then(() => {
        if (doc.exists && doc.listening) {
          emit({ type: 'ready', threads: 3, crossOriginIsolated: true });
        } else {
          drop();
        }
      });
      return port;
    },
    supportedTabOpen: () => Promise.resolve(options.tabs ?? false),
    startIdleAlarm: () => {
      alarms.started += 1;
    },
    stopIdleAlarm: () => {
      alarms.stopped += 1;
    },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  };
  const host = createNerHost(deps);
  const last = () => doc.ports[doc.ports.length - 1];
  return { host, doc, clock, alarms, last };
}

const SPAN = { start: 0, end: 4, kind: 'person' as const, score: 0.9 };
const TIMINGS = { loadMs: 12, inferMs: 34 };

describe('createNerHost', () => {
  it('creates the document once, relays a request and returns its spans', async () => {
    const { host, doc, last } = setup();
    const pending = host.detect(['Dana']);
    await flush();
    expect(doc.created).toBe(1);
    expect(doc.requests).toEqual([{ type: 'detect', id: 1, texts: ['Dana'] }]);
    last()?.emit({
      type: 'detected',
      id: 1,
      results: [{ spans: [SPAN] }],
      windows: 1,
      tokens: 1,
      timings: TIMINGS,
    });
    expect(await pending).toEqual({
      status: 'ok',
      results: [{ spans: [SPAN] }],
      windows: 1,
      tokens: 1,
      timings: TIMINGS,
    });
    // A second request reuses the document and the port.
    const second = host.detect(['Li']);
    await flush();
    expect(doc.created).toBe(1);
    expect(doc.ports).toHaveLength(1);
    last()?.emit({ type: 'failed', id: 2, code: 'align-failed' });
    expect(await second).toEqual({ status: 'error', code: 'align-failed' });
  });

  it('reports warm-up with the document settings', async () => {
    const { host, last } = setup();
    const pending = host.warm();
    await flush();
    last()?.emit({ type: 'warmed', id: 1, loadMs: 700 });
    expect(await pending).toEqual({
      status: 'ok',
      threads: 3,
      crossOriginIsolated: true,
      loadMs: 700,
    });
  });

  it('retries the connection while the new document starts, then fails', async () => {
    const { host, doc, clock, last } = setup();
    doc.listening = false;
    const pending = host.detect(['Dana']);
    await clock.advance(500);
    expect(doc.ports.length).toBeGreaterThan(2);
    doc.listening = true;
    await clock.advance(200);
    last()?.emit({
      type: 'detected',
      id: 1,
      results: [{ spans: [] }],
      windows: 1,
      tokens: 1,
      timings: TIMINGS,
    });
    expect((await pending).status).toBe('ok');

    const failing = setup();
    failing.doc.listening = false;
    const never = failing.host.detect(['Dana']);
    await failing.clock.advance(NER_OFFSCREEN_START_MS + 1000);
    expect(await never).toEqual({ status: 'error', code: 'offscreen-failed' });
  });

  it('waits as long as the worker makes progress, and times out when it stalls', async () => {
    const { host, doc, clock, last } = setup();
    const pending = host.detect(['long text']);
    await flush();
    // Loading: the long limit applies.
    await clock.advance(NER_LOAD_STALL_MS - 1000);
    last()?.emit({ type: 'progress', loaded: true });
    // Each window resets the (shorter) window limit.
    for (let i = 0; i < 5; i += 1) {
      await clock.advance(NER_WINDOW_STALL_MS - 1000);
      last()?.emit({ type: 'progress', loaded: true });
    }
    await clock.advance(NER_WINDOW_STALL_MS + 1);
    expect(await pending).toEqual({ status: 'error', code: 'timeout' });
    // A stalled worker is not reused: the document is closed.
    expect(doc.closed).toBe(1);
  });

  it('fails pending requests when the document goes away', async () => {
    const { host, last } = setup();
    const a = host.detect(['Dana']);
    const b = host.detect(['Li']);
    await flush();
    last()?.drop();
    expect(await a).toEqual({ status: 'error', code: 'port-lost' });
    expect(await b).toEqual({ status: 'error', code: 'port-lost' });
  });

  it('ignores events for unknown requests and malformed events', async () => {
    const { host, last } = setup();
    const pending = host.detect(['Dana']);
    await flush();
    last()?.emit({
      type: 'detected',
      id: 99,
      results: [{ spans: [] }],
      windows: 0,
      tokens: 0,
      timings: TIMINGS,
    });
    last()?.emit({ type: 'bogus' } as unknown as NerPortEvent);
    last()?.emit({ type: 'failed', id: 1, code: 'worker-crashed' });
    expect(await pending).toEqual({ status: 'error', code: 'worker-crashed' });
  });

  it('closes the document after idle time with no supported tab open', async () => {
    const { host, doc, clock, alarms, last } = setup({ tabs: false });
    const pending = host.detect(['Dana']);
    await flush();
    expect(alarms.started).toBe(1);
    last()?.emit({
      type: 'detected',
      id: 1,
      results: [{ spans: [] }],
      windows: 1,
      tokens: 1,
      timings: TIMINGS,
    });
    await pending;
    await host.checkIdle();
    expect(doc.closed).toBe(0);
    await clock.advance(NER_IDLE_CLOSE_MS);
    await host.checkIdle();
    expect(doc.closed).toBe(1);
    expect(alarms.stopped).toBe(1);
  });

  it('keeps the document while a supported tab is open', async () => {
    const { host, doc, clock, last } = setup({ tabs: true });
    const pending = host.detect(['Dana']);
    await flush();
    last()?.emit({
      type: 'detected',
      id: 1,
      results: [{ spans: [] }],
      windows: 1,
      tokens: 1,
      timings: TIMINGS,
    });
    await pending;
    await clock.advance(NER_IDLE_CLOSE_MS * 3);
    await host.checkIdle();
    expect(doc.closed).toBe(0);
  });
});
