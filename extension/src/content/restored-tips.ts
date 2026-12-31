/**
 * Restored values in the chat (S3): a dotted Sage underline drawn by the
 * CSS Custom Highlight API (no element is added to the site's text, so its
 * layout and text stay as they are), a tooltip on hover, and a keyboard
 * tour: Alt+Shift+R moves to the next restored value on screen and opens
 * its tooltip with the focus in it; Esc closes it and the focus goes back.
 */
import type { StandInSource } from '@/src/core/restore/index.ts';
import type { EntityType } from '@/src/shared/entities.ts';
import type { UiHost } from '@/src/ui/layer/host.ts';
import {
  createRestoredTip,
  type RestoredTip,
} from '@/src/ui/restored/tooltip.ts';
import type { RestoredSpan } from './dom-text.ts';
import type { RestoredText } from './restorer.ts';

export interface RestoredTipsOptions {
  readonly host: UiHost;
  readonly restored: RestoredText;
  /** The conversation's mappings (each stand-in's type). */
  readonly source: StandInSource;
  readonly typeLabel: (type: EntityType) => string;
  /** False when the user switched tooltips off (settings.restoreTooltips). */
  readonly enabled: () => boolean;
  readonly signal: AbortSignal;
  readonly doc?: Document;
}

/** The highlight's name (also in the page's one style rule). */
export const HIGHLIGHT_NAME = 'promptveil-restored';

interface Hit {
  readonly node: Text;
  readonly span: RestoredSpan;
}

function rangeOf(doc: Document, hit: Hit): Range {
  const range = doc.createRange();
  range.setStart(hit.node, Math.min(hit.span.start, hit.node.length));
  range.setEnd(hit.node, Math.min(hit.span.end, hit.node.length));
  return range;
}

/** The text position under a point, where the browser can tell. */
function textAt(
  doc: Document,
  x: number,
  y: number,
): { node: Node; offset: number } | null {
  if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(x, y);
    return position === null
      ? null
      : { node: position.offsetNode, offset: position.offset };
  }
  return null;
}

export function startRestoredTips(options: RestoredTipsOptions): void {
  const doc = options.doc ?? document;
  const { restored, signal } = options;
  let tip: RestoredTip | null = null;
  let tourIndex = -1;
  let returnFocus: HTMLElement | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let frame: number | null = null;
  let pointer: { x: number; y: number } | null = null;

  const tipFor = (): RestoredTip => {
    tip ??= createRestoredTip(options.host, doc, () => {
      returnFocus?.focus();
      returnFocus = null;
    });
    return tip;
  };

  const typeOf = (span: RestoredSpan): string => {
    const mapping = options.source
      .mappings()
      .find((entry) => entry.standIn === span.standIn);
    return options.typeLabel(span.entity ?? mapping?.entity ?? 'CUSTOM');
  };

  const show = (hit: Hit, focus: boolean): void => {
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = null;
    const rect = rangeOf(doc, hit).getBoundingClientRect();
    tipFor().show(
      { type: typeOf(hit.span), standIn: hit.span.standIn },
      rect,
      focus,
    );
  };

  const hideSoon = (): void => {
    if (tip === null || !tip.isOpen() || hideTimer !== null) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (tip !== null && !tip.hovered()) tip.hide();
    }, 300);
  };

  const onFrame = (): void => {
    frame = null;
    if (pointer === null || !options.enabled()) return;
    const at = textAt(doc, pointer.x, pointer.y);
    if (at === null || !(at.node instanceof Text)) {
      hideSoon();
      return;
    }
    const span = restored.spanAt(at.node, at.offset);
    if (span === null) {
      hideSoon();
      return;
    }
    // The pointer must be over the value's own box, not just near it.
    const hit = { node: at.node, span };
    const box = rangeOf(doc, hit).getBoundingClientRect();
    if (
      pointer.x < box.left - 1 ||
      pointer.x > box.right + 1 ||
      pointer.y < box.top - 1 ||
      pointer.y > box.bottom + 1
    ) {
      hideSoon();
      return;
    }
    show(hit, false);
  };

  doc.addEventListener(
    'pointermove',
    (event) => {
      pointer = { x: event.clientX, y: event.clientY };
      frame ??= requestAnimationFrame(onFrame);
    },
    { passive: true, capture: true, signal },
  );

  // Alt+Shift+R: the next restored value on screen, with its tooltip.
  doc.addEventListener(
    'keydown',
    (event) => {
      if (
        !event.isTrusted ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.code !== 'KeyR' ||
        !options.enabled()
      ) {
        return;
      }
      const body = doc.body as HTMLElement | null;
      if (body === null) return;
      const hits = restored.spansIn(body).filter((hit) => {
        const rect = rangeOf(doc, hit).getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      if (hits.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      tourIndex = (tourIndex + 1) % hits.length;
      const hit = hits[tourIndex];
      if (hit === undefined) return;
      if (doc.activeElement instanceof HTMLElement && tip?.isOpen() !== true) {
        returnFocus = doc.activeElement;
      }
      hit.node.parentElement?.scrollIntoView({ block: 'nearest' });
      show(hit, true);
    },
    { capture: true, signal },
  );

  // The underline: every restored value in one highlight, refreshed after
  // the restorer writes (at most twice a second).
  const registry =
    typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;
  if (registry !== null && typeof Highlight === 'function') {
    const style = doc.createElement('style');
    style.textContent = `::highlight(${HIGHLIGHT_NAME}) { text-decoration-line: underline; text-decoration-style: dotted; text-decoration-color: #8fa89a; text-decoration-thickness: 1px; text-underline-offset: 3px; }`;
    (doc.querySelector('head') ?? doc.documentElement).append(style);
    let refresh: ReturnType<typeof setTimeout> | null = null;
    const update = (): void => {
      refresh = null;
      const body = doc.body as HTMLElement | null;
      if (body === null || !options.enabled()) {
        registry.delete(HIGHLIGHT_NAME);
        return;
      }
      registry.set(
        HIGHLIGHT_NAME,
        new Highlight(
          ...restored.spansIn(body).map((hit) => rangeOf(doc, hit)),
        ),
      );
    };
    const stop = restored.onChange(() => {
      refresh ??= setTimeout(update, 500);
    });
    signal.addEventListener(
      'abort',
      () => {
        stop();
        if (refresh !== null) clearTimeout(refresh);
        registry.delete(HIGHLIGHT_NAME);
        style.remove();
      },
      { once: true },
    );
  }

  signal.addEventListener(
    'abort',
    () => {
      if (frame !== null) cancelAnimationFrame(frame);
      if (hideTimer !== null) clearTimeout(hideTimer);
      tip?.dispose();
    },
    { once: true },
  );
}
