import { createGeminiAdapter } from '@/src/adapters/gemini.ts';
import { startNetBridge } from '@/src/content/net-bridge.ts';
import { startSite } from '@/src/content/start-site.ts';
import { devlog } from '@/src/shared/devlog.ts';

export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  // Listen from the start so no send can slip through before the page settles.
  runAt: 'document_start',
  main(ctx) {
    // First, while the handshake with the request safety net is possible.
    const net = startNetBridge();
    devlog('instance.starting');
    const adapter = createGeminiAdapter();
    if (!adapter.matches(new URL(location.href))) return;
    startSite(ctx, adapter, net);
  },
});
