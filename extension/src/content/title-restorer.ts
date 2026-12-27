/**
 * Chat titles on screen (P8.4 part B, owner-approved plan): the sidebar
 * rows and the chat header show titles the site generated from the
 * stand-ins it received, or a renamed title saved with stand-ins. Titles
 * belong to every chat of the site, so their stand-ins are looked up in the
 * site's conversations (the vault's cross-chat lookup; a single name part
 * by its site record, schema version 4) and restored when exactly one real
 * value matches; the conversation shown restores from its own mappings.
 *
 * Display only: only the text nodes of the adapter's title elements and the
 * attributes it names (tooltips, accessible names) change; links, IDs and
 * keys the site reads back never do, nor anything inside an editable or
 * protected surface (a rename box keeps the stand-in the site gave it).
 * Rows the site renders later (lazy loading, re-renders) are restored as
 * they appear; restoring's own writes are recognised and never fed back.
 */
import type { TitleSurfaces } from '@/src/adapters/types.ts';
import {
  candidateKey,
  standInCandidates,
} from '@/src/core/restore/candidates.ts';
import {
  createRestoreMatcher,
  type RestoreMatcher,
  type StandInMapping,
  type StandInSource,
} from '@/src/core/restore/index.ts';
import { devlog } from '@/src/shared/devlog.ts';
import { MAX_LOOKUP_TEXTS } from '@/src/shared/vault-protocol.ts';
import {
  applyReplacements,
  collect,
  isOwnAttributeWrite,
  restoreAttributes,
  restoredString,
  type WrittenAttributes,
} from './dom-text.ts';

export interface TitleRestorerOptions {
  surfaces: TitleSurfaces;
  /** The conversation's own mappings (and the AI-memory ones). */
  source: StandInSource;
  /** The vault lookup of title text (the session's lookupTitles). */
  lookup: (
    texts: readonly string[],
  ) => Promise<(StandInMapping | 'ambiguous' | null)[]>;
  signal: AbortSignal;
  root?: Node;
}

export interface TitleRestorer {
  /** Forgets every title mapping (the vault's values were deleted). */
  reset(): void;
  /** True for a stand-in a title lookup resolved (any case). */
  isKnown(value: string): boolean;
  /**
   * A title with its stand-ins restored (the chat's own and the titles'
   * lookups), or null when it holds none: the rename box's real title.
   */
  restore(text: string): string | null;
}

/** Remembered texts already asked for, before the set starts over. */
const MAX_ASKED = 5_000;

