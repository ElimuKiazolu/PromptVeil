/**
 * The content script's side of NER: sends sentences to the extension's NER
 * service (`ner.detect`, service worker → offscreen document → worker) and
 * warms the model up when the user starts writing; for concept masking
 * (FB-1.4) it asks for sentence embeddings (`ner.embed`) the same way.
 *
 * The text goes only to the extension's own service worker; replies carry
 * offsets, kinds and scores. A failure rejects with its code, so the Send or
 * write check waiting for it fails closed.
 */
import type { EmbedBatch } from '@/src/core/concepts/cache.ts';
import type { NerBatch } from '@/src/core/detect/ner/cache.ts';
import type { NerSpan } from '@/src/core/detect/ner/run.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type {
  MessagingError,
  Messenger,
  Protocol,
} from '@/src/shared/messaging.ts';
import type { NerErrorCode } from '@/src/shared/ner-protocol.ts';
import {
  NER_LOAD_STALL_MS,
  NER_OFFSCREEN_START_MS,
} from '@/src/shared/ner-constants.ts';

/**
 * Longest wait for one reply. The service worker ends a request whose
 * worker stops making progress (stall limits in ner-constants.ts) and
 * answers with a code; this only guards against a reply that never comes
 * (the service worker gone). It must stay above the slowest healthy
 * request: start, model load and a full batch on the target device.
 */
export const NER_REPLY_TIMEOUT_MS =
  NER_OFFSCREEN_START_MS + NER_LOAD_STALL_MS + 4 * 60_000;

export class NerServiceError extends Error {
  readonly code: NerErrorCode;

  constructor(code: NerErrorCode) {
    super(code);
    this.name = 'NerServiceError';
    this.code = code;
  }
}

/** A messaging failure as an NER code (no receiver: NER is not in this build). */
function codeOf(error: MessagingError): NerErrorCode {
  if (error === 'no-receiver') return 'unavailable';
  if (error === 'timeout') return 'timeout';
  return 'port-lost';
}

export interface NerClient {
  readonly batch: NerBatch;
  /** Sentence embeddings (FB-1.4), one per text. */
  readonly embed: EmbedBatch;
  /** Loads the model ahead of the first Send (once while it stays loaded). */
  warm(): void;
}

export function createNerClient(
  messenger: Pick<Messenger<Protocol>, 'send'>,
  clock: () => number,
): NerClient {
  let warming: Promise<void> | null = null;
  return {
    batch: async (texts) => {
      const started = clock();
      const result = await messenger.send(
        'ner.detect',
        { texts },
        { timeoutMs: NER_REPLY_TIMEOUT_MS },
      );
      const code = !result.ok
        ? codeOf(result.error)
        : result.value.status === 'error'
          ? result.value.code
          : null;
      if (code !== null || !result.ok || result.value.status !== 'ok') {
        const failure = code ?? 'inference-failed';
        devlog('ner.failed', { reason: failure });
        throw new NerServiceError(failure);
      }
      const { results } = result.value;
      if (results.length !== texts.length) {
        devlog('ner.failed', { reason: 'inference-failed' });
        throw new NerServiceError('inference-failed');
      }
      devlog('ner.batch', { count: texts.length, ms: clock() - started });
      return results.map((entry): readonly NerSpan[] => entry.spans);
    },
    embed: async (texts) => {
      const started = clock();
      const result = await messenger.send(
        'ner.embed',
        { texts },
        { timeoutMs: NER_REPLY_TIMEOUT_MS },
      );
      if (!result.ok || result.value.status !== 'ok') {
        const failure = !result.ok
          ? codeOf(result.error)
          : result.value.status === 'error'
            ? result.value.code
            : 'inference-failed';
        devlog('ner.failed', { reason: failure });
        throw new NerServiceError(failure);
      }
      const { vectors } = result.value;
      if (vectors.length !== texts.length) {
        devlog('ner.failed', { reason: 'inference-failed' });
        throw new NerServiceError('inference-failed');
      }
      devlog('ner.embed', { count: texts.length, ms: clock() - started });
      return vectors.map((vector) => Float32Array.from(vector));
    },
    warm() {
      warming ??= messenger
        .send('ner.warm', {}, { timeoutMs: NER_REPLY_TIMEOUT_MS })
        .then((result) => {
          if (result.ok && result.value.status === 'ok') {
            devlog('ner.warmed', { ms: result.value.loadMs });
            return;
          }
          // The next warm-up (or Send) tries again.
          warming = null;
          devlog('ner.warm-failed', {
            reason: result.ok
              ? result.value.status === 'error'
                ? result.value.code
                : 'inference-failed'
              : codeOf(result.error),
          });
        });
    },
  };
}
