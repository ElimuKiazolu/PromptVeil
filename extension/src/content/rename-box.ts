/**
 * The rename box shows the real title (P9.2). Sites fill a chat's rename
 * field from their own state, so it opens with the stand-in title; when
 * the user focuses one of the adapter's known rename fields (whose save
 * goes through a masked rename, so stand-ins are sent), it is set to the
 * real title once, through the field's own value setter and an input
 * event, as typing would. Only those fields: any other text field (a
 * search box, an autosaved field) may send its contents in requests the
 * net does not mask, so it is never given a real value. Without known
 * rename fields (the adapter lists none yet) nothing is written.
 */
import type { SiteAdapter } from '@/src/adapters/types.ts';
import { devlog } from '@/src/shared/devlog.ts';

/** Input types that hold a title. */
const TEXT_TYPES = new Set(['text', 'search', '']);

export function startRenameBox(
  adapter: SiteAdapter,
  restore: (text: string) => string | null,
  signal: AbortSignal,
  doc: Document = document,
): void {
  const renameInputs = adapter.renameInputs;
  if (renameInputs === undefined) return;
  /** Fields already set (or typed into) during this focus. */
  const handled = new WeakSet<Element>();
  doc.addEventListener(
    'focusin',
    (event) => {
      const field = event.target;
      if (
        !(field instanceof HTMLInputElement) ||
        !TEXT_TYPES.has(field.getAttribute('type') ?? '') ||
        !field.matches(renameInputs) ||
        field.readOnly ||
        field.disabled ||
        handled.has(field) ||
        adapter.composerFor(field) !== null
      ) {
        return;
      }
      handled.add(field);
      const value = field.value;
      if (value === '') return;
      const real = restore(value);
      if (real === null || real === value) return;
      field.value = real;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      devlog('rename.box');
    },
    { capture: true, signal },
  );
  doc.addEventListener(
    'focusout',
    (event) => {
      if (event.target instanceof Element) handled.delete(event.target);
    },
    { capture: true, signal },
  );
}
