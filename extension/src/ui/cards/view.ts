/**
 * The real-values view for cards and canvases (writing cards, documents,
 * canvases), which keep stand-ins by design (D-017): a button at the
 * card's top-right corner opens a read-only dialog with the card's text
 * restored, clearly marked as a view. Nothing in the card is changed.
 *
 * A card the site can send (an email card, a draft with "Send via …") also
 * gets a one-line note just below it (above it when there is no room
 * below), never over its text or controls, with a close button. A closed
 * note stays closed for that card while the page is open.
 */
import type { UiHost } from '../layer/host.ts';

export function cardViewCss(): string {
  return `
.card-open {
  position: fixed; pointer-events: auto;
  font: 500 12px/1 var(--pv-font);
  padding: 5px 8px; border-radius: 6px;
  border: 1px solid var(--pv-border); background: var(--pv-bg); color: var(--pv-fg);
  cursor: pointer; box-shadow: 0 2px 8px color-mix(in srgb, var(--color-night) 14%, transparent);
}
.card-open[hidden], .card-warn[hidden] { display: none; }
.card-warn {
  position: fixed; pointer-events: auto; box-sizing: border-box;
  display: flex; align-items: flex-start; gap: 8px;
  padding: 3px 4px 3px 10px; border-radius: 6px; font: 400 12px/1.4 var(--pv-font);
  border: 1px solid color-mix(in srgb, var(--pv-warning) 60%, var(--pv-bg));
  background: var(--pv-bg); color: var(--pv-fg);
}
.card-warn-text { flex: 1 1 auto; min-width: 0; padding-top: 1px; }
.card-warn strong { color: var(--pv-warning); font-weight: 500; }
.card-warn-close {
  flex: 0 0 auto; font: 500 14px/1 var(--pv-font); color: var(--pv-muted);
  background: transparent; border: 0; border-radius: 4px; padding: 3px 6px; cursor: pointer;
}
.card-warn-close:hover { color: var(--pv-fg); }
.card-open:focus-visible, .card-dialog button:focus-visible, .card-warn-close:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
.card-dialog {
  position: fixed; inset: 10vh auto auto 50%; transform: translateX(-50%);
  box-sizing: border-box; width: min(720px, calc(100vw - 32px)); max-height: 76vh;
  display: flex; flex-direction: column; pointer-events: auto;
  border-radius: 10px; border: 1px solid var(--pv-border); background: var(--pv-bg); color: var(--pv-fg);
  box-shadow: 0 8px 28px color-mix(in srgb, var(--color-night) 22%, transparent);
  font: 400 14px/1.5 var(--pv-font);
}
.card-dialog h2 { margin: 12px 14px 2px; font-size: 16px; font-weight: 500; }
.card-note { margin: 0 14px 8px; font-size: 13px; color: var(--pv-muted); }
.card-text { margin: 0 14px; padding: 10px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid var(--pv-border); border-radius: 6px; }
.card-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 14px 12px; }
.card-foot button { font: inherit; font-size: 13px; color: inherit; background: transparent; border: 1px solid var(--pv-border); border-radius: 6px; padding: 4px 12px; cursor: pointer; }
`;
}

/**
 * A card shown now: `viewable` when it holds stand-ins (the real-values
 * button), `recipient` its email stand-in (the warning).
 */
export interface ShownCard {
  readonly key: Element;
  readonly rect: DOMRect;
  readonly viewable: boolean;
  readonly recipient?: string;
  /** The recipient line shows the real address (restored for display). */
  readonly recipientShownReal?: boolean;
  /** The service the card's own send control hands it to ("Gmail"). */
  readonly sendVia?: string;
  /** The card's whole block, below which the note goes (default `rect`). */
  readonly noteRect?: DOMRect;
  /**
   * What the card is, for remembering a closed note across the site's
   * re-renders (stand-ins only, never real values); default the element.
   */
  readonly noteKey?: string;
}

