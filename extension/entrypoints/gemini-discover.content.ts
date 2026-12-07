import { startDiscovery } from '@/src/content/discover.ts';

/**
 * Gemini request discovery, isolated side (development builds only; the
 * build drops this entrypoint in production). See src/content/discover.ts.
 */
export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_start',
  main() {
    if (!import.meta.env.DEV) return;
    startDiscovery(document, browser.runtime);
  },
});
