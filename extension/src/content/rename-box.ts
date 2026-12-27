/**
 * The rename box shows the real title (P9.2). Sites fill a chat's rename
 * field from their own state, so it opens with the stand-in title; when
 * the user focuses a text field the site filled with this site's
 * stand-ins, it is set to the real title once, through the field's own
 * value setter and an input event, as typing would. Saving then goes
 * through the masked rename (stand-ins are sent); a rename the net cannot
 * mask is blocked as before. Composers, edit boxes and fields the user
 * typed into are never touched.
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
  /** Fields already set (or typed into) during this focus. */
  const handled = new WeakSet<Element>();
  doc.addEventListener(
    'focusin',
    (event) => {
      const field = event.target;
      if (
        !(field instanceof HTMLInputElement) ||
        !TEXT_TYPES.has(field.getAttribute('type') ?? '') ||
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
