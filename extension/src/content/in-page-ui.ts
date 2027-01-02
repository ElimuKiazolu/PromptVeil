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
import { devlog, type DevReason } from '@/src/shared/devlog.ts';
import type { PolicySaveRequest } from '@/src/shared/policy-protocol.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import { loadLayerFont, randomFamilyName } from '@/src/ui/layer/font.ts';
import { uiHost, type UiHost } from '@/src/ui/layer/host.ts';
import type { WarningText } from '@/src/core/files/warning.ts';
import {
  openUploadWarning,
  type UploadWarning,
} from '@/src/ui/upload/warning.ts';
import {
  createStatusMark,
  type BlockCause,
  type MarkState,
  type StatusMark,
} from '@/src/ui/mark/mark.ts';
import {
  closeReviewPanel,
  isReviewOpen,
  openReviewPanel,
} from '@/src/ui/review/panel.ts';
import type { Interceptor, SendStatus } from './interceptor.ts';
import type { MaskedEntry } from '@/src/core/pipeline.ts';
import { createSummary } from '@/src/ui/mark/summary.ts';
import { createOffer } from '@/src/ui/mark/offer.ts';
import type { RestoredText } from './restorer.ts';
import type { RiskLevel } from '@/src/core/risk/score.ts';
import { startRestoredTips } from './restored-tips.ts';
import { startRealValuesView } from './real-values.ts';
import type { StandInSource } from '@/src/core/restore/index.ts';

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
  /** The label of the user's concept a sentence is about (FB-1.4). */
  readonly conceptLabel?: (id: string) => string | undefined;
  /** chrome.runtime.getURL, for the bundled font. */
  readonly urlOf: (path: string) => string;
  /** Tooltips on restored values switched on (settings). */
  readonly tooltips: () => boolean;
  /** The site's active work profile's name (shown in the mark). */
  readonly profileName: () => string;
}

export interface InPageUi {
  /** The pipeline's Review hook. */
  review(request: ReviewRequest): Promise<ReviewAnswer | null>;
  /** The interceptor's send status. */
  status(status: SendStatus): void;
  /** How many values the pipeline masked in the send now finishing, and its risk. */
  masked(count: number, risk?: RiskLevel): void;
  /** The site is paused (settings) or not. */
  paused(paused: boolean): void;
  /** The instance stopped: nothing is protected in this tab any more. */
  stopped(): void;
  /** The interceptor, for sends from the mark and the shortcut. */
  useInterceptor(interceptor: Interceptor): void;
  /** What the restorer writes, for the restored-value tooltips. */
  useRestored(restored: RestoredText, source: StandInSource): void;
  /** The values the send now finishing masked (types and stand-ins). */
  lastSend(entries: readonly MaskedEntry[]): void;
  /** The net stopped a request on this page. */
  requestBlocked(): void;
  /** After "Mask selected text": offers "Always mask this". */
  offerAlways(standIn: string, always: () => Promise<void>): void;
  /** The upload guard's warning for files the user added (1.0.2). */
  uploadWarning(text: WarningText): UploadWarning;
  /** What the popup shows of this tab (types and stand-ins only). */
  state(): {
    lastSend: readonly MaskedEntry[] | null;
    blockedRequests: number;
    working: boolean;
  };
}

