/**
 * Request discovery, MAIN world (development builds, Gemini only): logs
 * every first-party request and whether the owner's marker appears in it
 * after undoing each encoding layer (src/core/net/discover.ts). Never
 * blocks anything and never reports content: paths, sizes, body kinds and
 * the layer name only.
 */
import { DISCOVER_MARKER, markerLayer } from '@/src/core/net/discover.ts';
import {
  DISCOVER_KEY_OFFER,
  DISCOVER_MAIN_HELLO,
  discoverChannelEvent,
  isValidDiscoverKey,
  type DiscoverBody,
  type DiscoverReport,
} from '@/src/shared/discover-protocol.ts';
import { isHandshakeWindowOpen } from '@/src/shared/net-protocol.ts';
import { captureCodecs, type BodyContent, type CodecGlobals } from './body.ts';
import type { DescribedRequest } from './request.ts';
import {
  createNetProbe,
  startRedefineWatch,
  type ProbeWindow,
  type RedefineWatch,
} from './redefined.ts';
import { originalFunction, wrapNetwork, type NetWindow } from './wrappers.ts';

/**
 * The path for the log: segments of letters (and _ . -) only are kept, so
 * RPC names such as BardChatUi show; any segment with a digit or another
 * character (chat and request IDs) becomes :id.
 */
export function discoverPath(url: URL): string {
  return url.pathname
    .split('/')
    .map((segment) =>
      segment === '' || /^[A-Za-z_.-]{1,40}$/.test(segment) ? segment : ':id',
    )
    .join('/');
}

/** Hosts whose requests count as Gemini's own. */
export function isGoogleHost(hostname: string): boolean {
  return /(?:^|\.)(?:google\.com|gstatic\.com|googleapis\.com)$/.test(hostname);
}

function bodyKind(body: BodyContent): DiscoverBody {
  if (body.skipped !== null) return body.skipped;
  if (body.encoding !== null) return body.encoding;
  if (body.texts.length === 0) return 'none';
  if (body.form) return 'form';
  const first = body.texts[0]?.trim() ?? '';
  return /^[[{]/.test(first) ? 'json' : 'text';
}

/** The report for one request (pure; exported for tests). */
export function describeForDiscovery(
  request: DescribedRequest,
  transport: DiscoverReport['transport'],
  marker: string | null,
): DiscoverReport | null {
  const { url } = request;
  if (url === null || !isGoogleHost(url.hostname)) return null;
  const query = url.search.length > 1 ? [url.search.slice(1)] : [];
  const texts = [...request.body.texts, ...query];
  const found =
    marker === null ? 'none' : (markerLayer(texts, marker) ?? 'none');
  return {
    transport,
    method: request.method,
    path: discoverPath(url),
    host: url.hostname,
    body: bodyKind(request.body),
    chars: texts.reduce((sum, text) => sum + text.length, 0),
    found,
  };
}

export function installDiscovery(
  win: NetWindow &
    CodecGlobals &
    ProbeWindow & { performance: { now(): number } },
  doc: Document,
): void {
  const proto = EventTarget.prototype;
  const addListener = originalFunction(proto, 'addEventListener');
  const removeListener = originalFunction(proto, 'removeEventListener');
  const dispatch = originalFunction(proto, 'dispatchEvent');
  const CustomEventCtor = CustomEvent;

  let key: string | null = null;
  let marker: string | null = null;

  const onMarker = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const value: unknown = event.detail;
    if (value === null) marker = null;
    else if (typeof value === 'string' && DISCOVER_MARKER.test(value)) {
      marker = value;
    }
  };

  const onOffer = (event: Event): void => {
    if (key !== null || !isHandshakeWindowOpen(doc)) return;
    if (!(event instanceof CustomEventCtor)) return;
    const offered: unknown = event.detail;
    if (!isValidDiscoverKey(offered)) return;
    key = offered;
    removeListener.call(doc, DISCOVER_KEY_OFFER, onOffer);
    addListener.call(doc, discoverChannelEvent(offered, 'marker'), onMarker);
    dispatch.call(
      doc,
      new CustomEventCtor(discoverChannelEvent(offered, 'ready')),
    );
  };
  addListener.call(doc, DISCOVER_KEY_OFFER, onOffer);
  if (isHandshakeWindowOpen(doc)) {
    dispatch.call(doc, new CustomEventCtor(DISCOVER_MAIN_HELLO));
  }

  const setTimer = originalFunction(win, 'setTimeout');
  const now = originalFunction(win.performance, 'now');
  const probe = createNetProbe();
  let watch: RedefineWatch | null = null;

  const properties = wrapNetwork(
    win,
    captureCodecs(win),
    (request, transport) => {
      const report =
        key === null ? null : describeForDiscovery(request, transport, marker);
      if (report !== null && report.method !== 'GET') watch?.onRequest();
      if (report !== null && key !== null) {
        dispatch.call(
          doc,
          new CustomEventCtor(discoverChannelEvent(key, 'report'), {
            detail: JSON.stringify(report),
          }),
        );
      }
      // Discovery only watches: every request goes out.
      return true;
    },
    probe,
  );
  watch = startRedefineWatch(win, properties, probe, {
    setTimer(handler, ms) {
      Reflect.apply(setTimer, win, [handler, ms]);
    },
    now: () => now.call(win.performance),
    report(report) {
      if (key === null) return;
      dispatch.call(
        doc,
        new CustomEventCtor(discoverChannelEvent(key, 'redefined'), {
          detail: JSON.stringify(report),
        }),
      );
    },
  });
}
