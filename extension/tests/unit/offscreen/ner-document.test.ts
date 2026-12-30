import { describe, expect, it } from 'vitest';
import {
  nerThreads,
  startNerDocument,
  type PortLike,
  type WorkerLike,
} from '@/src/offscreen/ner-document.ts';
import { NER_PORT } from '@/src/shared/ner-protocol.ts';

const ROOT = 'chrome-extension://abc/';

class FakeWorker implements WorkerLike {
  readonly received: unknown[] = [];
  terminated = false;
  private readonly listeners = new Map<
    string,
    ((event: { data: unknown }) => void)[]
  >();
  postMessage(message: unknown): void {
    this.received.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  addEventListener(
    type: string,
    listener: (event: { data: unknown }) => void,
  ): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: 'message' | 'error' | 'messageerror', data?: unknown): void {
    for (const l of this.listeners.get(type) ?? []) l({ data });
  }
}

function fakePort(sender: PortLike['sender'], name = NER_PORT) {
  const sent: unknown[] = [];
  const messageListeners: ((m: unknown) => void)[] = [];
  const disconnectListeners: (() => void)[] = [];
  let disconnected = false;
  const port: PortLike = {
    name,
    ...(sender === undefined ? {} : { sender }),
    postMessage: (m) => sent.push(m),
    disconnect: () => {
      disconnected = true;
    },
    onMessage: { addListener: (l) => messageListeners.push(l) },
    onDisconnect: { addListener: (l) => disconnectListeners.push(l) },
  };
  return {
    port,
    sent,
    send: (m: unknown) => {
      for (const l of messageListeners) l(m);
    },
    drop: () => {
      for (const l of disconnectListeners) l();
    },
    isDisconnected: () => disconnected,
  };
}

const BACKGROUND = { id: 'abc', url: `${ROOT}background.js` };

function setup() {
  const workers: FakeWorker[] = [];
  let connect: ((port: PortLike) => void) | null = null;
  const doc = startNerDocument({
    runtime: {
      id: 'abc',
      getURL: (path) => new URL(path, ROOT).href,
      onConnect: {
        addListener: (l) => {
          connect = l;
        },
      },
    },
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    init: {
      modelBase: `${ROOT}models/`,
      wasmBase: `${ROOT}ort/`,
      modelId: 'm',
      embedModelId: 'e',
      threads: 3,
    },
    crossOriginIsolated: true,
  });
  /** Connects a port; null connects one without sender information. */
  const open = (
    sender: PortLike['sender'] | null = BACKGROUND,
    name?: string,
  ) => {
    const p = fakePort(sender ?? undefined, name);
    connect?.(p.port);
    return p;
  };
  return { doc, workers, open };
}

describe('startNerDocument', () => {
  it('accepts only the service worker, and announces itself', () => {
    const { open } = setup();
    expect(open({ id: 'abc', url: `${ROOT}ner-test.html` }).sent).toEqual([]);
    expect(open({ id: 'other', url: `${ROOT}background.js` }).sent).toEqual([]);
    expect(open({ ...BACKGROUND, tab: { id: 1 } }).sent).toEqual([]);
    expect(open(null).sent).toEqual([]);
    expect(open(BACKGROUND, 'other-port').sent).toEqual([]);
    expect(open().sent).toEqual([
      { type: 'ready', threads: 3, crossOriginIsolated: true },
    ]);
  });

  it('starts the worker on the first request and relays its events', () => {
    const { open, workers, doc } = setup();
    const p = open();
    expect(workers).toHaveLength(0);
    p.send({ type: 'detect', id: 1, texts: ['Dana'] });
    const worker = workers[0];
    expect(worker?.received).toEqual([
      {
        type: 'init',
        modelBase: `${ROOT}models/`,
        wasmBase: `${ROOT}ort/`,
        modelId: 'm',
        embedModelId: 'e',
        threads: 3,
      },
      { type: 'detect', id: 1, texts: ['Dana'] },
    ]);
    expect(doc.inFlight()).toBe(1);
    worker?.emit('message', { type: 'progress', loaded: true });
    const timings = { loadMs: 0, inferMs: 5 };
    worker?.emit('message', {
      type: 'detected',
      id: 1,
      results: [{ spans: [] }],
      windows: 1,
      tokens: 1,
      timings,
    });
    expect(p.sent.slice(1)).toEqual([
      { type: 'progress', loaded: true },
      {
        type: 'detected',
        id: 1,
        results: [{ spans: [] }],
        windows: 1,
        tokens: 1,
        timings,
      },
    ]);
    expect(doc.inFlight()).toBe(0);
  });

  it('ignores malformed requests', () => {
    const { open, workers } = setup();
    const p = open();
    p.send({ type: 'detect', id: -1, texts: ['Dana'] });
    p.send({ type: 'unknown', id: 1 });
    expect(workers).toHaveLength(0);
  });

  it('fails in-flight requests when the worker crashes and starts a new one next time', () => {
    const { open, workers } = setup();
    const p = open();
    p.send({ type: 'detect', id: 1, texts: ['Dana'] });
    p.send({ type: 'warm', id: 2 });
    workers[0]?.emit('error');
    expect(workers[0]?.terminated).toBe(true);
    expect(p.sent.slice(1)).toEqual([
      { type: 'failed', id: 1, code: 'worker-crashed' },
      { type: 'failed', id: 2, code: 'worker-crashed' },
    ]);
    p.send({ type: 'warm', id: 3 });
    expect(workers).toHaveLength(2);
  });

  it('treats a malformed worker message or its own crash report as a crash', () => {
    const { open, workers } = setup();
    const p = open();
    p.send({ type: 'warm', id: 1 });
    workers[0]?.emit('message', { type: 'detected', id: 1 });
    expect(p.sent.at(-1)).toEqual({
      type: 'failed',
      id: 1,
      code: 'worker-crashed',
    });
    p.send({ type: 'warm', id: 2 });
    workers[1]?.emit('message', { type: 'crashed' });
    expect(p.sent.at(-1)).toEqual({
      type: 'failed',
      id: 2,
      code: 'worker-crashed',
    });
  });

  it('replaces an older connection and keeps the worker warm across them', () => {
    const { open, workers } = setup();
    const first = open();
    first.send({ type: 'warm', id: 1 });
    const second = open();
    expect(first.isDisconnected()).toBe(true);
    workers[0]?.emit('message', { type: 'warmed', id: 1, loadMs: 600 });
    expect(second.sent.at(-1)).toEqual({ type: 'warmed', id: 1, loadMs: 600 });
    first.send({ type: 'warm', id: 2 });
    expect(workers[0]?.received).toHaveLength(2);
    second.drop();
    second.send({ type: 'warm', id: 3 });
    expect(workers).toHaveLength(1);
  });
});

describe('nerThreads', () => {
  it('leaves one thread, uses at most 4, and 1 without isolation', () => {
    expect(nerThreads(4, true)).toBe(3);
    expect(nerThreads(16, true)).toBe(4);
    expect(nerThreads(2, true)).toBe(1);
    expect(nerThreads(1, true)).toBe(1);
    expect(nerThreads(16, false)).toBe(1);
    expect(nerThreads(Number.NaN, true)).toBe(1);
  });

  it('takes a requested count (measurements) up to the CPU threads, still 1 without isolation', () => {
    expect(nerThreads(4, true, 2)).toBe(2);
    expect(nerThreads(4, true, 4)).toBe(4);
    expect(nerThreads(4, true, 8)).toBe(4);
    expect(nerThreads(4, false, 3)).toBe(1);
  });
});
