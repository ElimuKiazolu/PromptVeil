import { claudeNetRules } from '@/src/adapters/claude.ts';
import { installNetGuard } from '@/src/net/guard.ts';

/**
 * Request safety net, in the page's own world so it sees the page's
 * requests. Runs at document_start, before any page script.
 */
export default defineContentScript({
  matches: ['https://claude.ai/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    installNetGuard(window, document, claudeNetRules);
  },
});
