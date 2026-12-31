/**
 * The real-values view (P9.2): cards and canvases keep the stand-ins the
 * site holds (D-017: protected surfaces are never rewritten), so each one
 * that shows this chat's stand-ins gets a "Show real values" button that
 * opens a read-only view with them restored. Checked once a second, off the
 * send path.
 */
import type { SiteAdapter } from '@/src/adapters/types.ts';
import {
  createRestoreMatcher,
  type RestoreMatcher,
  type StandInSource,
} from '@/src/core/restore/index.ts';
import { createCardView, type ShownCard } from '@/src/ui/cards/view.ts';
import type { UiHost } from '@/src/ui/layer/host.ts';
import { PROTECTED, restoredString } from './dom-text.ts';
import type { RestoredText } from './restorer.ts';

export interface RealValuesOptions {
  readonly adapter: SiteAdapter;
  readonly host: UiHost;
  readonly source: StandInSource;
  readonly signal: AbortSignal;
  /** What the restorer wrote (an email card's restored recipient line). */
  readonly restored?: RestoredText;
  readonly doc?: Document;
}

/** Text fields are never cards (rename boxes, search, composers' inputs). */
const FIELDS = new Set(['INPUT', 'TEXTAREA']);

export function startRealValuesView(options: RealValuesOptions): void {
  const doc = options.doc ?? document;
  const { adapter, source, signal } = options;
  let matcher: RestoreMatcher = createRestoreMatcher([]);
  let version = -1;
  /** The site's drafts (adapter.draftCards): their text, read from fields. */
  const draftOf = (card: Element): string | undefined =>
    adapter.draftCards?.(doc).find((draft) => draft.element === card)?.text;
  const textOf = (card: Element): string =>
    draftOf(card) ??
    (card instanceof HTMLElement && adapter.readCardText !== undefined
      ? adapter.readCardText(card)
      : card.textContent);
  const view = createCardView({
    host: options.host,
    doc,
    realText: (card) =>
      card.isConnected ? restoredString(textOf(card), matcher) : null,
    copy: (text) => navigator.clipboard.writeText(text),
  });

  const check = (): void => {
    if (source.version !== version) {
      version = source.version;
      matcher = createRestoreMatcher(source.mappings());
    }
    const cards: ShownCard[] = [];
    for (const surface of doc.querySelectorAll(PROTECTED)) {
      if (FIELDS.has(surface.tagName)) continue;
      // Outermost surfaces only, and never a composer or an edit box.
      if (surface.parentElement?.closest(PROTECTED) != null) continue;
      if (adapter.composerFor(surface) !== null) continue;
      if (matcher.countOccurrences(textOf(surface)) === 0) continue;
      cards.push({
        key: surface,
        rect: surface.getBoundingClientRect(),
        viewable: true,
      });
    }
    // Drafts the site can hand to another service (claude.ai's "Send via
    // Gmail"): plain fields, so the loop above skips them. The service gets
    // what the fields hold, stand-ins included.
    for (const draft of adapter.draftCards?.(doc) ?? []) {
      if (matcher.countOccurrences(draft.text) === 0) continue;
      const recipient = matcher
        .find(draft.text)
        .find((found) => found.standIn.includes('@'))?.standIn;
      cards.push({
        key: draft.element,
        rect: draft.element.getBoundingClientRect(),
        viewable: true,
        ...(recipient === undefined ? {} : { recipient }),
        ...(draft.sendVia === null ? {} : { sendVia: draft.sendVia }),
      });
    }
    // Email cards the site can send itself (ChatGPT, Connect email): their
    // recipient line shows the real address, but the site holds the
    // stand-in and would send to it.
    if (adapter.emailCards !== undefined && options.restored !== undefined) {
      for (const container of doc.querySelectorAll(adapter.emailCards)) {
        const recipient =
          options.restored
            .spansIn(container)
            .find((hit) => hit.span.standIn.includes('@'))?.span.standIn ??
          matcher
            .find(container.textContent)
            .find((found) => found.standIn.includes('@'))?.standIn;
        if (recipient === undefined) continue;
        const inside = cards.find((card) => container.contains(card.key));
        if (inside !== undefined) {
          cards.splice(cards.indexOf(inside), 1, { ...inside, recipient });
        } else {
          cards.push({
            key: container,
            rect: container.getBoundingClientRect(),
            viewable: false,
            recipient,
          });
        }
      }
    }
    view.place(cards);
  };

  const timer = setInterval(check, 1_000);
  const onScroll = (): void => {
    check();
  };
  window.addEventListener('scroll', onScroll, {
    capture: true,
    passive: true,
    signal,
  });
  check();
  signal.addEventListener(
    'abort',
    () => {
      clearInterval(timer);
      view.dispose();
    },
    { once: true },
  );
}
