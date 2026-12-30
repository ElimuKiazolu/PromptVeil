/**
 * The service worker's NER host (TR-N1): creates the offscreen document that
 * runs the model, relays requests to it over a port, and closes it when no
 * supported tab has been open for a while.
 *
 * Failures come back as codes, never as exceptions, so a send that needs NER
 * can fail closed (P7.2). Waits are stall limits (ner-constants.ts): each request
 * may wait as long as its worker keeps making progress; a worker that stops
 * (no model loaded, no window finished within the limit) fails its requests
 * with `timeout`, and the document is closed so the next request starts a
 * fresh one.
 *
 * Text crosses the port in memory only; nothing here logs it.
 */
import {
  NER_LOAD_STALL_MS,
  NER_OFFSCREEN_START_MS,
  NER_WINDOW_STALL_MS,
} from '@/src/shared/ner-constants.ts';
import {
  NER_PORT,
  isNerPortEvent,
  type Embedded,
  type NerDetected,
  type NerErrorCode,
  type NerFailure,
  type NerPortEvent,
  type NerPortRequest,
  type NerWarmed,
} from '@/src/shared/ner-protocol.ts';

/** The offscreen document closes this long after the last supported tab closed and the last request. */
export const NER_IDLE_CLOSE_MS = 5 * 60_000;
export const NER_IDLE_ALARM = 'promptveil.ner-idle';

export interface HostPort {
  postMessage(message: unknown): void;
  disconnect(): void;
  readonly onMessage: {
    addListener(listener: (message: unknown) => void): void;
  };
  readonly onDisconnect: { addListener(listener: () => void): void };
}

