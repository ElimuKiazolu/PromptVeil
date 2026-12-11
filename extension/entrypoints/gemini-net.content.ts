import { geminiNetRules } from '@/src/adapters/gemini.ts';
import { installNetGuard } from '@/src/net/guard.ts';

/**
 * Request safety net, in the page's own world so it sees the page's
 * requests. Runs at document_start, before any page script. In development
 * builds the discovery logger's script is listed before this one, so the
 * net's guard sits in front of the logger's wrappers.
 */
export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    installNetGuard(window, document, geminiNetRules);
  },
});
