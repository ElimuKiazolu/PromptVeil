/**
 * Copy restoration (P9.2): what the site's Copy buttons put on the
 * clipboard is the text the site holds, with stand-ins. Clipboard writes
 * the page makes reach this side over the keyed channel (src/net/clipboard.ts),
 * and copy events (a copy handler that sets the clipboard data, or a hidden
 * text field copied with the editing command) are rewritten here. Only
 * this chat's stand-ins are restored; selection copies already copy the
 * restored text on screen.
 */
import {
  createRestoreMatcher,
  type RestoreMatcher,
  type StandInSource,
} from '@/src/core/restore/index.ts';
import { devlog } from '@/src/shared/devlog.ts';
import { restoredString } from './dom-text.ts';

export interface CopyRestore {
  /** The isolated side of the page's clipboard writes (true: written). */
  write(plain: string | null, html: string | null): Promise<boolean>;
}

/** HTML with this chat's stand-ins restored in its text (never parsed into the page). */
export function restoreHtml(
  html: string,
  matcher: RestoreMatcher,
): string | null {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const walker = parsed.createTreeWalker(parsed.body, NodeFilter.SHOW_TEXT);
  let changed = false;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const next = restoredString(node.nodeValue ?? '', matcher);
    if (next === null) continue;
    node.nodeValue = next;
    changed = true;
  }
  if (!changed) return null;
  // Serialised from the parsed copy, never from the page.
  const serializer = new XMLSerializer();
  return Array.from(parsed.body.childNodes, (child) =>
    serializer.serializeToString(child),
  ).join('');
}

export function startCopyRestore(
  source: StandInSource,
  signal: AbortSignal,
  target: Window = window,
): CopyRestore {
  let matcher: RestoreMatcher = createRestoreMatcher([]);
  let version = -1;
  const current = (): RestoreMatcher => {
    if (source.version !== version) {
      version = source.version;
      matcher = createRestoreMatcher(source.mappings());
    }
    return matcher;
  };

  // A copy handler that set the data, or a text field copied as is.
  target.addEventListener(
    'copy',
    (event) => {
      const data = event.clipboardData;
      if (data === null) return;
      const set = data.getData('text/plain');
      let plain: string | null = set === '' ? null : set;
      const html = data.getData('text/html');
      if (plain === null) {
        const field = target.document.activeElement;
        if (
          field instanceof HTMLTextAreaElement ||
          field instanceof HTMLInputElement
        ) {
          const start = field.selectionStart ?? 0;
          const end = field.selectionEnd ?? 0;
          if (end > start) plain = field.value.slice(start, end);
        }
      }
      if (plain === null) return;
      const restored = restoredString(plain, current());
      if (restored === null) return;
      data.setData('text/plain', restored);
      if (html !== '') {
        data.setData('text/html', restoreHtml(html, current()) ?? html);
      }
      event.preventDefault();
      devlog('copy.restored', { reason: 'on' });
    },
    { signal },
  );

  return {
    async write(plain, html) {
      // Only a copy the user made (a click or key just now): a page script
      // cannot have real values put on the clipboard by itself.
      if (!navigator.userActivation.isActive) return false;
      const restoredPlain =
        plain === null ? null : restoredString(plain, current());
      const restoredHtml = html === null ? null : restoreHtml(html, current());
      if (restoredPlain === null && restoredHtml === null) return false;
      const finalPlain = restoredPlain ?? plain;
      try {
        if (html === null) {
          await navigator.clipboard.writeText(finalPlain ?? '');
        } else {
          const parts: Record<string, Blob> = {
            'text/html': new Blob([restoredHtml ?? html], {
              type: 'text/html',
            }),
          };
          if (finalPlain !== null) {
            parts['text/plain'] = new Blob([finalPlain], {
              type: 'text/plain',
            });
          }
          await navigator.clipboard.write([new ClipboardItem(parts)]);
        }
        devlog('copy.restored', { reason: 'on' });
        return true;
      } catch (error) {
        // The page's own write goes ahead (with stand-ins).
        devlog('copy.restored', { reason: 'off', error });
        return false;
      }
    },
  };
}