/** A blocked send's reason code in the mark's terms. */
export function blockCause(reason: DevReason): BlockCause {
  switch (reason) {
    case 'send-button-stop':
      return 'busy';
    case 'prompt-changed':
      return 'changed';
    case 'write-mismatch':
    case 'editor-missing':
    case 'send-button-missing':
    case 'send-button-disabled':
    case 'send-failed':
      return 'handoff';
    case 'policy-failed':
      return 'rules';
    case 'concept-blocked':
      return 'topic';
    default:
      return 'check';
  }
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
  let lastRisk: 'medium' | 'high' | undefined;
  let blockedTimer: ReturnType<typeof setTimeout> | null = null;

  const summary = createSummary(host);
  const offer = createOffer(host);
  /** The last send's values (null before any); stand-ins and types only. */
  let lastEntries: readonly MaskedEntry[] | null = null;
  let pendingEntries: readonly MaskedEntry[] = [];
  let blockedRequests = 0;
  const showSummary = (): void => {
    const button = mark?.element() ?? null;
    summary.open(
      {
        entries:
          lastEntries === null
            ? null
            : lastEntries.map((entry) => ({
                type: typeLabel({ type: entry.type, subtype: null, count: 1 }),
                standIn: entry.standIn,
              })),
        blocked: blockedRequests,
        siteName: options.siteName,
      },
      button?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0),
      button,
    );
    devlog('ui.summary');
  };
  const openForDraft = (): void => {
    if (isReviewOpen() || isStopped) return;
    const composer = adapter.getMainComposer();
    // An empty composer (or none): the last send's summary instead.
    if (composer === null || interceptor?.reviewSend(composer) !== true) {
      if (summary.isOpen()) summary.close();
      else showSummary();
    }
  };

  let mark: StatusMark | null = null;
  /** The state to show once the mark exists. */
  let shown: MarkState = { kind: 'protecting' };
  const setMark = (state: MarkState): void => {
    if (blockedTimer !== null) clearTimeout(blockedTimer);
    blockedTimer = null;
    shown = state;
    mark?.set(state);
    devlog('ui.mark', { state: state.kind });
    if (state.kind === 'blocked') {
      blockedTimer = setTimeout(() => {
        blockedTimer = null;
        if (shown.kind === 'blocked') rest();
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

  /**
   * The layer touches the page only once its document is parsed: an
   * element under the document root during document_start would close the
   * request net's handshake window (net-protocol.ts) for a net that has not
   * answered yet, and a page's own start-up may expect the root's children
   * it wrote.
   */
  let restoredText: { restored: RestoredText; source: StandInSource } | null =
    null;
  let built = false;
  const startTips = (): void => {
    if (!built || restoredText === null) return;
    startRestoredTips({
      host,
      restored: restoredText.restored,
      source: restoredText.source,
      typeLabel: (type) => typeLabel({ type, subtype: null, count: 1 }),
      enabled: options.tooltips,
      signal,
    });
    // Cards and canvases keep stand-ins; a read-only view shows them real.
    startRealValuesView({
      adapter,
      host,
      source: restoredText.source,
      restored: restoredText.restored,
      signal,
    });
  };
  const build = (): void => {
    if (signal.aborted || mark !== null) return;
    built = true;
    startTips();
    mark = createStatusMark({
      host,
      anchor: () => composerAnchor(adapter),
      siteName: options.siteName,
      onActivate: openForDraft,
      detail: () => `Profile: ${options.profileName()}`,
    });
    if (shown.kind !== 'protecting') mark.set(shown);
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
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build, {
      once: true,
      signal,
    });
  } else {
    build();
  }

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
    uploadWarning(text) {
      return openUploadWarning(text, {
        host,
        anchor: () => composerAnchor(adapter),
      });
    },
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
        ...(options.conceptLabel === undefined
          ? {}
          : { conceptLabel: options.conceptLabel }),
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
          pendingEntries = [];
          setMark({ kind: 'checking' });
          break;
        case 'sent':
          lastEntries = pendingEntries;
          if (status.masked && lastMasked > 0) {
            setMark({
              kind: 'masked',
              count: lastMasked,
              ...(lastRisk === undefined ? {} : { risk: lastRisk }),
            });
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
              : { kind: 'blocked', cause: blockCause(status.reason) },
          );
          break;
      }
    },
    masked(count, risk) {
      lastMasked = count;
      lastRisk = risk === 'medium' || risk === 'high' ? risk : undefined;
    },
    paused(paused) {
      isPaused = paused;
      if (shown.kind !== 'checking') rest();
    },
    stopped() {
      isStopped = true;
      closeReviewPanel();
      rest();
    },
    useInterceptor(next) {
      interceptor = next;
    },
    lastSend(entries) {
      pendingEntries = entries;
    },
    requestBlocked() {
      blockedRequests += 1;
    },
    offerAlways(standIn, always) {
      const button = mark?.element() ?? null;
      offer.show(
        standIn,
        button?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0),
        always,
      );
    },
    state: () => ({
      lastSend: lastEntries,
      blockedRequests,
      working: !isStopped,
    }),
    useRestored(restored, source) {
      if (restoredText !== null) return;
      restoredText = { restored, source };
      startTips();
    },
  };
}