/** The warning's words for a card the site can send. */
export function warningWords(card: ShownCard): {
  mark: string;
  words: string;
} | null {
  if (card.sendVia !== undefined) {
    const to =
      card.recipient === undefined
        ? ''
        : `, addressed to ${card.recipient} (a stand-in)`;
    return {
      mark: 'Stand-ins in this draft. ',
      words: `“Send via ${card.sendVia}” opens ${card.sendVia} with the stand-ins${to}, not your real values. To send it, use Show real values, then Copy with real values.`,
    };
  }
  if (card.recipient !== undefined) {
    const shown =
      card.recipientShownReal === true
        ? 'The recipient is shown with its real value; the card holds a stand-in, '
        : 'This card is addressed to a stand-in, ';
    return {
      mark: 'Stand-in recipient. ',
      words: `${shown}${card.recipient}. If ChatGPT sends it for you (Connect email), it goes to that address, not your contact.`,
    };
  }
  return null;
}

export interface CardView {
  /** Places (or hides) the open button of each card shown now. */
  place(cards: readonly ShownCard[]): void;
  dispose(): void;
}

export interface CardViewOptions {
  readonly host: UiHost;
  readonly doc?: Document;
  /** The card's text with real values (null when it has none any more). */
  readonly realText: (card: Element) => string | null;
  /** Writes text to the clipboard (the extension's own write). */
  readonly copy: (text: string) => Promise<void>;
}

