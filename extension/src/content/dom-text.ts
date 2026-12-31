/**
 * Reading and rewriting page text for restoring (the reply restorer and
 * the title restorer): text is collected per surface with each text node's
 * span, replacements go back into the existing text nodes (never new or
 * removed nodes), and display-only attributes are rewritten in place.
 */
import type { Replacement, RestoreMatcher } from '@/src/core/restore/index.ts';
import type { EntityType } from '@/src/shared/entities.ts';

/** Inserted between blocks so stand-ins never match across them. */
export const SEPARATOR = '\n';

export const BLOCK_TAGS = new Set([
  'ARTICLE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIGCAPTION',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TD',
  'TH',
  'TR',
  'UL',
]);

const SKIP_TAGS = new Set([
  'INPUT',
  'NOSCRIPT',
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'TEXTAREA',
]);

/**
 * Protected surfaces: text the user can edit (composer, edit boxes, rename
 * boxes) and any subtree a rich-text editor manages, editable at the moment
 * or not (an editor switched to read-only keeps its root class). An editor
 * treats DOM changes inside it as user edits and may save or sync them to
 * the site, so nothing in these is ever rewritten: stand-ins stay, and are
 * counted apart from leaks.
 */
export const PROTECTED = [
  '[contenteditable]:not([contenteditable="false"])',
  'textarea',
  'input',
  // ProseMirror, Lexical, Slate, CodeMirror 6, Monaco, Quill.
  '.ProseMirror',
  '[data-lexical-editor]',
  '[data-slate-editor]',
  '.cm-editor',
  '.monaco-editor',
  '.ql-editor',
].join(', ');

export function isProtected(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest(PROTECTED) != null;
}

/**
 * Attributes shown to the user (tooltips, accessible names and
 * descriptions) that restoring may rewrite on elements outside protected
 * surfaces (owner decision, P8.4). Never ids, links or data attributes the
 * site reads back.
 */
export const DISPLAY_ATTRIBUTES = [
  'title',
  'aria-label',
  'aria-description',
] as const;

export type DisplayAttribute = (typeof DISPLAY_ATTRIBUTES)[number];

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

export interface CollectedText {
  text: string;
  segments: TextSegment[];
  /**
   * Offsets where one element's text ends and another's begins, neither
   * element holding the other (sibling spans such as a label and a file
   * name). Formatting inside a word ("<b>Long</b>er") is not an edge.
   */
  edges: Set<number>;
}

/**
 * The text of `root` as one string, with each text node's span in it.
 * `read` gives a node's text (default: as shown); the restorer reads the
 * site's own text of the nodes it rewrote.
 */
export function collect(
  root: Element,
  read: (node: Text) => string = (node) => node.nodeValue ?? '',
): CollectedText {
  let text = '';
  const segments: TextSegment[] = [];
  const edges = new Set<number>();
  let previous: Element | null = null;
  const separate = (): void => {
    if (text !== '' && !text.endsWith(SEPARATOR)) text += SEPARATOR;
  };
  const walk = (parent: Node): void => {
    for (const child of Array.from(parent.childNodes)) {
      if (child instanceof Text) {
        const value = read(child);
        if (value === '') continue;
        const owner = child.parentElement;
        if (
          previous !== null &&
          owner !== null &&
          previous !== owner &&
          !previous.contains(owner) &&
          !owner.contains(previous) &&
          !text.endsWith(SEPARATOR)
        ) {
          edges.add(text.length);
        }
        previous = owner;
        segments.push({
          node: child,
          start: text.length,
          end: text.length + value.length,
        });
        text += value;
      } else if (child instanceof Element) {
        if (
          SKIP_TAGS.has(child.tagName) ||
          child.tagName === 'BR' ||
          child.matches(PROTECTED)
        ) {
          separate();
          continue;
        }
        const block = BLOCK_TAGS.has(child.tagName);
        if (block) separate();
        walk(child);
        if (block) separate();
      }
    }
  };
  if (!root.closest(PROTECTED)) walk(root);
  return { text, segments, edges };
}

