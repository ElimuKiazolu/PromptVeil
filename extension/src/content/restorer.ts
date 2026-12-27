import type { SiteAdapter } from '@/src/adapters/types.ts';
import {
  createRestoreMatcher,
  type RestoreMatcher,
  type StandInSource,
} from '@/src/core/restore/index.ts';
import { devlog } from '@/src/shared/devlog.ts';
import {
  BLOCK_TAGS,
  DISPLAY_ATTRIBUTES,
  PROTECTED,
  applyReplacements,
  collect,
  isOwnAttributeWrite,
  isProtected,
  restoreAttributes,
  type CollectedText,
  type RestoredSpan,
  type WrittenAttributes,
} from './dom-text.ts';
/** What the restorer wrote, for tooltips and the keyboard tour (P9.2). */
export interface RestoredText {
  /** The real value at `offset` of `node`, if restoring put one there. */
  spanAt(node: Text, offset: number): RestoredSpan | null;
  /** Every real value restoring wrote under `root`, in document order. */
  spansIn(root: Node): { node: Text; span: RestoredSpan }[];
  /** Called after each pass that wrote something. */
  onChange(listener: () => void): () => void;
}

export interface RestorerOptions {
  adapter: SiteAdapter;
  source: StandInSource;
  /** Disconnects the observer and cancels pending work when aborted. */
  signal: AbortSignal;
  /**
   * Subtree to observe. Defaults to the document element, which exists even
   * at document_start, before <body> does.
   */
  root?: Node;
  /** Quiet time after which a reply counts as finished. */
  quietMs?: number;
  /**
   * Told the text of each reply once it settled, as the site wrote it (for
   * the cross-chat lookup of stand-ins this conversation does not know).
   */
  onSettled?: (text: string) => void;
}

const DEFAULT_QUIET_MS = 1500;

/** Outermost protected surfaces in or around `root`. */
function protectedSurfaces(root: Element): Element[] {
  const around = root.closest(PROTECTED);
  if (around) return [around];
  return Array.from(root.querySelectorAll(PROTECTED)).filter(
    (el) => el.parentElement?.closest(PROTECTED) == null,
  );
}

/** `block` and its descendants that carry a display-only attribute. */
const WITH_DISPLAY_ATTRIBUTE = DISPLAY_ATTRIBUTES.map(
  (name) => `[${name}]`,
).join(', ');
/** The last non-empty text node under `root`, searching from the end. */
function lastTextIn(root: Node): Text | null {
  for (let n = root.lastChild; n !== null; n = n.previousSibling) {
    if (n instanceof Text) {
      if (n.nodeValue) return n;
      continue;
    }
    const inner = lastTextIn(n);
    if (inner) return inner;
  }
  return null;
}

function blockOf(node: Node, container: HTMLElement): Element {
  let el = node instanceof Element ? node : node.parentElement;
  while (el && el !== container && !BLOCK_TAGS.has(el.tagName)) {
    el = el.parentElement;
  }
  return el ?? container;
}

/**
 * Shows real values in place of stand-ins in the conversation, including
 * while replies stream, without changing the page's element structure.
 *
 * Work is batched per animation frame and limited to the blocks that
 * changed. Our own writes are recognised and ignored, so the observer never
 * feeds itself; if the page writes a stand-in back, it is restored again.
 */