export function createCardView(options: CardViewOptions): CardView {
  const doc = options.doc ?? document;
  const container = options.host.part('cards', cardViewCss());
  const buttons = new Map<Element, HTMLButtonElement>();
  const warnings = new Map<Element, HTMLElement>();
  /** Notes the user closed: by card element and by what the card is. */
  const closedCards = new WeakSet<Element>();
  const closedKeys = new Set<string>();
  const isClosed = (card: ShownCard): boolean =>
    closedCards.has(card.key) ||
    (card.noteKey !== undefined && closedKeys.has(card.noteKey));
  let dialog: HTMLElement | null = null;

  const close = (back: HTMLElement | null): void => {
    dialog?.remove();
    dialog = null;
    back?.focus();
  };

  const open = (card: Element, from: HTMLButtonElement): void => {
    const text = options.realText(card);
    if (text === null) return;
    close(null);
    const box = doc.createElement('section');
    box.className = 'card-dialog';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'pv-card-title');
    const title = doc.createElement('h2');
    title.id = 'pv-card-title';
    title.textContent = 'Real values (view only)';
    const note = doc.createElement('p');
    note.className = 'card-note';
    note.textContent =
      'The site still holds stand-ins. Edit the card there; this view doesn’t change it.';
    const body = doc.createElement('div');
    body.className = 'card-text';
    body.setAttribute('tabindex', '0');
    body.setAttribute('aria-label', 'The card with real values');
    body.textContent = text;
    const foot = doc.createElement('div');
    foot.className = 'card-foot';
    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy with real values';
    copy.addEventListener('click', () => {
      void options.copy(text).then(
        () => {
          copy.textContent = 'Copied';
        },
        () => {
          copy.textContent = 'Couldn’t copy';
        },
      );
    });
    const done = doc.createElement('button');
    done.type = 'button';
    done.textContent = 'Close';
    done.addEventListener('click', () => {
      close(from);
    });
    foot.append(copy, done);
    box.append(title, note, body, foot);
    box.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        close(from);
      } else if (event.key === 'Tab') {
        const order: HTMLElement[] = [body, copy, done];
        const root = box.getRootNode();
        const active = root instanceof ShadowRoot ? root.activeElement : null;
        const index = order.findIndex((element) => element === active);
        const next = event.shiftKey
          ? order[(index + order.length - 1) % order.length]
          : order[(index + 1) % order.length];
        event.preventDefault();
        next?.focus();
      }
    });
    container.append(box);
    dialog = box;
    done.focus();
  };

  /** A note with its words and a close button (keyboard and readers). */
  const makeWarning = (card: ShownCard): HTMLElement => {
    const warning = doc.createElement('div');
    warning.className = 'card-warn';
    warning.setAttribute('role', 'note');
    const words = doc.createElement('span');
    words.className = 'card-warn-text';
    const mark = doc.createElement('strong');
    const rest = doc.createElement('span');
    rest.className = 'card-warn-words';
    words.append(mark, rest);
    const shut = doc.createElement('button');
    shut.type = 'button';
    shut.className = 'card-warn-close';
    shut.textContent = '×';
    shut.setAttribute('aria-label', 'Close this note');
    shut.title = 'Close this note';
    shut.addEventListener('click', () => {
      closedCards.add(card.key);
      if (card.noteKey !== undefined) closedKeys.add(card.noteKey);
      warning.remove();
      warnings.delete(card.key);
      const open = buttons.get(card.key);
      if (open !== undefined && !open.hidden) open.focus();
    });
    warning.append(words, shut);
    return warning;
  };

  /**
   * Below the card's block when it fits on screen, else above it, else
   * hidden until the page scrolls: never over the card.
   */
  const placeNote = (
    warning: HTMLElement,
    block: DOMRect,
    viewHeight: number,
  ): void => {
    const width = Math.max(240, block.width);
    warning.style.width = `${width.toString()}px`;
    warning.style.left = `${Math.max(4, block.left).toString()}px`;
    warning.hidden = false;
    const height = warning.offsetHeight || 28;
    const below = block.bottom + 6;
    const above = block.top - height - 6;
    if (below + height <= viewHeight - 4) {
      warning.style.top = `${below.toString()}px`;
    } else if (above >= 4) {
      warning.style.top = `${above.toString()}px`;
    } else {
      warning.hidden = true;
    }
  };

  return {
    place(cards) {
      const seen = new Set<Element>();
      for (const { key, rect } of cards) {
        seen.add(key);
        let button = buttons.get(key);
        if (button === undefined) {
          const made = doc.createElement('button');
          made.type = 'button';
          made.className = 'card-open';
          made.textContent = 'Show real values';
          made.addEventListener('click', () => {
            open(key, made);
          });
          container.append(made);
          buttons.set(key, made);
          button = made;
        }
        const view = doc.defaultView;
        const visible =
          rect.width > 0 &&
          rect.bottom > 0 &&
          rect.top < (view?.innerHeight ?? 0);
        const card = cards.find((entry) => entry.key === key);
        // A draft's send control can be drawn after its text: the name
        // follows what the card is now, not what it was when first seen.
        const label =
          card?.sendVia === undefined
            ? 'Show this card with real values (view only)'
            : 'Show this draft with real values (view only)';
        if (button.getAttribute('aria-label') !== label) {
          button.setAttribute('aria-label', label);
        }
        button.hidden = !visible || card?.viewable !== true;
        if (!visible) {
          const hiddenWarning = warnings.get(key);
          if (hiddenWarning !== undefined) hiddenWarning.hidden = true;
          continue;
        }
        const width = button.offsetWidth || 120;
        const top = Math.max(4, rect.top + 4);
        button.style.top = `${top.toString()}px`;
        button.style.left = `${Math.max(4, rect.right - width - 4).toString()}px`;
        const text = card === undefined ? null : warningWords(card);
        let warning = warnings.get(key);
        if (text === null || card === undefined || isClosed(card)) {
          warning?.remove();
          warnings.delete(key);
          continue;
        }
        if (warning === undefined) {
          warning = makeWarning(card);
          container.append(warning);
          warnings.set(key, warning);
        }
        warning.setAttribute(
          'aria-label',
          text.mark.trim().replace(/\.$/u, ''),
        );
        const mark = warning.querySelector('strong');
        const words = warning.querySelector('.card-warn-words');
        if (mark !== null) mark.textContent = text.mark;
        if (words !== null) words.textContent = text.words;
        placeNote(warning, card.noteRect ?? rect, view?.innerHeight ?? 0);
      }
      for (const [key, warning] of warnings) {
        if (seen.has(key)) continue;
        warning.remove();
        warnings.delete(key);
      }
      for (const [key, button] of buttons) {
        if (seen.has(key)) continue;
        button.remove();
        buttons.delete(key);
      }
    },
    dispose() {
      close(null);
      for (const button of buttons.values()) button.remove();
      buttons.clear();
      for (const warning of warnings.values()) warning.remove();
      warnings.clear();
      options.host.remove('cards');
    },
  };
}
