/**
 * Request discovery (development builds, Gemini): the channel between the
 * isolated content script and the MAIN-world logger. Same handshake as the
 * request net (src/shared/net-protocol.ts), with its own event names, so the
 * two never meet. Reports carry paths, sizes, kinds and a layer name only.
 */
import { isValidKey } from './net-protocol.ts';
import type { NetTransport } from './net-protocol.ts';

export const DISCOVER_MAIN_HELLO = 'promptveil:discover-main-hello';
export const DISCOVER_KEY_OFFER = 'promptveil:discover-key-offer';

export type DiscoverChannelMessage =
  | 'ready'
  | 'marker'
  | 'report'
  /** A guarded property the page changed (src/net/redefined.ts). */
  | 'redefined';

export function discoverChannelEvent(
  key: string,
  message: DiscoverChannelMessage,
): string {
  return `promptveil:${key}:discover-${message}`;
}

export { isValidKey as isValidDiscoverKey };

/** How a request body was carried (no content). */
export type DiscoverBody =
  | 'none'
  | 'json'
  | 'form'
  | 'text'
  | 'gzip'
  | 'deflate'
  | 'binary'
  | 'compressed'
  | 'corrupt'
  | 'too-large'
  | 'blob'
  | 'stream'
  | 'file';

const BODIES: readonly DiscoverBody[] = [
  'none',
  'json',
  'form',
  'text',
  'gzip',
  'deflate',
  'binary',
  'compressed',
  'corrupt',
  'too-large',
  'blob',
  'stream',
  'file',
];

const TRANSPORTS: readonly NetTransport[] = [
  'fetch',
  'xhr',
  'websocket',
  'beacon',
];

/** One request as discovery logs it. */
export interface DiscoverReport {
  transport: NetTransport;
  method: string;
  /** Path with IDs replaced by :id, no query. */
  path: string;
  /** Host, so first-party subdomains can be told apart. */
  host: string;
  body: DiscoverBody;
  /** UTF-16 length of the text read (body and query). */
  chars: number;
  /** The layer path where the marker was found, or "none". */
  found: string;
}

const PATH = /^\/[A-Za-z0-9._~:/-]*$/;
const HOST = /^[a-z0-9.-]{1,253}$/;
const METHOD = /^[A-Z]{1,10}$/;
const FOUND = /^(?:none|raw|[a-z0-9]+(?:>[a-z0-9]+){0,12})$/;

/** A report from the MAIN world, checked field by field; null if malformed. */
export function parseDiscoverReport(detail: unknown): DiscoverReport | null {
  if (typeof detail !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(detail);
  } catch {
    // Not a report.
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const get = (key: string): unknown => Reflect.get(value, key);
  const transport = get('transport');
  const method = get('method');
  const path = get('path');
  const host = get('host');
  const body = get('body');
  const chars = get('chars');
  const found = get('found');
  if (
    !TRANSPORTS.some((t) => t === transport) ||
    typeof method !== 'string' ||
    !METHOD.test(method) ||
    typeof path !== 'string' ||
    path.length > 512 ||
    !PATH.test(path) ||
    typeof host !== 'string' ||
    !HOST.test(host) ||
    !BODIES.some((b) => b === body) ||
    typeof chars !== 'number' ||
    !Number.isSafeInteger(chars) ||
    chars < 0 ||
    typeof found !== 'string' ||
    !FOUND.test(found)
  ) {
    return null;
  }
  return {
    transport: transport as NetTransport,
    method,
    path,
    host,
    body: body as DiscoverBody,
    chars,
    found,
  };
}

/** The runtime message the service worker sends to Gemini tabs. */
export interface DiscoverMarkerMessage {
  promptveilDiscover: string | null;
}

export function isDiscoverMarkerMessage(
  value: unknown,
): value is DiscoverMarkerMessage {
  if (typeof value !== 'object' || value === null) return false;
  const marker: unknown = Reflect.get(value, 'promptveilDiscover');
  return marker === null || typeof marker === 'string';
}
