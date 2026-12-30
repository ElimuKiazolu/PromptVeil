import {
  AdapterError,
  type Composer,
  type SiteAdapter,
} from '@/src/adapters/types.ts';
import { devlog, type DevReason } from '@/src/shared/devlog.ts';
import { SEND_EVENT_TYPES, sendEventComposer } from './send-events.ts';

/** What a send asks of the transform. */
export interface SendRequest {
  /** The user asked to review it first (status mark, shortcut). */
  readonly review: boolean;
}

export type PromptTransform = (
  text: string,
  request: SendRequest,
) => string | Promise<string>;

/** How a send went, for the status mark (codes only). */
export type SendStatus =
  | { readonly kind: 'checking' }
  | { readonly kind: 'sent'; readonly masked: boolean }
  | { readonly kind: 'blocked'; readonly reason: DevReason }
  | { readonly kind: 'cancelled' };

/** Thrown by a transform when the user closed the Review panel. */
export function isCancellation(error: unknown): boolean {
  return error instanceof Error && error.name === 'ReviewCancelled';
}

export interface Interceptor {
  /**
   * Starts a send of `composer`'s prompt with the Review panel first (the
   * status mark, the shortcut); false when nothing can be sent now.
   */
  reviewSend(composer: Composer): boolean;
}

export interface InterceptorOptions {
  adapter: SiteAdapter;
  transform: PromptTransform;
  /** Removes every listener when aborted. */
  signal: AbortSignal;
  /** False once the extension context is gone; checked before every send. */
  isContextValid: () => boolean;
  /** Called when a send finds the extension context gone. */
  onOrphaned: () => void;
  /** False until the request safety net is confirmed; sends are blocked. */
  isNetReady: () => boolean;
  /**
   * Called with the text about to be sent (as the editor holds it, masked
   * or unchanged), right before the site's own send control.
   */
  beforeSend?: (text: string) => void;
  /** True while the user paused PromptVeil for this site (sends pass). */
  isPaused?: () => boolean;
  /** Each send's progress, for the status mark. */
  onStatus?: (status: SendStatus) => void;
  target?: Window;
}

class SendAbort extends Error {
  readonly reason: DevReason;

  constructor(reason: DevReason) {
    super(reason);
    this.name = 'SendAbort';
    this.reason = reason;
  }
}

function reasonOf(error: unknown): DevReason {
  if (error instanceof SendAbort) return error.reason;
  if (error instanceof AdapterError) return error.code;
  return 'unexpected-error';
}

