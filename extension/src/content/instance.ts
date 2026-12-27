import type { SiteAdapter } from '@/src/adapters/types.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type {
  StandInMapping,
  StandInSource,
} from '@/src/core/restore/index.ts';
import { startDraftPrepass } from './draft-prepass.ts';
import {
  installInterceptor,
  type Interceptor,
  type PromptTransform,
  type SendStatus,
} from './interceptor.ts';
import type { NetBridge } from './net-bridge.ts';
import { startRestorer, type RestoredText } from './restorer.ts';
import { startTitleRestorer, type TitleRestorer } from './title-restorer.ts';
import { installSendGuard } from './send-guard.ts';
import { INSTANCE_STARTED_EVENT } from './send-events.ts';
import { assistHooks } from './assist-hooks.ts';

/** Background analysis of drafts (see src/core/draft/analyzer.ts). */
export interface DraftHooks {
  /** Analyses the draft in `editor` ahead of its Send. */
  prepare(text: string, editor: Element): Promise<void>;
  /** The draft in `editor` is empty now, or the editor is gone. */
  emptied?(editor: Element): void;
  /** Forget cached results (they hold real values). */
  clear(): void;
  /** clear(), for good: the instance is over. */
  dispose(): void;
}

/** The tab's vault session (see vault-session.ts) as the instance runs it. */
export interface InstanceSession {
  /** Starts following the conversation (URL, notices) until `signal` aborts. */
  start(signal: AbortSignal): void;
  /** Forget real values: the page is hidden. */
  clear(): void;
  /** The page is shown again from the back/forward cache. */
  resume(): void;
  /** The instance is over. */
  dispose(): void;
}

