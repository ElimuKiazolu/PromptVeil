/**
 * The tab's one in-page layer: a single host element on the document root
 * (never inside the site's own tree, which its framework manages), one
 * closed shadow root, and the parts inside it (notices, the status mark,
 * the Review panel). The page's CSS cannot reach in (`all: initial` on the
 * host, styles only inside the root) and ours never reaches out.
 *
 * The host is put back if the site's code removes it (some frameworks
 * re-render the document root's children). The theme follows the site:
 * its own light or dark markers first, then the page's background, then
 * the system setting.
 *
 * Text goes in through textContent only; no HTML is ever parsed.
 */
import { tokenProperties } from '../tokens.ts';

export type UiTheme = 'light' | 'dark';

export const FONT_STACK =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

export interface UiHostOptions {
  readonly doc?: Document;
  /** 'open' only for tests; the page cannot reach a closed root. */
  readonly shadowMode?: ShadowRootMode;
}

export interface UiHost {
  /**
   * A part's container (created on first use): its own element inside the
   * layer, with its styles added once.
   */
  part(name: string, css: string): HTMLElement;
  /** Removes a part (and the host with the last one). */
  remove(name: string): void;
  /** The current theme; listeners hear every change. */
  theme(): UiTheme;
  onTheme(listener: (theme: UiTheme) => void): () => void;
  /** Sets the bundled font's family (see font.ts) for every part. */
  setFont(family: string | null): void;
  dispose(): void;
}

/** Shared by every part: tokens, font, theme variables. */
export function baseCss(): string {
  return `
:host { all: initial; }
.layer {
  ${tokenProperties()}
  --pv-font: ${FONT_STACK};
  --pv-bg: var(--color-mist);
  --pv-fg: var(--color-graphite);
  --pv-muted: #4d5551;
  --pv-border: color-mix(in srgb, var(--color-spruce) 12%, transparent);
  --pv-focus: var(--color-spruce);
  --pv-chip-bg: var(--color-copper-tint);
  --pv-chip-fg: var(--color-copper-ink);
  --pv-primary-bg: var(--color-spruce);
  --pv-primary-fg: var(--color-mist);
  --pv-warning: var(--color-mustard-ink);
  --pv-error: var(--color-brick);
  font-family: var(--pv-font);
  font-size: 14px;
  line-height: 1.45;
  color: var(--pv-fg);
}
.layer[data-theme='dark'] {
  --pv-bg: var(--color-night);
  --pv-fg: var(--color-mist);
  --pv-muted: #b9c4bd;
  --pv-border: color-mix(in srgb, var(--color-mist) 16%, transparent);
  --pv-focus: var(--color-mist);
  --pv-chip-bg: #3a2418;
  --pv-chip-fg: #f0c6aa;
  --pv-primary-bg: var(--color-mist);
  --pv-primary-fg: var(--color-night);
  --pv-warning: var(--color-mustard);
  --pv-error: var(--color-brick-light);
}
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
`;
}

const HOST_ATTRIBUTE = 'data-promptveil-ui';

/** One host per document. */
const hosts = new WeakMap<Document, UiHost>();

/** Relative luminance of an rgb()/rgba() colour; null when transparent. */
function luminanceOf(color: string): number | null {
  const match = /rgba?\(([^)]+)\)/u.exec(color);
  if (match === null) return null;
  const parts = (match[1] ?? '').split(/[\s,/]+/u).filter(Boolean);
  const [r, g, b, a] = parts.map(Number);
  if (r === undefined || g === undefined || b === undefined) return null;
  if (a !== undefined && a < 0.5) return null;
  const channel = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** The site's theme: its markers, its background, then the system's. */
export function siteTheme(doc: Document): UiTheme {
  const marked = [doc.documentElement, doc.querySelector('body')];
  for (const element of marked) {
    if (element === null) continue;
    const classes = element.classList;
    if (classes.contains('dark') || classes.contains('dark-theme')) {
      return 'dark';
    }
    if (classes.contains('light') || classes.contains('light-theme')) {
      return 'light';
    }
    for (const name of ['data-theme', 'data-mode', 'data-color-mode']) {
      const value = element.getAttribute(name)?.toLowerCase() ?? '';
      if (value.includes('dark')) return 'dark';
      if (value.includes('light')) return 'light';
    }
  }
  const view = doc.defaultView;
  for (const element of marked) {
    if (element === null || view === null) continue;
    const luminance = luminanceOf(
      view.getComputedStyle(element).backgroundColor,
    );
    if (luminance !== null) return luminance < 0.2 ? 'dark' : 'light';
  }
  return view?.matchMedia('(prefers-color-scheme: dark)').matches === true
    ? 'dark'
    : 'light';
}

