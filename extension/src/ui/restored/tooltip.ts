/**
 * The restored-value tooltip (S3): "Restored by PromptVeil", the value's
 * type and the stand-in the AI saw (partly hidden; an eye button shows it).
 * It floats in the tab's layer next to the value and never touches the
 * site's text or layout. A non-modal dialog, so its button can be reached
 * by keyboard; Esc closes it.
 */
import type { UiHost } from '../layer/host.ts';
import { partlyHidden } from '../review/model.ts';

export interface TipContent {
  readonly type: string;
  readonly standIn: string;
}

export interface RestoredTip {
  /** Shows the tip at `rect` (the value's box); `focus` moves focus into it. */
  show(content: TipContent, rect: DOMRect, focus: boolean): void;
  hide(): void;
  /** True while the pointer is over the tip (it stays open then). */
  hovered(): boolean;
  isOpen(): boolean;
  dispose(): void;
}

export function tipCss(): string {
  return `
.tip-box {
  position: fixed; box-sizing: border-box; max-width: 320px;
  padding: 8px 10px; border-radius: 10px;
  border: 1px solid var(--pv-border); background: var(--pv-bg); color: var(--pv-fg);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--color-night) 18%, transparent);
  font: 400 13px/1.4 var(--pv-font); pointer-events: auto;
}
.tip-box[hidden] { display: none; }
.tip-title { margin: 0; font-weight: 500; font-size: 13px; }
.tip-line { margin: 2px 0 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tip-chip { padding: 1px 6px; border-radius: 6px; background: var(--pv-chip-bg); color: var(--pv-chip-fg); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.tip-eye { border: 0; background: transparent; color: var(--pv-muted); cursor: pointer; padding: 0 2px; border-radius: 4px; font: inherit; }
.tip-eye:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
`;
}

export function createRestoredTip(
  host: UiHost,
  doc: Document = document,
  onClose: () => void = () => undefined,
): RestoredTip {
  const container = host.part('tip', tipCss());
  const box = doc.createElement('div');
  box.className = 'tip-box';
  box.hidden = true;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-labelledby', 'pv-tip-title');
  const title = doc.createElement('p');
  title.className = 'tip-title';
  title.id = 'pv-tip-title';
  title.textContent = 'Restored by PromptVeil';
  const type = doc.createElement('p');
  type.className = 'tip-line';
  const saw = doc.createElement('p');
  saw.className = 'tip-line';
  const label = doc.createElement('span');
  label.textContent = 'The AI saw';
  const chip = doc.createElement('span');
  chip.className = 'tip-chip';
  const eye = doc.createElement('button');
  eye.type = 'button';
  eye.className = 'tip-eye';
  eye.setAttribute('aria-label', 'Show the whole stand-in');
  saw.append(label, chip, eye);
  box.append(title, type, saw);
  const live = doc.createElement('div');
  live.className = 'sr-only';
  live.setAttribute('aria-live', 'polite');
  container.append(box, live);

  let shown: TipContent | null = null;
  let revealed = false;
  let pointerInside = false;
  const render = (): void => {
    if (shown === null) return;
    type.textContent = shown.type;
    chip.textContent = revealed ? shown.standIn : partlyHidden(shown.standIn);
    eye.textContent = revealed ? '◉' : '◎';
    eye.setAttribute('aria-pressed', revealed ? 'true' : 'false');
  };
  eye.addEventListener('click', () => {
    revealed = !revealed;
    render();
  });
  box.addEventListener('pointerenter', () => {
    pointerInside = true;
  });
  box.addEventListener('pointerleave', () => {
    pointerInside = false;
  });
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      api.hide();
      onClose();
    }
  });

  const api: RestoredTip = {
    show(content, rect, focus) {
      const same =
        shown !== null &&
        shown.standIn === content.standIn &&
        shown.type === content.type;
      shown = content;
      if (!same) revealed = false;
      render();
      box.hidden = false;
      const view = doc.defaultView;
      const width = Math.min(320, (view?.innerWidth ?? 800) - 16);
      const left = Math.min(
        Math.max(8, rect.left),
        (view?.innerWidth ?? 800) - width - 8,
      );
      const height = box.offsetHeight || 64;
      const below = rect.bottom + 6;
      const top =
        below + height > (view?.innerHeight ?? 600) - 8
          ? Math.max(8, rect.top - height - 6)
          : below;
      box.style.left = `${left.toString()}px`;
      box.style.top = `${top.toString()}px`;
      if (!same) {
        live.textContent = `Restored by PromptVeil. ${content.type}. The AI saw ${partlyHidden(content.standIn)}.`;
      }
      if (focus) eye.focus();
    },
    hide() {
      box.hidden = true;
      shown = null;
      pointerInside = false;
    },
    hovered: () => pointerInside,
    isOpen: () => !box.hidden,
    dispose() {
      host.remove('tip');
    },
  };
  return api;
}
