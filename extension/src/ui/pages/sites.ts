/**
 * The chat sites this build protects, read from its own manifest: a
 * production build leaves Gemini out until it passes its live checks
 * (wxt.config.ts), so the popup, options page and onboarding name only
 * the sites the extension actually runs on.
 */
import type { SiteId } from '@/src/shared/settings.ts';

export const SITE_ORIGINS: Readonly<Record<SiteId, string>> = {
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai',
  gemini: 'https://gemini.google.com',
};

export const SITE_LABELS: Readonly<Record<SiteId, string>> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
};

const ORDER: readonly SiteId[] = ['chatgpt', 'claude', 'gemini'];

/** The sites whose origin the manifest's host permissions cover. */
export function sitesIn(manifest: {
  host_permissions?: readonly string[];
}): SiteId[] {
  const hosts = manifest.host_permissions ?? [];
  return ORDER.filter((site) =>
    hosts.some((host) => host.startsWith(`${SITE_ORIGINS[site]}/`)),
  );
}

/** The sites as words: "ChatGPT and Claude", "ChatGPT, Claude and Gemini". */
export function siteList(sites: readonly SiteId[]): string {
  const names = sites.map((site) => SITE_LABELS[site]);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/** This build's sites. */
export function shippedSites(): SiteId[] {
  const hosts: unknown = Reflect.get(
    browser.runtime.getManifest(),
    'host_permissions',
  );
  return sitesIn({
    host_permissions: Array.isArray(hosts)
      ? hosts.filter((host): host is string => typeof host === 'string')
      : [],
  });
}

/** Where users give feedback (opened in a new tab; nothing is sent by PromptVeil). */
export const FEEDBACK_URL = 'https://forms.gle/CPUmRJCjJdMHKvqR8';

/** Opens the feedback form in a new tab. */
export function openFeedback(): void {
  void browser.tabs.create({ url: FEEDBACK_URL });
}