export function uiHost(options: UiHostOptions = {}): UiHost {
  const doc = options.doc ?? document;
  const existing = hosts.get(doc);
  if (existing !== undefined) return existing;

  let host: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let observer: MutationObserver | null = null;
  let themeObserver: MutationObserver | null = null;
  let media: MediaQueryList | null = null;
  let current: UiTheme = 'light';
  let font: string | null = null;
  const parts = new Map<string, HTMLElement>();
  const styled = new Set<string>();
  const listeners = new Set<(theme: UiTheme) => void>();

  const applyTheme = (): void => {
    const next = siteTheme(doc);
    layer?.setAttribute('data-theme', next);
    if (next === current) return;
    current = next;
    for (const listener of listeners) listener(next);
  };

  const applyFont = (): void => {
    if (layer === null) return;
    if (font === null) layer.style.removeProperty('--pv-font');
    else layer.style.setProperty('--pv-font', `'${font}', ${FONT_STACK}`);
  };

  const ensure = (): HTMLElement => {
    if (layer !== null && root !== null) return layer;
    host = doc.createElement('div');
    host.setAttribute(HOST_ATTRIBUTE, '');
    for (const [name, value] of [
      ['position', 'fixed'],
      ['inset', '0'],
      ['pointer-events', 'none'],
      ['z-index', '2147483647'],
      ['display', 'block'],
    ] as const) {
      host.style.setProperty(name, value, 'important');
    }
    root = host.attachShadow({ mode: options.shadowMode ?? 'closed' });
    const style = doc.createElement('style');
    style.textContent = baseCss();
    layer = doc.createElement('div');
    layer.className = 'layer';
    root.append(style, layer);
    doc.documentElement.append(host);
    current = siteTheme(doc);
    layer.setAttribute('data-theme', current);
    applyFont();
    // Put back when the site's code removes it.
    observer = new MutationObserver(() => {
      if (host !== null && !host.isConnected) doc.documentElement.append(host);
    });
    observer.observe(doc.documentElement, { childList: true });
    themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-mode', 'style'],
    });
    // Absent while the page is still loading (document_start).
    const body = doc.querySelector('body');
    if (body !== null) {
      themeObserver.observe(body, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-mode', 'style'],
      });
    }
    media = doc.defaultView?.matchMedia('(prefers-color-scheme: dark)') ?? null;
    media?.addEventListener('change', applyTheme);
    return layer;
  };

  const teardown = (): void => {
    observer?.disconnect();
    themeObserver?.disconnect();
    media?.removeEventListener('change', applyTheme);
    host?.remove();
    host = null;
    layer = null;
    root = null;
    observer = null;
    themeObserver = null;
    media = null;
    styled.clear();
  };

  const api: UiHost = {
    part(name, css) {
      const known = parts.get(name);
      if (known !== undefined && known.isConnected && layer !== null) {
        return known;
      }
      const parent = ensure();
      if (!styled.has(name) && root !== null) {
        const style = doc.createElement('style');
        style.textContent = css;
        root.insertBefore(style, parent);
        styled.add(name);
      }
      const element = doc.createElement('div');
      element.setAttribute('data-part', name);
      parent.append(element);
      parts.set(name, element);
      return element;
    },
    remove(name) {
      const element = parts.get(name);
      if (element === undefined) return;
      element.remove();
      parts.delete(name);
      if (parts.size === 0) teardown();
    },
    theme: () => (layer === null ? siteTheme(doc) : current),
    onTheme(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setFont(family) {
      font = family;
      applyFont();
    },
    dispose() {
      parts.clear();
      listeners.clear();
      teardown();
      hosts.delete(doc);
    },
  };
  hosts.set(doc, api);
  return api;
}