export function startRestorer({
  adapter,
  source,
  signal,
  root = document.documentElement,
  quietMs = DEFAULT_QUIET_MS,
  onSettled,
}: RestorerOptions): RestoredText {
  /** Real values written, per node; valid while our write stands. */
  const restoredSpans = new WeakMap<Text, readonly RestoredSpan[]>();
  const changeListeners = new Set<() => void>();
  // A restorer that never started has written nothing (and its maps below
  // are never set up).
  const startedAborted = signal.aborted;
  const current = (node: Text): readonly RestoredSpan[] =>
    !startedAborted && writtenText.get(node) === node.nodeValue
      ? (restoredSpans.get(node) ?? [])
      : [];
  const api: RestoredText = {
    spanAt: (node, offset) =>
      current(node).find((s) => s.start <= offset && offset <= s.end) ?? null,
    spansIn(within) {
      const out: { node: Text; span: RestoredSpan }[] = [];
      const doc = within.ownerDocument ?? document;
      const walker = doc.createTreeWalker(within, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        if (!(n instanceof Text)) continue;
        for (const span of current(n)) out.push({ node: n, span });
      }
      return out;
    },
    onChange(listener) {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
  };
  if (signal.aborted) return api;

  let matcher: RestoreMatcher = createRestoreMatcher([]);
  let matcherVersion = -1;
  const pending = new Set<Element>();
  const writtenText = new WeakMap<Text, string>();
  /** The site's text of each node restoring rewrote (before the rewrite). */
  const siteText = new WeakMap<Text, string>();
  /**
   * A node's text as the site wrote it: its kept original while our write
   * is still in place, else what it shows (the site wrote it since). Every
   * pass matches the site's text, so mappings added later (a whole name
   * from another chat) win over what an earlier pass restored (a part).
   */
  const readSite = (node: Text): string => {
    const shown = node.nodeValue ?? '';
    const ours = writtenText.get(node) === shown;
    return ours ? (siteText.get(node) ?? shown) : shown;
  };
  const writtenHref = new WeakMap<Element, string>();
  const writtenAttributes: WrittenAttributes = new WeakMap();
  const settled = new WeakSet<HTMLElement>();
  const quietTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  /** Stand-ins last reported per protected surface. */
  const protectedCounts = new WeakMap<Element, number>();
  let frame: number | null = null;

  const isSettled = (container: HTMLElement): boolean =>
    !adapter.isAssistantMessage(container) || settled.has(container);

  const restoreLinks = (block: Element): void => {
    const anchors = Array.from(block.querySelectorAll('a[href]'));
    if (block instanceof HTMLAnchorElement) anchors.push(block);
    for (const anchor of anchors) {
      if (isProtected(anchor)) continue;
      const href = anchor.getAttribute('href') ?? '';
      if (!/^(?:mailto|tel):/i.test(href)) continue;
      const found = matcher.find(href);
      if (found.length === 0) continue;
      let next = '';
      let cursor = 0;
      for (const r of found) {
        next += href.slice(cursor, r.start) + r.real;
        cursor = r.end;
      }
      next += href.slice(cursor);
      writtenHref.set(anchor, next);
      anchor.setAttribute('href', next);
    }
  };

  /** Restores one block; returns how many stand-ins were replaced. */
  const restoreBlock = (block: Element, container: HTMLElement): number => {
    const collected = collect(block, readSite);
    let found = matcher.find(collected.text, collected.edges);
    if (!isSettled(container)) {
      // While a reply streams, its final word may still be growing; a
      // stand-in that ends exactly there waits until the reply settles.
      const last = lastTextIn(container);
      const tail = collected.segments.find((s) => s.node === last);
      if (tail) found = found.filter((r) => r.end < tail.end);
    }
    const replaced =
      found.length > 0
        ? applyReplacements(
            collected,
            found,
            writtenText,
            siteText,
            restoredSpans,
          )
        : 0;
    if (replaced > 0) for (const listener of changeListeners) listener();
    restoreLinks(block);
    // Tooltips and accessible names inside the message (e.g. a memory
    // line's file path): display only, outside protected surfaces.
    const labelled = Array.from(block.querySelectorAll(WITH_DISPLAY_ATTRIBUTE));
    if (block.matches(WITH_DISPLAY_ATTRIBUTE)) labelled.push(block);
    let attributes = 0;
    for (const element of labelled) {
      attributes += restoreAttributes(
        element,
        DISPLAY_ATTRIBUTES,
        matcher,
        writtenAttributes,
      );
    }
    return replaced + attributes;
  };

  /** Rebuilds the matcher if mappings changed; true when it did. */
  const refreshMatcher = (): boolean => {
    if (source.version === matcherVersion) return false;
    matcherVersion = source.version;
    matcher = createRestoreMatcher(source.mappings());
    // New mappings may apply to text that is already on screen.
    for (const container of adapter.getMessageContainers()) {
      pending.add(container);
    }
    return true;
  };

  /**
   * Reports stand-ins left in the protected surfaces of a settled message,
   * once per surface and only when the number changed. Not a leak: those
   * surfaces are deliberately left alone.
   */
  const reportProtected = (container: HTMLElement): void => {
    for (const surface of protectedSurfaces(container)) {
      const count = matcher.countOccurrences(surface.textContent);
      if (protectedCounts.get(surface) === count) continue;
      protectedCounts.set(surface, count);
      if (count > 0) devlog('restore.protected', { count });
    }
  };

  /**
   * Development builds: why each counted stand-in stayed (its rule, the
   * reason and the tag names around it), so a live leak count can be
   * explained without its text. At most five per message.
   */
  const explainLeaks = (
    collected: CollectedText,
    container: HTMLElement,
  ): void => {
    for (const note of matcher
      .explainLeaks(collected.text, collected.edges)
      .slice(0, 5)) {
      const segment = collected.segments.find(
        (s) => s.start <= note.start && note.start < s.end,
      );
      const tags: string[] = [];
      for (
        let el = segment?.node.parentElement ?? null;
        el !== null && el !== container && tags.length < 4;
        el = el.parentElement
      ) {
        tags.unshift(el.tagName);
      }
      devlog('restore.leak', {
        leak: {
          type: note.entity ?? '-',
          boundary: note.boundary,
          why: note.why,
          at: tags.join('>') || '-',
        },
      });
    }
  };

  const finalize = (container: HTMLElement): void => {
    clearTimeout(quietTimers.get(container));
    quietTimers.delete(container);
    if (signal.aborted || !container.isConnected) return;
    settled.add(container);
    if (refreshMatcher()) schedule();
    const count = restoreBlock(container, container);
    if (count > 0) devlog('restore.applied', { count });
    // Leak check: stand-in text still visible after the final pass.
    const after = collect(container);
    const leaks = matcher.countOccurrences(after.text);
    devlog('restore.leak-check', { count: leaks });
    if (import.meta.env.DEV && leaks > 0) explainLeaks(after, container);
    // The lookup reads the reply as the site wrote it: a stand-in partly
    // restored here ("Hazel Fisher" shown as "Priya Fisher") is still
    // found whole.
    onSettled?.(collect(container, readSite).text);
    reportProtected(container);
  };

  const markActive = (container: HTMLElement): void => {
    if (!adapter.isAssistantMessage(container)) return;
    settled.delete(container);
    clearTimeout(quietTimers.get(container));
    quietTimers.set(
      container,
      setTimeout(() => {
        finalize(container);
      }, quietMs),
    );
  };

  const hasPendingAncestor = (
    block: Element,
    container: HTMLElement,
    blocks: ReadonlySet<Element>,
  ): boolean => {
    for (
      let el = block.parentElement;
      el !== null && el !== container.parentElement;
      el = el.parentElement
    ) {
      if (blocks.has(el)) return true;
    }
    return false;
  };

  const run = (): void => {
    frame = null;
    if (signal.aborted) return;
    refreshMatcher();
    const blocks = new Set(pending);
    pending.clear();
    let count = 0;
    for (const block of blocks) {
      if (!block.isConnected) continue;
      const container = adapter.getMessageContainer(block);
      if (!container || hasPendingAncestor(block, container, blocks)) continue;
      if (!settled.has(container) && adapter.isReplyComplete?.(container)) {
        finalize(container);
        continue;
      }
      count += restoreBlock(block, container);
      // Settled messages have no quiet timer; their surfaces are reported
      // here (each only when its count changes).
      if (settled.has(container) && adapter.isAssistantMessage(container)) {
        reportProtected(container);
      }
    }
    if (count > 0) devlog('restore.applied', { count });
  };

  const schedule = (): void => {
    frame ??= requestAnimationFrame(run);
  };

  const enqueue = (node: Node): void => {
    if (!node.isConnected) return;
    const container = adapter.getMessageContainer(node);
    if (container) {
      pending.add(blockOf(node, container));
      markActive(container);
      schedule();
      return;
    }
    // A subtree holding whole messages (first render, switching chats).
    if (node instanceof Element) {
      const inside = adapter.getMessageContainers(node);
      for (const message of inside) {
        pending.add(message);
        markActive(message);
      }
      if (inside.length > 0) schedule();
    }
  };

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const { target } = record;
      if (record.type === 'characterData') {
        // Our own write: nothing to do.
        if (
          target instanceof Text &&
          writtenText.get(target) === target.nodeValue
        ) {
          continue;
        }
        enqueue(target);
      } else if (record.type === 'attributes') {
        if (
          target instanceof Element &&
          (record.attributeName === 'href'
            ? writtenHref.get(target) === target.getAttribute('href')
            : record.attributeName !== null &&
              isOwnAttributeWrite(
                writtenAttributes,
                target,
                record.attributeName,
              ))
        ) {
          continue;
        }
        enqueue(target);
      } else {
        for (const added of Array.from(record.addedNodes)) enqueue(added);
      }
    }
  });

  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['href', ...DISPLAY_ATTRIBUTES],
  });

  // Mappings can change without the page changing (loaded from the vault
  // after a refresh, another tab's send, or dropped): rescan then too.
  const unsubscribe = source.subscribe(() => {
    if (refreshMatcher()) schedule();
  });

  // Catch up on messages already on screen. They are not streaming, so they
  // count as settled until they change.
  for (const container of adapter.getMessageContainers()) {
    pending.add(container);
    settled.add(container);
  }
  schedule();
  devlog('restore.started');

  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      unsubscribe();
      if (frame !== null) cancelAnimationFrame(frame);
      for (const timer of quietTimers.values()) clearTimeout(timer);
      quietTimers.clear();
      pending.clear();
      devlog('restore.stopped');
    },
    { once: true },
  );
  return api;
}