function block(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

/**
 * Holds every user send from any composer (the main one or an edit box),
 * runs `transform` on its prompt, writes the result back into that same
 * editor and then sends it through that composer's own control.
 *
 * The event handler itself only runs synchronous checks, snapshots the prompt
 * and blocks the event; the transform, write and send run in a later task.
 *
 * Fails closed: if any step throws, or the request safety net is not
 * confirmed, nothing is sent and the editor keeps the user's original text. Once a send has gone through, the editor is never
 * touched again, so text the site keeps queued stays masked.
 */
export function installInterceptor({
  adapter,
  transform,
  signal,
  isContextValid,
  onOrphaned,
  isNetReady,
  beforeSend,
  isPaused = () => false,
  onStatus,
  target = window,
}: InterceptorOptions): Interceptor {
  let busy = false;
  // Set only while our own triggerSend runs, so that send passes through.
  let sendingOurselves = false;

  const send = (composer: Composer): void => {
    if (signal.aborted) throw new SendAbort('context-invalidated');
    if (!isContextValid()) {
      onOrphaned();
      throw new SendAbort('context-invalidated');
    }
    sendingOurselves = true;
    try {
      composer.triggerSend();
    } finally {
      sendingOurselves = false;
    }
  };

  const restore = async (
    composer: Composer,
    original: string,
  ): Promise<void> => {
    try {
      if (composer.readPrompt() !== original) {
        await composer.writePrompt(original);
      }
    } catch (error) {
      devlog('send.blocked', { reason: 'restore-failed', error });
    }
  };

  const process = async (
    composer: Composer,
    original: string,
    started: number,
    review: boolean,
  ): Promise<void> => {
    let edited = false;
    onStatus?.({ kind: 'checking' });
    try {
      let masked: string;
      try {
        masked = await transform(original, { review });
      } catch (error) {
        if (error instanceof SendAbort) throw error;
        if (isCancellation(error)) {
          // Closed without sending: the prompt stays as typed.
          devlog('send.cancelled', { reason: 'cancelled' });
          onStatus?.({ kind: 'cancelled' });
          return;
        }
        // Names the cause in dev logs (error names only), then blocks.
        devlog('transform.failed', { error });
        throw new SendAbort(
          !(error instanceof Error)
            ? 'transform-failed'
            : error.name === 'ConceptBlockedError'
              ? 'concept-blocked'
              : error.name === 'PolicyError' ||
                  error.name === 'ConceptListError'
                ? 'policy-failed'
                : 'transform-failed',
        );
      }
      if (composer.readPrompt() !== original) {
        throw new SendAbort('prompt-changed');
      }
      const writing = performance.now();
      if (masked !== original) {
        edited = true;
        await composer.writePrompt(masked);
      }
      const written = performance.now();
      beforeSend?.(composer.readPrompt());
      send(composer);
      devlog(edited ? 'send.masked' : 'send.passthrough', {
        // From the intercepted key or click to the send.
        timings: { write: written - writing, total: written - started },
      });
      onStatus?.({ kind: 'sent', masked: edited });
    } catch (error) {
      const reason = reasonOf(error);
      devlog('send.blocked', { reason, error });
      onStatus?.({ kind: 'blocked', reason });
      if (edited) await restore(composer, original);
    }
  };

  /** Runs a send in a later task; one at a time. */
  const start = (composer: Composer, original: string, review: boolean) => {
    devlog('send.intercepted');
    busy = true;
    const started = performance.now();
    setTimeout(() => {
      void process(composer, original, started, review).finally(() => {
        busy = false;
      });
    }, 0);
  };

  const onSendEvent = (event: Event): void => {
    if (sendingOurselves) return;
    // The send belongs to exactly one composer (main or an edit box).
    const composer = sendEventComposer(adapter, event);
    if (!composer) return;

    if (busy) {
      block(event);
      devlog('send.ignored-busy');
      return;
    }

    if (!isContextValid()) {
      block(event);
      devlog('send.blocked', { reason: 'context-invalidated' });
      onOrphaned();
      return;
    }

    // Paused by the user (settings): the site sends as usual.
    if (isPaused()) {
      devlog('send.paused', { reason: 'paused' });
      return;
    }

    if (!isNetReady()) {
      block(event);
      devlog('send.blocked', { reason: 'net-missing' });
      onStatus?.({ kind: 'blocked', reason: 'net-missing' });
      return;
    }

    let original: string;
    try {
      original = composer.readPrompt();
    } catch (error) {
      block(event);
      devlog('send.blocked', { reason: reasonOf(error), error });
      return;
    }
    // Nothing to protect; let the site handle it as usual.
    if (original.trim() === '') return;

    block(event);
    start(composer, original, false);
  };

  for (const type of SEND_EVENT_TYPES) {
    target.addEventListener(type, onSendEvent, { capture: true, signal });
  }

  return {
    reviewSend(composer) {
      if (busy || signal.aborted || isPaused()) return false;
      if (!isContextValid()) {
        onOrphaned();
        return false;
      }
      if (!isNetReady()) return false;
      let original: string;
      try {
        original = composer.readPrompt();
      } catch {
        return false;
      }
      if (original.trim() === '') return false;
      start(composer, original, true);
      return true;
    },
  };
}