export interface InstanceOptions {
  adapter: SiteAdapter;
  transform: PromptTransform;
  /** Stand-in mappings used to show real values in the conversation. */
  source: StandInSource;
  /** Channel to the request safety net; nothing is sent or shown without it. */
  net: NetBridge;
  /** Reads state private to this script's world (the extension runtime). */
  isContextValid: () => boolean;
  /** Aborted by the content-script framework when it invalidates us. */
  signal: AbortSignal;
  /** Analyses drafts while they are written, so Send finds the work done. */
  draft?: DraftHooks;
  /** The conversation's mappings in the vault. */
  session?: InstanceSession;
  /** Told each settled reply's text (cross-chat stand-in lookup). */
  onReplySettled?: (text: string) => void;
  /**
   * Chat titles (sidebar, header): looked up in the site's conversations
   * and restored (P8.4). `ready` receives the restorer once it runs.
   */
  titles?: {
    lookup: (
      texts: readonly string[],
    ) => Promise<(StandInMapping | 'ambiguous' | null)[]>;
    ready?: (restorer: TitleRestorer) => void;
  };
  /** True while the user paused PromptVeil for this site. */
  isPaused?: () => boolean;
  /** Each send's progress (the status mark). */
  onStatus?: (status: SendStatus) => void;
  /** Receives the interceptor (Review panel sends). */
  onInterceptor?: (interceptor: Interceptor) => void;
  /** The instance stopped (orphaned after an extension reload, replaced). */
  onStopped?: (reason: 'orphaned' | 'superseded') => void;
  /** Receives what the restorer writes (tooltips), once it runs. */
  onRestorer?: (restored: RestoredText) => void;
  target?: Window;
  heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 2000;

/**
 * Runs one content-script instance: the send interceptor and the restorer
 * while the extension context is alive, and the block-only guard once it is
 * not (an orphan stops restoring too). Sending and restoring both require the
 * request safety net to be confirmed.
 *
 * Old and new instances do not share a world after an extension reload or
 * update, so the only way out of the guard is a page reload. Signals the page
 * can see or forge are only ever allowed to switch to the guard.
 */
export function startInstance({
  adapter,
  transform,
  source,
  net,
  isContextValid,
  signal,
  draft,
  session,
  onReplySettled,
  titles,
  isPaused,
  onStatus,
  onInterceptor,
  onStopped,
  onRestorer,
  target = window,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
}: InstanceOptions): void {
  const controller = new AbortController();
  let stopped = false;

  // Detects an orphaned instance even when nobody sends anything.
  const heartbeat = setInterval(() => {
    if (!isContextValid()) stop('orphaned');
  }, heartbeatMs);

  const stop = (reason: 'orphaned' | 'superseded'): void => {
    if (stopped) return;
    stopped = true;
    controller.abort();
    clearInterval(heartbeat);
    draft?.dispose();
    session?.dispose();
    devlog(reason === 'orphaned' ? 'instance.orphaned' : 'instance.superseded');
    installSendGuard(adapter, target);
    onStopped?.(reason);
  };

  const interceptor = installInterceptor({
    adapter,
    // The net learns every new mapping before the masked text is written
    // back, so no request can carry a masked value it does not know.
    transform: async (text, request) => {
      const masked = await transform(text, request);
      net.sync(source.mappings());
      return masked;
    },
    signal: controller.signal,
    isContextValid,
    onOrphaned: () => {
      stop('orphaned');
    },
    isNetReady: () => net.isReady(),
    // The message request's prompt field identifies itself by this text.
    beforeSend: (text) => {
      net.expectPrompt(text);
      // Development builds: the assisted live checks hear what was sent.
      if (import.meta.env.DEV) assistHooks.sent?.(text);
    },
    ...(isPaused === undefined ? {} : { isPaused }),
    ...(onStatus === undefined ? {} : { onStatus }),
    target,
  });
  onInterceptor?.(interceptor);

  if (draft !== undefined) {
    startDraftPrepass({
      adapter,
      prepare: (text, editor) => draft.prepare(text, editor),
      emptied: (editor) => draft.emptied?.(editor),
      signal: controller.signal,
      target,
    });
    // Cached analyses hold real values; drop them when the page is hidden
    // (navigation, or the back/forward cache).
    target.addEventListener(
      'pagehide',
      () => {
        draft.clear();
      },
      { signal: controller.signal },
    );
  }

  if (session !== undefined) {
    session.start(controller.signal);
    // Loaded real values are held only while the page is shown.
    target.addEventListener(
      'pagehide',
      () => {
        session.clear();
      },
      { signal: controller.signal },
    );
    target.addEventListener(
      'pageshow',
      (event) => {
        if (event.persisted) session.resume();
      },
      { signal: controller.signal },
    );
  }

  // Real values go back into the page only while the net guards requests.
  net.onReady(() => {
    if (stopped) return;
    // Mappings loaded before the net was ready reach it first.
    net.sync(source.mappings());
    const restored = startRestorer({
      adapter,
      source,
      signal: controller.signal,
      root: target.document.documentElement,
      ...(onReplySettled === undefined ? {} : { onSettled: onReplySettled }),
    });
    onRestorer?.(restored);
    if (adapter.titleSurfaces !== undefined && titles !== undefined) {
      titles.ready?.(
        startTitleRestorer({
          surfaces: adapter.titleSurfaces,
          source,
          lookup: titles.lookup,
          signal: controller.signal,
          root: target.document.documentElement,
        }),
      );
    }
  });

  signal.addEventListener(
    'abort',
    () => {
      stop(isContextValid() ? 'superseded' : 'orphaned');
    },
    { once: true },
  );

  // Retire if another instance starts in this tab, so at most one instance
  // ever intercepts. Our own announcement is ignored.
  let announcing = false;
  target.addEventListener(
    INSTANCE_STARTED_EVENT,
    () => {
      if (!announcing) stop('superseded');
    },
    { signal: controller.signal },
  );
  announcing = true;
  target.dispatchEvent(new Event(INSTANCE_STARTED_EVENT));
  announcing = false;

  if (signal.aborted) {
    stop(isContextValid() ? 'superseded' : 'orphaned');
    return;
  }
  devlog('instance.ready');
}