export interface NerHostDeps {
  /** Whether the NER offscreen document exists. */
  hasDocument(): Promise<boolean>;
  createDocument(): Promise<void>;
  closeDocument(): Promise<void>;
  /** runtime.connect({ name: NER_PORT }) */
  connect(name: string): HostPort;
  /** Whether a tab of a supported site is open. */
  supportedTabOpen(): Promise<boolean>;
  startIdleAlarm(): void;
  stopIdleAlarm(): void;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface NerHost {
  detect(texts: readonly string[]): Promise<NerDetected | NerFailure>;
  /** Sentence embeddings (FB-1.4), one per text. */
  embed(texts: readonly string[]): Promise<Embedded | NerFailure>;
  warm(): Promise<NerWarmed | NerFailure>;
  /** Called on the idle alarm. */
  checkIdle(): Promise<void>;
  /** Closes the document now (its requests fail with port-lost). */
  close(): Promise<void>;
}

type Settled = Extract<
  NerPortEvent,
  { type: 'warmed' | 'detected' | 'embedded' | 'failed' }
>;

interface Pending {
  readonly settle: (
    event: Settled | { type: 'failed'; code: NerErrorCode },
  ) => void;
  timer: unknown;
}

interface Connection {
  readonly port: HostPort;
  readonly threads: number;
  readonly crossOriginIsolated: boolean;
}

const RETRY_MS = 100;

export function createNerHost(deps: NerHostDeps): NerHost {
  let connection: Connection | null = null;
  let connecting: Promise<Connection> | null = null;
  let modelLoaded = false;
  let lastUse: number | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();

  const stallLimit = (): number =>
    modelLoaded ? NER_WINDOW_STALL_MS : NER_LOAD_STALL_MS;

  const failAll = (code: NerErrorCode): void => {
    for (const entry of pending.values()) {
      deps.clearTimeout(entry.timer);
      entry.settle({ type: 'failed', code });
    }
    pending.clear();
  };

  const close = async (): Promise<void> => {
    const current = connection;
    connection = null;
    modelLoaded = false;
    current?.port.disconnect();
    failAll('port-lost');
    deps.stopIdleAlarm();
    if (await deps.hasDocument()) await deps.closeDocument();
  };

  const arm = (id: number, entry: Pending): void => {
    deps.clearTimeout(entry.timer);
    entry.timer = deps.setTimeout(() => {
      if (pending.get(id) !== entry) return;
      pending.delete(id);
      entry.settle({ type: 'failed', code: 'timeout' });
      // The worker stopped making progress: start afresh next time.
      void close();
    }, stallLimit());
  };

  const onEvent = (event: NerPortEvent): void => {
    if (event.type === 'ready') return;
    if (event.type === 'progress') {
      if (event.loaded) modelLoaded = true;
      for (const [id, entry] of pending) arm(id, entry);
      return;
    }
    if (event.type === 'warmed' || event.type === 'detected')
      modelLoaded = true;
    const entry = pending.get(event.id);
    if (!entry) return;
    pending.delete(event.id);
    deps.clearTimeout(entry.timer);
    entry.settle(event);
  };

  /** Connects once to a listening document; resolves on its `ready`. */
  const attempt = (): Promise<Connection | null> =>
    new Promise((resolve) => {
      const port = deps.connect(NER_PORT);
      let ready: Connection | null = null;
      port.onMessage.addListener((message) => {
        if (!isNerPortEvent(message)) return;
        if (!ready) {
          if (message.type !== 'ready') return;
          ready = {
            port,
            threads: message.threads,
            crossOriginIsolated: message.crossOriginIsolated,
          };
          resolve(ready);
          return;
        }
        if (connection?.port === port) onEvent(message);
      });
      port.onDisconnect.addListener(() => {
        if (!ready) {
          resolve(null);
          return;
        }
        if (connection?.port === port) {
          connection = null;
          modelLoaded = false;
          failAll('port-lost');
        }
      });
    });

  const connect = (): Promise<Connection> => {
    if (connection) return Promise.resolve(connection);
    connecting ??= (async () => {
      const deadline = deps.now() + NER_OFFSCREEN_START_MS;
      if (!(await deps.hasDocument())) {
        await deps.createDocument();
        deps.startIdleAlarm();
      }
      for (;;) {
        const result = await attempt();
        if (result) {
          connection = result;
          return result;
        }
        // The document may still be starting its listener.
        if (deps.now() + RETRY_MS > deadline)
          throw new Error('offscreen document not reachable');
        await new Promise((resolve) =>
          deps.setTimeout(() => {
            resolve(undefined);
          }, RETRY_MS),
        );
      }
    })().finally(() => {
      connecting = null;
    });
    return connecting;
  };

  const request = async (
    make: (id: number) => NerPortRequest,
  ): Promise<Settled | { type: 'failed'; code: NerErrorCode }> => {
    lastUse = deps.now();
    let current: Connection;
    try {
      current = await connect();
    } catch {
      return { type: 'failed', code: 'offscreen-failed' };
    }
    const id = nextId;
    nextId += 1;
    return new Promise((settle) => {
      const entry: Pending = { settle, timer: undefined };
      pending.set(id, entry);
      arm(id, entry);
      try {
        current.port.postMessage(make(id));
      } catch {
        pending.delete(id);
        deps.clearTimeout(entry.timer);
        settle({ type: 'failed', code: 'port-lost' });
      }
    }).finally(() => {
      lastUse = deps.now();
    }) as Promise<Settled | { type: 'failed'; code: NerErrorCode }>;
  };

  return {
    detect: async (texts) => {
      const event = await request((id) => ({ type: 'detect', id, texts }));
      if (event.type === 'detected') {
        if (event.results.length !== texts.length) {
          return { status: 'error', code: 'inference-failed' };
        }
        return {
          status: 'ok',
          results: event.results,
          windows: event.windows,
          tokens: event.tokens,
          timings: event.timings,
        };
      }
      return {
        status: 'error',
        code: event.type === 'failed' ? event.code : 'inference-failed',
      };
    },
    embed: async (texts) => {
      const event = await request((id) => ({ type: 'embed', id, texts }));
      if (event.type === 'embedded') {
        if (event.vectors.length !== texts.length) {
          return { status: 'error', code: 'inference-failed' };
        }
        return { status: 'ok', vectors: event.vectors, timings: event.timings };
      }
      return {
        status: 'error',
        code: event.type === 'failed' ? event.code : 'inference-failed',
      };
    },
    warm: async () => {
      const event = await request((id) => ({ type: 'warm', id }));
      if (event.type === 'warmed' && connection) {
        return {
          status: 'ok',
          threads: connection.threads,
          crossOriginIsolated: connection.crossOriginIsolated,
          loadMs: event.loadMs,
        };
      }
      return {
        status: 'error',
        code: event.type === 'failed' ? event.code : 'port-lost',
      };
    },
    close,
    checkIdle: async () => {
      if (!(await deps.hasDocument())) {
        deps.stopIdleAlarm();
        return;
      }
      if (pending.size > 0) return;
      // After a service worker restart the last use is unknown: count from now.
      lastUse ??= deps.now();
      if (deps.now() - lastUse < NER_IDLE_CLOSE_MS) return;
      if (await deps.supportedTabOpen()) return;
      await close();
    },
  };
}
