import { installDiscovery } from '@/src/net/discover.ts';

/**
 * Gemini request discovery, MAIN world (development builds only; the build
 * drops this entrypoint in production). Logs requests, never blocks them.
 */
export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    if (!import.meta.env.DEV) return;
    installDiscovery(window, document);
  },
});