/**
 * Writes the replacements into the existing text nodes. Each real value goes
 * into the node where its stand-in starts; characters of the stand-in that
 * spilled into later nodes are removed from those nodes. Only nodeValue is
 * changed, so the page's own element tree stays exactly as rendered.
 */
/** Where a real value was written into a text node (offsets in its text). */
export interface RestoredSpan {
  readonly start: number;
  readonly end: number;
  readonly standIn: string;
  readonly real: string;
  /** The value's type (a part of a name is PERSON), when known. */
  readonly entity?: EntityType | null;
}

export function applyReplacements(
  collected: CollectedText,
  replacements: readonly Replacement[],
  written: WeakMap<Text, string>,
  originals?: WeakMap<Text, string>,
  /** Receives, per node written, where its real values now are. */
  restored?: WeakMap<Text, readonly RestoredSpan[]>,
): number {
  /** Spans of the segments written now (a no-op write is not counted). */
  const changed: { start: number; end: number }[] = [];
  for (const segment of collected.segments) {
    let out = '';
    let pos = segment.start;
    let touched = false;
    const spans: RestoredSpan[] = [];
    for (const r of replacements) {
      if (r.end <= segment.start || r.start >= segment.end) continue;
      touched = true;
      out += collected.text.slice(pos, Math.max(r.start, pos));
      if (r.start >= segment.start) {
        spans.push({
          start: out.length,
          end: out.length + r.real.length,
          standIn: r.standIn,
          real: r.real,
          ...(r.entity === undefined ? {} : { entity: r.entity }),
        });
        out += r.real;
      }
      pos = Math.min(r.end, segment.end);
    }
    // A surface can turn into an editor between collecting and writing.
    if (!touched || isProtected(segment.node)) continue;
    out += collected.text.slice(pos, segment.end);
    const { node } = segment;
    if (out !== node.nodeValue) {
      // The first write over the site's text keeps that text, so a later
      // pass can restore from it again (a whole name over a part).
      if (originals !== undefined && written.get(node) !== node.nodeValue) {
        originals.set(node, node.nodeValue ?? '');
      }
      written.set(node, out);
      node.nodeValue = out;
      restored?.set(node, spans);
      changed.push(segment);
    }
  }
  return replacements.filter((r) =>
    changed.some((span) => r.start < span.end && span.start < r.end),
  ).length;
}

/** `value` with every stand-in `matcher` finds replaced by its real value. */
export function restoredString(
  value: string,
  matcher: RestoreMatcher,
): string | null {
  const found = matcher.find(value);
  if (found.length === 0) return null;
  let next = '';
  let cursor = 0;
  for (const r of found) {
    next += value.slice(cursor, r.start) + r.real;
    cursor = r.end;
  }
  return next + value.slice(cursor);
}

/** What restoring last wrote into each attribute (to skip its own writes). */
export type WrittenAttributes = WeakMap<Element, Map<string, string>>;

/** True when the attribute holds exactly what restoring wrote into it. */
export function isOwnAttributeWrite(
  written: WrittenAttributes,
  element: Element,
  name: string,
): boolean {
  const value = element.getAttribute(name);
  return value !== null && written.get(element)?.get(name) === value;
}

/**
 * Rewrites the named attributes of `element` (outside protected surfaces);
 * returns how many stand-ins were replaced.
 */
export function restoreAttributes(
  element: Element,
  names: readonly string[],
  matcher: RestoreMatcher,
  written: WrittenAttributes,
): number {
  if (isProtected(element)) return 0;
  let count = 0;
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value === null || value === '') continue;
    const next = restoredString(value, matcher);
    if (next === null || next === value) continue;
    count += matcher.find(value).length;
    let own = written.get(element);
    if (own === undefined) {
      own = new Map();
      written.set(element, own);
    }
    own.set(name, next);
    element.setAttribute(name, next);
  }
  return count;
}
