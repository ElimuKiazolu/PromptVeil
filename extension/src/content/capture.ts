/**
 * Structure capture for the assisted live checks (development builds only;
 * release-gating run, 31 Dec 2026): what a site's writing card is made of
 * and which requests the page sent, so its adapter can follow a site
 * change. Nothing of the user's text leaves the tab: elements come back as
 * tag, role, data-attribute names, a few class names and text lengths; only
 * short control labels ("Copy", "Send via Gmail") are kept as words, links
 * as origin and path with their query keys, and every string passes the
 * live run's redaction before the panel shows it.
 */
import { redact } from '@/src/dev/live/redact.ts';

/** One element of the outline. */
export interface OutlineNode {
  readonly tag: string;
  readonly role?: string;
  readonly label?: string;
  readonly classes?: string;
  readonly data?: string;
  readonly href?: string;
  readonly editable?: boolean;
  readonly shadow?: boolean;
  /** Characters of the element's own text (not its children's). */
  readonly text?: number;
  readonly children?: readonly OutlineNode[];
}

export interface PageCapture {
  /** One outline per card found around a matching control. */
  readonly cards: readonly OutlineNode[];
  /** The page's frames (origin and path). */
  readonly frames: readonly string[];
  /** The page's recent API requests (origin and path, newest last). */
  readonly requests: readonly string[];
}

const MAX_NODES = 400;
const MAX_DEPTH = 12;

/** Digits become #, IDs (long hex or mixed runs) :id, then redaction. */
function tidy(text: string, max: number): string {
  const out = redact(text)
    .replace(/[0-9a-f]{8,}(?:-[0-9a-f]{4,})*/giu, ':id')
    .replace(/\d/gu, '#');
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

/** A URL as origin, path (IDs out) and query keys only. */
export function urlShape(href: string, base: string): string {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return 'unparsable';
  }
  if (url.protocol === 'mailto:') {
    return `mailto: keys=${[...url.searchParams.keys()].join(',')}`;
  }
  const path = url.pathname
    .split('/')
    .map((segment) =>
      segment === '' || /^[a-z_-]{1,40}$/iu.test(segment) ? segment : ':id',
    )
    .join('/');
  const keys = [...url.searchParams.keys()].join(',');
  return `${url.origin}${path}${keys === '' ? '' : ` keys=${keys}`}`;
}

/** The text of `element` itself, without its children's. */
function ownText(element: Element): string {
  let text = '';
  for (const node of element.childNodes) {
    if (node.nodeType === 3) text += node.textContent ?? '';
  }
  return text.trim();
}

function isControl(element: Element): boolean {
  return (
    element.tagName === 'BUTTON' ||
    element.tagName === 'A' ||
    element.getAttribute('role') === 'button'
  );
}

/** Labels that are UI wording: a short phrase starting with a UI verb. */
const UI_LABEL =
  /^(?:copy|send|open|edit|share|download|retry|close|more|view|show|hide|save|cancel|insert|replace|apply|preview|expand|collapse|delete|remove|regenerate|good|bad|give)\b[\p{L} .'’-]{0,32}$/iu;

/** A control's label if it is UI wording, else its length only. */
function controlLabel(element: Element): string | undefined {
  const label = (
    element.getAttribute('aria-label') ??
    element.getAttribute('title') ??
    element.textContent
  ).trim();
  if (label === '') return undefined;
  return UI_LABEL.test(label)
    ? tidy(label, 40)
    : `[${String(label.length)} chars]`;
}

export function outline(
  root: Element,
  budget = { left: MAX_NODES },
): OutlineNode {
  budget.left -= 1;
  const data = [...root.attributes]
    .filter((attribute) => attribute.name.startsWith('data-'))
    .map((attribute) =>
      attribute.value.length <= 24
        ? `${attribute.name}=${tidy(attribute.value, 24)}`
        : attribute.name,
    )
    .join(' ');
  const classes = [...root.classList].slice(0, 6).join(' ');
  const text = ownText(root).length;
  const role = root.getAttribute('role');
  const label = isControl(root) ? controlLabel(root) : undefined;
  const href = root.getAttribute('href');
  const children: OutlineNode[] = [];
  const kids = [...root.children, ...(root.shadowRoot?.children ?? [])];
  for (const child of kids) {
    if (budget.left <= 0) break;
    children.push(outline(child, budget));
  }
  return {
    tag: root.tagName.toLowerCase(),
    ...(role === null ? {} : { role }),
    ...(label === undefined ? {} : { label }),
    ...(classes === '' ? {} : { classes }),
    ...(data === '' ? {} : { data }),
    ...(href === null ? {} : { href: urlShape(href, document.baseURI) }),
    ...(root.getAttribute('contenteditable') === null
      ? {}
      : { editable: true }),
    ...(root.shadowRoot === null ? {} : { shadow: true }),
    ...(text === 0 ? {} : { text }),
    ...(children.length === 0 ? {} : { children }),
  };
}

/**
 * The card around a "Send via …" control: the nearest ancestor that also
 * holds a Copy control and some text (the draft).
 */
function cardOf(control: Element): Element {
  let card: Element = control;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const parent = card.parentElement;
    if (parent === null || parent === document.body) break;
    card = parent;
    const copy = [...card.querySelectorAll('button, a, [role="button"]')].some(
      (other) => other !== control && /copy/iu.test(controlLabel(other) ?? ''),
    );
    if (copy && card.textContent.length > 80) break;
  }
  return card;
}

export function capturePage(doc: Document = document): PageCapture {
  const seen = new Set<Element>();
  const cards: OutlineNode[] = [];
  for (const control of doc.querySelectorAll('button, a, [role="button"]')) {
    const label = controlLabel(control);
    if (label === undefined || !/send via|gmail|outlook/iu.test(label)) {
      continue;
    }
    const card = cardOf(control);
    if (seen.has(card)) continue;
    seen.add(card);
    cards.push(outline(card));
  }
  const frames = [...doc.querySelectorAll('iframe')].map((frame) =>
    urlShape(frame.getAttribute('src') ?? 'about:blank', doc.baseURI),
  );
  const requests = performance
    .getEntriesByType('resource')
    .filter(
      (entry): entry is PerformanceResourceTiming =>
        entry instanceof PerformanceResourceTiming &&
        (entry.initiatorType === 'fetch' ||
          entry.initiatorType === 'xmlhttprequest' ||
          entry.initiatorType === 'beacon' ||
          entry.initiatorType === 'other'),
    )
    .slice(-60)
    .map(
      (entry) => `${entry.initiatorType} ${urlShape(entry.name, doc.baseURI)}`,
    );
  return { cards, frames, requests };
}
