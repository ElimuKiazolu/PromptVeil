/**
 * Sites whose content scripts use the vault, by page origin. A site is added
 * here when its adapter is wired to the vault.
 */
import type { MessageSenderLike } from '@/src/shared/messaging.ts';
import type { SiteId } from '@/src/shared/settings.ts';

const SITE_ORIGINS: readonly (readonly [SiteId, string])[] = [
  ['chatgpt', 'https://chatgpt.com'],
  ['claude', 'https://claude.ai'],
  ['gemini', 'https://gemini.google.com'],
];

/** Tab URL patterns of every vault site (tabs.query). */
export const VAULT_SITE_TABS: readonly string[] = SITE_ORIGINS.map(
  ([, origin]) => `${origin}/*`,
);

/**
 * True for a message from one of the extension's own pages (`pages`, e.g.
 * options.html): no tab, a URL under the extension's origin. The messenger
 * already refuses senders of other extensions.
 */
export function isExtensionPage(
  sender: MessageSenderLike,
  origin: string,
  pages: readonly string[],
): boolean {
  if (sender.tab !== undefined || sender.url === undefined) return false;
  let url: URL;
  try {
    url = new URL(sender.url);
  } catch {
    return false;
  }
  return `${url.origin}/` === origin && pages.includes(url.pathname);
}

/**
 * The site a message came from: only a top-level frame of a tab showing one
 * of the sites counts, so other extension contexts, iframes and other pages
 * are refused.
 */
export function senderSite(sender: MessageSenderLike): SiteId | null {
  if (sender.tab?.id === undefined || sender.frameId !== 0) return null;
  if (sender.url === undefined) return null;
  let origin: string;
  try {
    origin = new URL(sender.url).origin;
  } catch {
    return null;
  }
  return (
    SITE_ORIGINS.find(([, siteOrigin]) => siteOrigin === origin)?.[0] ?? null
  );
}
