/**
 * After "Mask selected text" (U9): a small non-modal dialog above the mark
 * that says what was masked and offers "Always mask this" (a custom term
 * of the active profile). Esc or Not now closes it.
 */
import type { UiHost } from '../layer/host.ts';

export function offerCss(): string {
  return `
.offer {
  position: fixed; box-sizing: border-box; width: min(340px, calc(100vw - 16px));
  padding: 10px 12px; border-radius: 10px; pointer-events: auto;
  border: 1px solid var(--pv-border); background: var(--pv-bg); color: var(--pv-fg);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--color-night) 18%, transparent);
  font: 400 13px/1.45 var(--pv-font);
}
.offer p { margin: 0 0 8px; }
.offer .chip { padding: 1px 6px; border-radius: 6px; background: var(--pv-chip-bg); color: var(--pv-chip-fg); }
.offer button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--pv-border); border-radius: 6px; padding: 3px 10px; cursor: pointer; margin-right: 8px; }
.offer button.primary { background: var(--pv-primary-bg); color: var(--pv-primary-fg); border-color: var(--pv-primary-bg); }
.offer button:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
`;
}

export interface Offer {
  /**
   * Shows the offer for a masked selection; `always` saves the term and
   * resolves when done (rejects when it could not be saved).
   */
  show(standIn: string, near: DOMRect, always: () => Promise<void>): void;
  close(): void;
}

export function createOffer(host: UiHost, doc: Document = document): Offer {
  let box: HTMLElement | null = null;
  const close = (): void => {
    box?.remove();
    box = null;
  };
  return {
    show(standIn, near, always) {
      close();
      const container = host.part('offer', offerCss());
      const el = doc.createElement('section');
      el.className = 'offer';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', 'Masked selection');
      const text = doc.createElement('p');
      const chip = doc.createElement('span');
      chip.className = 'chip';
      chip.textContent = standIn;
      text.append('Masked. The AI will see ', chip, '.');
      const yes = doc.createElement('button');
      yes.type = 'button';
      yes.className = 'primary';
      yes.textContent = 'Always mask this';
      const no = doc.createElement('button');
      no.type = 'button';
      no.textContent = 'Not now';
      const result = doc.createElement('p');
      result.setAttribute('aria-live', 'polite');
      yes.addEventListener('click', () => {
        always().then(
          () => {
            result.textContent = 'Added to your custom terms.';
            yes.disabled = true;
            setTimeout(close, 1_500);
          },
          () => {
            result.textContent = 'That term could not be saved.';
          },
        );
      });
      no.addEventListener('click', close);
      el.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') close();
      });
      el.append(text, yes, no, result);
      container.append(el);
      box = el;
      const view = doc.defaultView;
      const width = el.offsetWidth || 340;
      el.style.left = `${Math.min(Math.max(8, near.right - width), (view?.innerWidth ?? 800) - width - 8).toString()}px`;
      el.style.top = `${Math.max(8, near.top - (el.offsetHeight || 96) - 8).toString()}px`;
    },
    close,
  };
}
