/**
 * The brand typeface (Instrument Sans, 400 and 500) for the in-page layer.
 * Fonts declared inside a shadow root do not load, so the faces are added
 * to the document's font set from the extension's own files (fetched from
 * the package, never the network), under a family name made up per page:
 * the page can see that some font was added, as it can see the layer's
 * host element, but not which product added it or match it across pages.
 * If loading fails, the layer keeps the system font.
 */

/** Paths of the bundled faces (copied into the package at build time). */
export const FONT_FILES: readonly { weight: '400' | '500'; path: string }[] = [
  { weight: '400', path: '/fonts/instrument-sans-400.woff2' },
  { weight: '500', path: '/fonts/instrument-sans-500.woff2' },
];

export interface FontDeps {
  readonly doc: Document;
  /** chrome.runtime.getURL. */
  readonly urlOf: (path: string) => string;
  readonly fetch: (
    url: string,
  ) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;
  /** A random family name (letters only). */
  readonly familyName: () => string;
}

/** Loads the faces; resolves with the family name, or null on failure. */
export async function loadLayerFont(deps: FontDeps): Promise<string | null> {
  const view = deps.doc.defaultView;
  if (view === null || typeof view.FontFace !== 'function') return null;
  const family = deps.familyName();
  try {
    const faces = await Promise.all(
      FONT_FILES.map(async ({ weight, path }) => {
        const response = await deps.fetch(deps.urlOf(path));
        if (!response.ok) throw new Error('font');
        const face = new view.FontFace(family, await response.arrayBuffer(), {
          weight,
          style: 'normal',
          display: 'swap',
        });
        return face.load();
      }),
    );
    for (const face of faces) deps.doc.fonts.add(face);
    return family;
  } catch (error) {
    if (error instanceof Error || error instanceof DOMException) return null;
    throw error;
  }
}

/** A family name of 12 random letters. */
export function randomFamilyName(random: (bytes: Uint8Array) => void): string {
  const bytes = new Uint8Array(12);
  random(bytes);
  return Array.from(bytes, (byte) =>
    String.fromCharCode(97 + (byte % 26)),
  ).join('');
}
