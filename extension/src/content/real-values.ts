/**
 * The real-values view (P9.2): cards and canvases keep the stand-ins the
 * site holds (D-017: protected surfaces are never rewritten), so each one
 * that shows this chat's stand-ins gets a "Show real values" button that
 * opens a read-only view with them restored. Checked once a second, off the
 * send path.
 */
import type { DraftCard, SiteAdapter } from '@/src/adapters/types.ts';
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
  /** The site's drafts (adapter.draftCards), read afresh each check. */
  let drafts: readonly DraftCard[] = [];
  /** A draft's text, read from its fields. */
  const draftOf = (card: Element, fresh: boolean): string | undefined =>
    (fresh ? (adapter.draftCards?.(doc) ?? []) : drafts).find(
      (draft) => draft.element === card,
    )?.text;
  /**
   * The text shows stand-ins: whole ones, or only a part of a name ("Hi
   * Amanda", a draft that names no one in full).
   */
  const showsStandIns = (text: string): boolean =>
    matcher.countOccurrences(text) > 0 || matcher.find(text).length > 0;
  /**
   * What a card is, for keeping its closed note closed when the site draws
   * it again: the stand-ins it holds (never a real value).
   */
  const noteKeyOf = (kind: string, text: string, extra = ''): string =>
    [
      kind,
      extra,
      ...new Set(
        matcher
          .find(text)
          .map((found) => (found.issued ?? found.standIn).toLowerCase()),
      ),
    ].join('\n');
  const textOf = (card: Element, fresh = false): string =>
    draftOf(card, fresh) ??
    (card instanceof HTMLElement && adapter.readCardText !== undefined
      ? adapter.readCardText(card)
      : card.textContent);
  const view = createCardView({
    host: options.host,
    doc,
    realText: (card) =>
      card.isConnected ? restoredString(textOf(card, true), matcher) : null,
    copy: (text) => navigator.clipboard.writeText(text),
  });

  const check = (): void => {
    if (source.version !== version) {
      version = source.version;
      matcher = createRestoreMatcher(source.mappings());
    }
    drafts = adapter.draftCards?.(doc) ?? [];
    const cards: ShownCard[] = [];
    for (const surface of doc.querySelectorAll(PROTECTED)) {
      if (FIELDS.has(surface.tagName)) continue;
      // Outermost surfaces only, and never a composer or an edit box.
      if (surface.parentElement?.closest(PROTECTED) != null) continue;
      if (adapter.composerFor(surface) !== null) continue;
      if (!showsStandIns(textOf(surface))) continue;
      cards.push({
        key: surface,
        rect: surface.getBoundingClientRect(),
        viewable: true,
      });
    }
    // Drafts the site can hand to another service (claude.ai's "Send via
    // Gmail"): plain fields, so the loop above skips them. The service gets
    // what the fields hold, stand-ins included.
    for (const draft of drafts) {
      if (!showsStandIns(draft.text)) continue;
      const recipient = matcher
        .find(draft.text)
        .find((found) => found.standIn.includes('@'))?.standIn;
      cards.push({
        key: draft.element,
        rect: draft.element.getBoundingClientRect(),
        viewable: true,
        ...(recipient === undefined ? {} : { recipient }),
        ...(draft.sendVia === null ? {} : { sendVia: draft.sendVia }),
        noteKey: noteKeyOf('draft', draft.text, draft.sendVia ?? ''),
      });
    }
    // Email cards the site can send itself (ChatGPT, Connect email): their
    // recipient line shows the real address, but the site holds the
    // stand-in and would send to it.
    if (adapter.emailCards !== undefined && options.restored !== undefined) {
      for (const container of doc.querySelectorAll(adapter.emailCards)) {
        // The recipient line is outside the editor, in the card's block.
        const block = adapter.emailCardBlock?.(container) ?? container;
        const shownReal = options.restored
          .spansIn(block)
          .find((hit) => hit.span.standIn.includes('@'))?.span.standIn;
        const recipient =
          shownReal ??
          matcher
            .find(block.textContent)
            .find((found) => found.standIn.includes('@'))?.standIn;
        if (recipient === undefined) continue;
        const warned = {
          recipient,
          recipientShownReal: shownReal !== undefined,
          noteRect: block.getBoundingClientRect(),
          noteKey: noteKeyOf('email', block.textContent, recipient),
        };
        const inside = cards.find((card) => block.contains(card.key));
        if (inside !== undefined) {
          cards.splice(cards.indexOf(inside), 1, { ...inside, ...warned });
        } else {
          cards.push({
            key: container,
            rect: container.getBoundingClientRect(),
            viewable: false,
            ...warned,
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
