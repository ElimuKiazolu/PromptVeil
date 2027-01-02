/**
 * The upload guard's warning (1.0.2): floats above the composer like the
 * Review panel, says what PromptVeil found in the files the user added (or
 * that it did not check them), and asks: "Upload anyway" or "Remove file".
 * The upload waits until then (the request net holds it). Esc and closing
 * mean "Remove file"; focus starts there, so a stray Enter never uploads.
 *
 * Fixed words and counts only (core/files/warning.ts), through textContent.
 */
import type { WarningText } from '@/src/core/files/warning.ts';
import type { UiHost } from '../layer/host.ts';

export type UploadChoice = 'upload' | 'remove';

export interface UploadWarningOptions {
  readonly host: UiHost;
  /** The composer the warning floats above. */
  readonly anchor: () => Element | null;
  readonly doc?: Document;
}

export interface UploadWarning {
  readonly choice: Promise<UploadChoice>;
  /** Closes it with `choice` (a timeout, a navigation). */
  close(choice: UploadChoice): void;
}

export function uploadWarningCss(): string {
  return `
.warning {
  position: fixed;
  box-sizing: border-box;
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--pv-border);
  background: var(--pv-bg);
  color: var(--pv-fg);
  box-shadow: 0 8px 28px color-mix(in srgb, var(--color-night) 22%, transparent);
  pointer-events: auto;
  font-family: var(--pv-font);
  font-size: 14px; line-height: 1.45;
}
.warning h2 { margin: 0; font-size: 15px; font-weight: 500; }
.warning ul { margin: 0; padding-left: 18px; }
.warning li { margin: 2px 0; }
.warning .note { margin: 0; color: var(--pv-muted); font-size: 13px; }
.warning .foot { display: flex; justify-content: flex-end; gap: 10px; }
.warning button { font: inherit; font-size: 13px; cursor: pointer; border-radius: 6px; padding: 4px 12px; }
.warning .remove { background: var(--pv-primary-bg); color: var(--pv-primary-fg); border: 1px solid var(--pv-primary-bg); font-weight: 500; }
.warning .upload { background: transparent; color: var(--pv-fg); border: 1px solid var(--pv-border); }
.warning button:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
`;
}

const WIDTH = 560;
const EDGE = 16;

export function openUploadWarning(
  text: WarningText,
  options: UploadWarningOptions,
): UploadWarning {
  const doc = options.doc ?? document;
  const win = doc.defaultView;
  const container = options.host.part('upload', uploadWarningCss());
  const returnFocus =
    doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const box = doc.createElement('section');
  box.className = 'warning';
  box.setAttribute('role', 'alertdialog');
  box.setAttribute('aria-modal', 'false');
  box.setAttribute('aria-labelledby', 'pv-upload-title');
  box.setAttribute('aria-describedby', 'pv-upload-lines pv-upload-note');
  const title = doc.createElement('h2');
  title.id = 'pv-upload-title';
  title.textContent = text.title;
  const list = doc.createElement('ul');
  list.id = 'pv-upload-lines';
  for (const line of text.lines) {
    const item = doc.createElement('li');
    item.textContent = line;
    list.append(item);
  }
  const note = doc.createElement('p');
  note.id = 'pv-upload-note';
  note.className = 'note';
  note.textContent = text.note;
  const foot = doc.createElement('div');
  foot.className = 'foot';
  const upload = doc.createElement('button');
  upload.type = 'button';
  upload.className = 'upload';
  upload.textContent = text.upload ?? '';
  upload.hidden = text.upload === null;
  const remove = doc.createElement('button');
  remove.type = 'button';
  remove.className = 'remove';
  remove.textContent = text.remove;
  foot.append(upload, remove);
  box.append(title, list, note, foot);
  container.append(box);

  const place = (): void => {
    const rect = options.anchor()?.getBoundingClientRect() ?? null;
    const viewWidth = win?.innerWidth ?? WIDTH;
    const viewHeight = win?.innerHeight ?? 600;
    const visible = rect !== null && rect.width > 0 && rect.top > 0;
    const width = Math.min(
      visible ? Math.max(rect.width, 320) : WIDTH,
      WIDTH,
      viewWidth - 2 * EDGE,
    );
    const left = visible
      ? rect.left + (rect.width - width) / 2
      : (viewWidth - width) / 2;
    box.style.width = `${width.toString()}px`;
    box.style.left = `${Math.max(EDGE, left).toString()}px`;
    const bottom = visible ? viewHeight - rect.top + 8 : EDGE;
    box.style.bottom = `${Math.max(8, bottom).toString()}px`;
  };
  place();
  const listenerOptions = { capture: true, passive: true } as const;
  win?.addEventListener('resize', place, listenerOptions);
  win?.addEventListener('scroll', place, listenerOptions);

  let settle: (choice: UploadChoice) => void = () => undefined;
  const choice = new Promise<UploadChoice>((resolve) => {
    settle = resolve;
  });
  let closed = false;
  const close = (picked: UploadChoice): void => {
    if (closed) return;
    closed = true;
    win?.removeEventListener('resize', place, listenerOptions);
    win?.removeEventListener('scroll', place, listenerOptions);
    box.remove();
    if (container.childElementCount === 0) options.host.remove('upload');
    if (returnFocus?.isConnected === true) returnFocus.focus();
    settle(picked);
  };
  upload.addEventListener('click', () => {
    close('upload');
  });
  remove.addEventListener('click', () => {
    close('remove');
  });
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close('remove');
      return;
    }
    if (event.key === 'Tab') {
      // Two buttons: Tab moves between them and stays in the warning.
      event.preventDefault();
      const root = box.getRootNode();
      const active =
        root instanceof ShadowRoot ? root.activeElement : doc.activeElement;
      if (!upload.hidden) (active === upload ? remove : upload).focus();
    }
  });
  remove.focus();
  return { choice, close };
}