/** A single capitalised word: a stand-in name part's shape. */
const NAME_WORD =
  /(?<![\p{L}\p{N}'’-])\p{Lu}[\p{Ll}\p{M}'’-]{2,}(?![\p{L}\p{N}])/gu;

export function startTitleRestorer({
  surfaces,
  source,
  lookup,
  signal,
  root = document.documentElement,
}: TitleRestorerOptions): TitleRestorer {
  const textSelector = surfaces.text.join(', ');
  const attributeNames = [
    ...new Set(surfaces.attributes.map((entry) => entry.attribute)),
  ];
  const attributeSelector = surfaces.attributes
    .map((entry) => entry.selector)
    .join(', ');
  const anySelector = [textSelector, attributeSelector]
    .filter((selector) => selector !== '')
    .join(', ');

  /** Title mappings found by lookup, by their stand-in in lower case. */
  const titles = new Map<string, StandInMapping>();
  const asked = new Set<string>();
  const queue: string[] = [];
  let looking = false;
  let titleVersion = 0;
  let matcher: RestoreMatcher = createRestoreMatcher([]);
  let built = { source: -1, titles: -1 };
  const writtenText = new WeakMap<Text, string>();
  const writtenAttributes: WrittenAttributes = new WeakMap();
  const pending = new Set<Element>();
  let frame: number | null = null;

  const refreshMatcher = (): boolean => {
    if (built.source === source.version && built.titles === titleVersion) {
      return false;
    }
    built = { source: source.version, titles: titleVersion };
    // The conversation's own mappings first: they win over a title lookup
    // of the same stand-in.
    const own = source.mappings();
    const ownKeys = new Set(own.map((m) => m.standIn.toLowerCase()));
    matcher = createRestoreMatcher([
      ...own,
      ...[...titles.values()].filter(
        (m) => !ownKeys.has(m.standIn.toLowerCase()),
      ),
    ]);
    return true;
  };

  const known = (key: string): boolean => {
    if (asked.has(key)) return true;
    for (const mapping of source.mappings()) {
      if (candidateKey(mapping.standIn) === key) return true;
    }
    return false;
  };

  /** Stand-in shapes in `text` not known or asked for yet, queued. */
  const enqueueCandidates = (text: string): void => {
    const found = standInCandidates(text, known, MAX_LOOKUP_TEXTS);
    for (const match of text.matchAll(NAME_WORD)) {
      const key = candidateKey(match[0]);
      if (!known(key) && !found.includes(match[0])) found.push(match[0]);
    }
    for (const candidate of found) {
      const key = candidateKey(candidate);
      if (asked.has(key)) continue;
      if (asked.size >= MAX_ASKED) asked.clear();
      asked.add(key);
      queue.push(candidate);
    }
    void drain();
  };

  // Read through a function after an await: the signal changes meanwhile.
  const stopped = (): boolean => signal.aborted;

  /** One lookup at a time, in batches; a match restores every title. */
  const drain = async (): Promise<void> => {
    if (looking || queue.length === 0 || signal.aborted) return;
    looking = true;
    try {
      for (
        let batch = queue.splice(0, MAX_LOOKUP_TEXTS);
        batch.length > 0;
        batch = queue.splice(0, MAX_LOOKUP_TEXTS)
      ) {
        const results = await lookup(batch);
        if (stopped()) return;
        let matched = 0;
        let ambiguous = 0;
        for (const result of results) {
          if (result === 'ambiguous') ambiguous += 1;
          if (result === null || result === 'ambiguous') continue;
          const key = result.standIn.toLowerCase();
          if (titles.has(key)) continue;
          titles.set(key, result);
          matched += 1;
        }
        if (matched > 0 || ambiguous > 0) {
          devlog('restore.titles', { count: matched, ambiguous });
        }
        if (matched > 0) {
          titleVersion += 1;
          scanAll();
        }
      }
    } finally {
      looking = false;
    }
  };

  const restoreText = (element: Element): number => {
    const collected = collect(element);
    if (collected.text === '') return 0;
    // Text restoring wrote holds real values: never looked up again.
    const ours = collected.segments.some(
      (segment) => writtenText.get(segment.node) === segment.node.nodeValue,
    );
    const found = matcher.find(collected.text, collected.edges);
    if (found.length > 0) applyReplacements(collected, found, writtenText);
    if (!ours) {
      let rest = '';
      let cursor = 0;
      for (const r of found) {
        rest += `${collected.text.slice(cursor, r.start)}\n`;
        cursor = r.end;
      }
      enqueueCandidates(rest + collected.text.slice(cursor));
    }
    return found.length;
  };

  const restoreLabels = (element: Element): number => {
    const names = surfaces.attributes
      .filter((entry) => element.matches(entry.selector))
      .map((entry) => entry.attribute);
    if (names.length === 0) return 0;
    for (const name of names) {
      const value = element.getAttribute(name);
      if (
        value !== null &&
        !isOwnAttributeWrite(writtenAttributes, element, name) &&
        restoredString(value, matcher) === null
      ) {
        enqueueCandidates(value);
      }
    }
    return restoreAttributes(element, names, matcher, writtenAttributes);
  };

  const run = (): void => {
    frame = null;
    if (signal.aborted) return;
    refreshMatcher();
    const elements = [...pending];
    pending.clear();
    let count = 0;
    for (const element of elements) {
      if (!element.isConnected) continue;
      if (textSelector !== '' && element.matches(textSelector)) {
        count += restoreText(element);
      }
      if (attributeSelector !== '' && element.matches(attributeSelector)) {
        count += restoreLabels(element);
      }
    }
    if (count > 0) devlog('restore.applied', { count });
  };

  const schedule = (): void => {
    frame ??= requestAnimationFrame(run);
  };

  /** Title surfaces at or inside `node`, or the one around it. */
  const enqueue = (node: Node): void => {
    if (anySelector === '') return;
    const element = node instanceof Element ? node : node.parentElement;
    if (!element?.isConnected) return;
    const around = textSelector === '' ? null : element.closest(textSelector);
    if (around !== null) pending.add(around);
    if (element.matches(anySelector)) pending.add(element);
    if (node instanceof Element) {
      for (const inside of Array.from(node.querySelectorAll(anySelector))) {
        pending.add(inside);
      }
    }
    if (pending.size > 0) schedule();
  };

  const scanAll = (): void => {
    if (
      anySelector === '' ||
      !(root instanceof Element || root instanceof Document)
    ) {
      return;
    }
    for (const element of Array.from(root.querySelectorAll(anySelector))) {
      pending.add(element);
    }
    schedule();
  };

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const { target } = record;
      if (record.type === 'characterData') {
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
          record.attributeName !== null &&
          isOwnAttributeWrite(writtenAttributes, target, record.attributeName)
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
    attributes: attributeNames.length > 0,
    ...(attributeNames.length > 0 ? { attributeFilter: attributeNames } : {}),
  });

  const unsubscribe = source.subscribe(() => {
    if (refreshMatcher()) scanAll();
  });
  scanAll();

  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      unsubscribe();
      if (frame !== null) cancelAnimationFrame(frame);
      pending.clear();
      queue.length = 0;
    },
    { once: true },
  );

  return {
    reset() {
      titles.clear();
      asked.clear();
      queue.length = 0;
      titleVersion += 1;
      // Restored text stays on screen until the site renders it again.
    },
    isKnown: (value) => titles.has(value.toLowerCase()),
    restore(text) {
      refreshMatcher();
      return restoredString(text, matcher);
    },
  };
}
