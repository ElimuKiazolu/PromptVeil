/**
 * The NER offscreen document's logic (TR-N1): owns the model worker and
 * serves the service worker over one port.
 *
 * - Only the service worker may connect (port name NER_PORT, sender is this
 *   extension's background script, no tab). The document registers no
 *   runtime message listener, so other runtime messages never reach it.
 * - The worker is started on the first request and kept (the model stays
 *   warm) while the document lives. A worker that crashes is terminated, its
 *   requests fail with `worker-crashed`, and the next request starts a new
 *   one.
 * - Worker events are relayed to the current port. If the service worker
 *   went away, its requests are failed on its side (port-lost); the
 *   document keeps the model loaded for the next connection.
 */
import {
  NER_PORT,
  isNerPortRequest,
  type NerPortEvent,
  type NerPortRequest,
} from '../shared/ner-protocol.ts';
import {
  isNerWorkerEvent,
  type NerWorkerEvent,
  type NerWorkerInit,
} from './ner-worker-protocol.ts';

/** The parts of a runtime Port this document uses. */
export interface PortLike {
  readonly name: string;
  readonly sender?: { id?: string; url?: string; tab?: unknown };
  postMessage(message: unknown): void;
  disconnect(): void;
  readonly onMessage: {
    addListener(listener: (message: unknown) => void): void;
  };
  readonly onDisconnect: { addListener(listener: () => void): void };
}

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void;
  addEventListener(type: 'error' | 'messageerror', listener: () => void): void;
}

export interface NerDocumentDeps {
  readonly runtime: {
    readonly id: string | undefined;
    getURL(path: string): string;
    readonly onConnect: {
      addListener(listener: (port: PortLike) => void): void;
    };
  };
  createWorker(): WorkerLike;
  readonly init: Omit<NerWorkerInit, 'type'>;
  readonly crossOriginIsolated: boolean;
}

export interface NerDocument {
  /** Requests sent to the worker and not answered yet (for tests). */
  readonly inFlight: () => number;
}

export function startNerDocument(deps: NerDocumentDeps): NerDocument {
  const backgroundUrl = deps.runtime.getURL('background.js');
  let port: PortLike | null = null;
  let worker: WorkerLike | null = null;
  const inFlight = new Set<number>();

  const send = (event: NerPortEvent): void => {
    port?.postMessage(event);
  };

  const crashed = (): void => {
    if (!worker) return;
    worker.terminate();
    worker = null;
    for (const id of inFlight)
      send({ type: 'failed', id, code: 'worker-crashed' });
    inFlight.clear();
  };

  const onWorkerEvent = (event: NerWorkerEvent): void => {
    switch (event.type) {
      case 'crashed':
        crashed();
        return;
      case 'progress':
        send(event);
        return;
      case 'warmed':
      case 'detected':
      case 'embedded':
      case 'failed':
        if (!inFlight.delete(event.id)) return;
        send(event);
        return;
    }
  };

  const ensureWorker = (): WorkerLike => {
    if (worker) return worker;
    const created = deps.createWorker();
    worker = created;
    created.addEventListener('message', (event) => {
      if (worker !== created) return;
      if (isNerWorkerEvent(event.data)) onWorkerEvent(event.data);
      else crashed();
    });
    const fail = (): void => {
      if (worker === created) crashed();
    };
    created.addEventListener('error', fail);
    created.addEventListener('messageerror', fail);
    created.postMessage({ type: 'init', ...deps.init } satisfies NerWorkerInit);
    return created;
  };

  const onRequest = (request: NerPortRequest): void => {
    inFlight.add(request.id);
    try {
      ensureWorker().postMessage(request);
    } catch {
      inFlight.delete(request.id);
      send({ type: 'failed', id: request.id, code: 'worker-crashed' });
    }
  };

  deps.runtime.onConnect.addListener((candidate) => {
    const sender = candidate.sender;
    if (
      candidate.name !== NER_PORT ||
      sender === undefined ||
      deps.runtime.id === undefined ||
      sender.id !== deps.runtime.id ||
      sender.tab !== undefined ||
      sender.url !== backgroundUrl
    ) {
      return;
    }
    // One service worker at a time: a new connection replaces the old one.
    port?.disconnect();
    port = candidate;
    candidate.onDisconnect.addListener(() => {
      if (port === candidate) port = null;
    });
    candidate.onMessage.addListener((message) => {
      if (port !== candidate) return;
      if (isNerPortRequest(message)) onRequest(message);
    });
    send({
      type: 'ready',
      threads: deps.init.threads,
      crossOriginIsolated: deps.crossOriginIsolated,
    });
  });

  return { inFlight: () => inFlight.size };
}

/**
 * Threads for ONNX Runtime: one less than the CPU threads (the page and the
 * browser keep one), at most 4, and 1 without cross-origin isolation
 * (SharedArrayBuffer is needed for more). Provisional until the Celeron run.
 * `requested` (development builds' thread comparisons) replaces the rule,
 * up to the CPU threads, still 1 without isolation.
 */
export function nerThreads(
  hardwareConcurrency: number,
  isolated: boolean,
  requested: number | null = null,
): number {
  if (!isolated) return 1;
  if (requested !== null) {
    const cores = Number.isFinite(hardwareConcurrency)
      ? Math.floor(hardwareConcurrency)
      : 1;
    return Math.min(Math.max(1, cores), Math.max(1, Math.floor(requested)));
  }
  const cores = Number.isFinite(hardwareConcurrency)
    ? Math.floor(hardwareConcurrency)
    : 1;
  return Math.min(4, Math.max(1, cores - 1));
}
