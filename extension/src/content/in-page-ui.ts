/**
 * The in-page layer of a site's tab (P9): the status mark next to the
 * composer, the Review panel, the bundled font. Site-agnostic: it reads the
 * composer through the adapter and hears about sends from the interceptor.
 *
 * Nothing here is on the send path's critical part: the mark changes state
 * from the interceptor's callbacks, and the panel opens only when the
 * pipeline asks for it.
 */
import type { SiteAdapter } from '@/src/adapters/types.ts';
import type { ReviewAnswer, ReviewRequest } from '@/src/core/review/types.ts';
import type { StandInCheck } from '@/src/core/surrogate/own.ts';
import type { ReviewItem } from '@/src/core/review/types.ts';
import { typeLabel } from '@/src/core/notice/text.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type { PolicySaveRequest } from '@/src/shared/policy-protocol.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import { loadLayerFont, randomFamilyName } from '@/src/ui/layer/font.ts';
import { uiHost, type UiHost } from '@/src/ui/layer/host.ts';
import {
  createStatusMark,
  type MarkState,
  type StatusMark,
} from '@/src/ui/mark/mark.ts';
import {
  closeReviewPanel,
  isReviewOpen,
  openReviewPanel,
} from '@/src/ui/review/panel.ts';
import type { Interceptor, SendStatus } from './interceptor.ts';

/** A blocked send's mark shows this long, then the mark is back to on. */
const BLOCKED_MS = 8_000;

export interface InPageUiOptions {
  readonly adapter: SiteAdapter;
  readonly site: SiteId;
  readonly siteName: string;
  readonly signal: AbortSignal;
  /** Checks an own stand-in (format rules and collisions). */
  readonly check: (item: ReviewItem, standIn: string) => StandInCheck;
  /** Stores the rules a Review send makes. */
  readonly save: (rules: readonly PolicySaveRequest[]) => Promise<void>;
  /** chrome.runtime.getURL, for the bundled font. */
  readonly urlOf: (path: string) => string;
}

export interface InPageUi {
  /** The pipeline's Review hook. */
  review(request: ReviewRequest): Promise<ReviewAnswer | null>;
  /** The interceptor's send status. */
  status(status: SendStatus): void;
  /** How many values the pipeline masked in the send now finishing. */
  masked(count: number): void;
  /** The site is paused (settings) or not. */
  paused(paused: boolean): void;
  /** The instance stopped: nothing is protected in this tab any more. */
  stopped(): void;
  /** The interceptor, for sends from the mark and the shortcut. */
  useInterceptor(interceptor: Interceptor): void;
}

/** The composer form the layer sits next to. */
function composerAnchor(adapter: SiteAdapter): Element | null {
  const editor = adapter.getMainComposer()?.getEditor() ?? null;
  return editor?.closest('form') ?? editor;
}

export function startInPageUi(options: InPageUiOptions): InPageUi {
  const { adapter, signal } = options;
  const host: UiHost = uiHost();
  let interceptor: Interceptor | null = null;
  let isPaused = false;
  let isStopped = false;
  let lastMasked = 0;
  let blockedTimer: ReturnType<typeof setTimeout> | null = null;

  // The brand typeface from the package; the system font until it loads.
  void loadLayerFont({
    doc: document,
    urlOf: options.urlOf,
    fetch: (url) => fetch(url),
    familyName: () =>
      randomFamilyName((bytes) => crypto.getRandomValues(bytes)),
  }).then((family) => {
    host.setFont(family);
    devlog('ui.font', { reason: family === null ? 'off' : 'on' });
  });

  const openForDraft = (): void => {
    if (isReviewOpen() || isStopped) return;
    const composer = adapter.getMainComposer();
    if (composer === null || interceptor === null) return;
    interceptor.reviewSend(composer);
  };

  let mark: StatusMark | null = null;
  const setMark = (state: MarkState): void => {
    if (blockedTimer !== null) clearTimeout(blockedTimer);
    blockedTimer = null;
    mark?.set(state);
    devlog('ui.mark', { state: state.kind });
    if (state.kind === 'blocked') {
      blockedTimer = setTimeout(() => {
        blockedTimer = null;
        if (mark?.state().kind === 'blocked') rest();
      }, BLOCKED_MS);
    }
  };
  /** The state with nothing happening. */
  const rest = (): void => {
    setMark(
      isStopped
        ? { kind: 'error' }
        : isPaused
          ? { kind: 'paused' }
          : { kind: 'protecting' },
    );
  };

  mark = createStatusMark({
    host,
    anchor: () => composerAnchor(adapter),
    siteName: options.siteName,
    onActivate: openForDraft,
  });

  // Alt+Shift+P in a composer: review this draft before sending it.
  window.addEventListener(
    'keydown',
    (event) => {
      if (
        !event.isTrusted ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.code !== 'KeyP'
      ) {
        return;
      }
      if (adapter.composerFor(event.target) === null) return;
      event.preventDefault();
      event.stopPropagation();
      openForDraft();
    },
    { capture: true, signal },
  );

  signal.addEventListener(
    'abort',
    () => {
      closeReviewPanel();
      mark?.dispose();
      mark = null;
    },
    { once: true },
  );

  return {
    async review(request) {
      // The mark rests while the user decides.
      rest();
      devlog('review.shown', { count: request.items.length });
      const answer = await openReviewPanel(request, {
        host,
        anchor: () => composerAnchor(adapter),
        site: options.site,
        siteName: options.siteName,
        typeLabel: (item) =>
          typeLabel({
            type: item.item.type,
            subtype: item.item.subtype,
            count: 1,
          }),
        check: options.check,
        save: options.save,
      });
      devlog(answer === null ? 'review.cancelled' : 'review.sent');
      if (answer !== null) setMark({ kind: 'checking' });
      return answer;
    },
    status(status) {
      if (isStopped) return;
      switch (status.kind) {
        case 'checking':
          lastMasked = 0;
          setMark({ kind: 'checking' });
          break;
        case 'sent':
          if (status.masked && lastMasked > 0) {
            setMark({ kind: 'masked', count: lastMasked });
          } else rest();
          break;
        case 'cancelled':
          rest();
          break;
        case 'blocked':
          setMark(
            status.reason === 'context-invalidated' ||
              status.reason === 'net-missing'
              ? { kind: 'error' }
              : { kind: 'blocked' },
          );
          break;
      }
    },
    masked(count) {
      lastMasked = count;
    },
    paused(paused) {
      isPaused = paused;
      if (mark?.state().kind !== 'checking') rest();
    },
    stopped() {
      isStopped = true;
      closeReviewPanel();
      rest();
    },
    useInterceptor(next) {
      interceptor = next;
    },
  };
}
