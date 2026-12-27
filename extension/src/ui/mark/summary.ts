/**
 * The status mark's "last send" summary (S1: click with an empty composer):
 * how many values the last message had replaced, each one's type and the
 * stand-in the AI saw (no real values), and how many requests PromptVeil
 * stopped on this page. A small non-modal dialog above the mark; Esc or
 * Close closes it and the focus goes back to the mark.
 */
import type { UiHost } from '../layer/host.ts';

export interface SummaryContent {
  /** Values of the last send, by type label; null before any send. */
  readonly entries: readonly { type: string; standIn: string }[] | null;
  readonly blocked: number;
  readonly siteName: string;
}

export function summaryCss(): string {
  return `
.summary {
  position: fixed; box-sizing: border-box; width: min(340px, calc(100vw - 16px));
  padding: 10px 12px; border-radius: 10px; pointer-events: auto;
  border: 1px solid var(--pv-border); background: var(--pv-bg); color: var(--pv-fg);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--color-night) 18%, transparent);
  font: 400 13px/1.45 var(--pv-font);
}
.summary h2 { margin: 0 0 4px; font-size: 14px; font-weight: 500; }
.summary ul { margin: 4px 0; padding: 0; list-style: none; max-height: 180px; overflow: auto; }
.summary li { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
.summary .chip { padding: 1px 6px; border-radius: 6px; background: var(--pv-chip-bg); color: var(--pv-chip-fg); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.summary p { margin: 2px 0; }
.summary .muted { color: var(--pv-muted); }
.summary button { margin-top: 6px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--pv-border); border-radius: 6px; padding: 3px 10px; cursor: pointer; }
.summary button:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
`;
}

export interface Summary {
  open(content: SummaryContent, near: DOMRect, back: HTMLElement | null): void;
  close(): void;
  isOpen(): boolean;
}

export function createSummary(host: UiHost, doc: Document = document): Summary {
  let box: HTMLElement | null = null;
  let returnTo: HTMLElement | null = null;
  const close = (): void => {
    box?.remove();
    box = null;
    returnTo?.focus();
    returnTo = null;
  };
  return {
    open(content, near, back) {
      close();
      returnTo = back;
      const container = host.part('summary', summaryCss());
      const el = doc.createElement('section');
      el.className = 'summary';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-labelledby', 'pv-summary-title');
      const title = doc.createElement('h2');
      title.id = 'pv-summary-title';
      title.textContent = 'Your last message';
      el.append(title);
      if (content.entries === null) {
        const none = doc.createElement('p');
        none.className = 'muted';
        none.textContent = 'Nothing sent from this tab yet.';
        el.append(none);
      } else {
        const count = doc.createElement('p');
        const n = content.entries.length;
        count.textContent =
          n === 0
            ? `Sent to ${content.siteName} as written: nothing needed a stand-in.`
            : n === 1
              ? '1 item was replaced by a stand-in:'
              : `${n.toString()} items were replaced by stand-ins:`;
        el.append(count);
        if (n > 0) {
          const list = doc.createElement('ul');
          for (const entry of content.entries) {
            const item = doc.createElement('li');
            const type = doc.createElement('span');
            type.textContent = entry.type;
            const chip = doc.createElement('span');
            chip.className = 'chip';
            chip.textContent = entry.standIn;
            item.append(type, chip);
            list.append(item);
          }
          el.append(list);
        }
      }
      const blocked = doc.createElement('p');
      blocked.className = 'muted';
      blocked.textContent =
        content.blocked === 0
          ? 'No requests stopped on this page.'
          : content.blocked === 1
            ? '1 request stopped on this page.'
            : `${content.blocked.toString()} requests stopped on this page.`;
      const done = doc.createElement('button');
      done.type = 'button';
      done.textContent = 'Close';
      done.addEventListener('click', close);
      el.append(blocked, done);
      el.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      });
      container.append(el);
      box = el;
      const view = doc.defaultView;
      const width = el.offsetWidth || 340;
      const height = el.offsetHeight || 160;
      const left = Math.min(
        Math.max(8, near.right - width),
        (view?.innerWidth ?? 800) - width - 8,
      );
      el.style.left = `${left.toString()}px`;
      el.style.top = `${Math.max(8, near.top - height - 8).toString()}px`;
      done.focus();
    },
    close,
    isOpen: () => box !== null,
  };
}
