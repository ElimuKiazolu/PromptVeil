/**
 * Request discovery, isolated side (development builds, Gemini only): hands
 * the MAIN-world logger a private channel key during document_start, passes
 * on the owner's marker from the service worker, and prints the logger's
 * reports (paths, sizes, body kinds and layer names; never content).
 */
import { DISCOVER_MARKER } from '@/src/core/net/discover.ts';
import { randomHashKey } from '@/src/core/net/hash.ts';
import {
  DISCOVER_KEY_OFFER,
  DISCOVER_MAIN_HELLO,
  discoverChannelEvent,
  isDiscoverMarkerMessage,
  parseDiscoverReport,
} from '@/src/shared/discover-protocol.ts';
import { devlog } from '@/src/shared/devlog.ts';
import {
  isHandshakeWindowOpen,
  parseRedefined,
} from '@/src/shared/net-protocol.ts';

export interface DiscoverRuntime {
  readonly id: string;
  onMessage: {
    addListener(
      listener: (
        message: unknown,
        sender: { id?: string; tab?: unknown },
      ) => void,
    ): void;
  };
}

export function startDiscovery(doc: Document, runtime: DiscoverRuntime): void {
  const key = randomHashKey((bytes) => crypto.getRandomValues(bytes));
  let ready = false;
  let marker: string | null = null;

  const sendMarker = (): void => {
    if (!ready) return;
    doc.dispatchEvent(
      new CustomEvent(discoverChannelEvent(key, 'marker'), { detail: marker }),
    );
  };

  if (!isHandshakeWindowOpen(doc)) {
    devlog('discover.missing');
    return;
  }
  const offer = (): void => {
    doc.dispatchEvent(new CustomEvent(DISCOVER_KEY_OFFER, { detail: key }));
  };
  const onHello = (): void => {
    if (!ready && isHandshakeWindowOpen(doc)) offer();
  };
  doc.addEventListener(
    discoverChannelEvent(key, 'ready'),
    () => {
      ready = true;
      doc.removeEventListener(DISCOVER_MAIN_HELLO, onHello);
      devlog('discover.ready');
      sendMarker();
    },
    { once: true },
  );
  doc.addEventListener(DISCOVER_MAIN_HELLO, onHello);
  doc.addEventListener(discoverChannelEvent(key, 'report'), (event) => {
    if (!(event instanceof CustomEvent)) return;
    const report = parseDiscoverReport(event.detail);
    if (report !== null) devlog('discover.request', { discover: report });
  });
  doc.addEventListener(discoverChannelEvent(key, 'redefined'), (event) => {
    if (!(event instanceof CustomEvent)) return;
    const redefined = parseRedefined(event.detail);
    if (redefined !== null) devlog('net.redefined', { redefined });
  });
  offer();

  // Only the extension itself (the service worker, no tab) sets the marker.
  runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== runtime.id || sender.tab !== undefined) return;
    if (!isDiscoverMarkerMessage(message)) return;
    const next = message.promptveilDiscover;
    if (next !== null && !DISCOVER_MARKER.test(next)) return;
    marker = next;
    devlog('discover.marker', { reason: next === null ? 'off' : 'on' });
    sendMarker();
  });
}
