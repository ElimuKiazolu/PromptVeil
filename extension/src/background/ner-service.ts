/**
 * Wires the NER host to the browser: the offscreen document, the port, the
 * idle alarm, supported tabs, and the `ner.detect` / `ner.warm` handlers.
 *
 * Senders (like the vault): a top-level frame of a supported site's tab, and
 * in the NER development build also its test page.
 */
import { devlog } from '@/src/shared/devlog.ts';
import type {
  MessageSenderLike,
  Messenger,
  Protocol,
} from '@/src/shared/messaging.ts';
import { NER_OFFSCREEN_PAGE } from '@/src/shared/ner-model.ts';
import type { NerErrorCode, NerFailure } from '@/src/shared/ner-protocol.ts';
import { createNerHost, NER_IDLE_ALARM, type NerHost } from './ner-host.ts';
import { senderSite, VAULT_SITE_TABS } from './sites.ts';

const FORBIDDEN: NerFailure = { status: 'error', code: 'forbidden' };

export interface NerServiceOptions {
  /** Extension pages (besides site tabs) that may use NER, e.g. a test page. */
  readonly extensionPages?: readonly string[];
  /**
   * Development builds only: a failure to answer detect requests with
   * instead of running the model (browser checks of fail-closed sends).
   */
  readonly forcedFailure?: () => NerErrorCode | null;
  /** Development builds only: the thread count new documents use. */
  readonly threads?: () => number | null;
}

export function startNerService(
  messenger: Messenger<Protocol>,
  options: NerServiceOptions = {},
): NerHost {
  const root = browser.runtime.getURL('/');
  const pageUrl = new URL(NER_OFFSCREEN_PAGE, root).href;
  const pages = (options.extensionPages ?? []).map(
    (path) => new URL(path, root).href,
  );

  const host = createNerHost({
    hasDocument: async () => {
      const contexts = await browser.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
      });
      return contexts.some(
        (context) =>
          context.documentUrl === pageUrl ||
          context.documentUrl?.startsWith(`${pageUrl}?`) === true,
      );
    },
    createDocument: () =>
      browser.offscreen.createDocument({
        url: (() => {
          const threads = options.threads?.() ?? null;
          return threads === null
            ? pageUrl
            : `${pageUrl}?threads=${threads.toString()}`;
        })(),
        reasons: ['WORKERS'],
        justification: 'Runs the on-device model that finds names in prompts.',
      }),
    closeDocument: () => browser.offscreen.closeDocument(),
    connect: (name) => browser.runtime.connect({ name }),
    supportedTabOpen: async () => {
      const tabs = await browser.tabs.query({ url: [...VAULT_SITE_TABS] });
      return tabs.length > 0;
    },
    startIdleAlarm: () => {
      void browser.alarms.create(NER_IDLE_ALARM, { periodInMinutes: 1 });
    },
    stopIdleAlarm: () => {
      void browser.alarms.clear(NER_IDLE_ALARM);
    },
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => {
      if (typeof handle === 'number') clearTimeout(handle);
    },
  });

  const allowed = (sender: MessageSenderLike): boolean => {
    if (senderSite(sender) !== null) return true;
    // An extension page's URL (chrome-extension://<this id>/…) can only be
    // this extension's own page, whether or not it is open in a tab.
    return (
      sender.url !== undefined &&
      pages.some(
        (page) =>
          sender.url === page || sender.url?.startsWith(`${page}?`) === true,
      )
    );
  };

  messenger.handle('ner.detect', async (request, sender) => {
    if (!allowed(sender)) {
      devlog('ner.forbidden');
      return FORBIDDEN;
    }
    const forced = options.forcedFailure?.() ?? null;
    const result =
      forced === null
        ? await host.detect(request.texts)
        : ({ status: 'error', code: forced } satisfies NerFailure);
    if (result.status === 'error')
      devlog('ner.failed', { reason: result.code });
    return result;
  });
  messenger.handle('ner.embed', async (request, sender) => {
    if (!allowed(sender)) {
      devlog('ner.forbidden');
      return FORBIDDEN;
    }
    const forced = options.forcedFailure?.() ?? null;
    const result =
      forced === null
        ? await host.embed(request.texts)
        : ({ status: 'error', code: forced } satisfies NerFailure);
    if (result.status === 'error')
      devlog('ner.failed', { reason: result.code });
    return result;
  });
  messenger.handle('ner.warm', async (_request, sender) => {
    if (!allowed(sender)) {
      devlog('ner.forbidden');
      return FORBIDDEN;
    }
    return host.warm();
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === NER_IDLE_ALARM) void host.checkIdle();
  });
  return host;
}
