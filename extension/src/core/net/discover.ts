/**
 * Request discovery (development builds, Gemini): where in a request body a
 * marker the owner typed appears, after undoing each layer of encoding a
 * site may use. Only the name of the layer path is reported, never text.
 *
 * Layers, tried in this order on every piece of text:
 * - raw: the text as sent;
 * - url: percent-decoding (with "+" as a space);
 * - form: application/x-www-form-urlencoded fields ("freq" for Google's
 *   f.req field);
 * - json1…json4: a JSON value, then JSON held as a string inside it, up to
 *   four levels deep (Google's batchexecute nests JSON in strings);
 * - base64: a long base64 or base64url token that decodes to UTF-8 text.
 * The marker is compared without case.
 */

/** A marker the owner may set: 6–40 letters and digits. */
export const DISCOVER_MARKER = /^[A-Za-z0-9]{6,40}$/;

/** Deepest JSON-in-string nesting followed. */
const MAX_JSON_DEPTH = 4;
/** Base64 tokens shorter than this are left alone (too many false reads). */
const MIN_BASE64 = 16;
const BASE64_TOKEN = /[A-Za-z0-9+/_-]{16,}={0,2}/g;
const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Strict base64 / base64url decoding to bytes; null if malformed. */
export function decodeBase64(token: string): Uint8Array | null {
  const text = token.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (text.length % 4 === 1) return null;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = BASE64_ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    // Not text: the token was not base64-encoded text.
    return null;
  }
}

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!/^[[{"]/.test(trimmed)) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Not JSON at this layer.
    return undefined;
  }
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) strings(item, out);
  }
  return out;
}

function urlDecode(text: string): string | null {
  if (!/[%+]/.test(text)) return null;
  try {
    const decoded = decodeURIComponent(text.replace(/\+/g, ' '));
    return decoded === text ? null : decoded;
  } catch {
    // Malformed percent-encoding: not URL-encoded.
    return null;
  }
}

function formFields(text: string): [string, string][] | null {
  if (!/^[^\s=&]+=[^\s]*(?:&[^\s=&]+=[^\s]*)*$/.test(text)) return null;
  return Array.from(new URLSearchParams(text).entries());
}

/**
 * The layer path where `marker` appears in `text` (e.g. "form>freq>json2"),
 * or null. `depth` counts JSON levels already entered.
 */
function search(
  text: string,
  marker: string,
  path: string,
  depth: number,
  base64: boolean,
): string | null {
  if (text.toLowerCase().includes(marker)) return path;
  const join = (layer: string): string =>
    path === '' ? layer : `${path}>${layer}`;
  const form = formFields(text);
  if (form !== null) {
    for (const [key, value] of form) {
      const layer = join(key === 'f.req' ? 'freq' : 'form');
      const found = search(value, marker, layer, depth, base64);
      if (found !== null) return found;
    }
  } else {
    const decoded = urlDecode(text);
    if (decoded !== null) {
      const found = search(decoded, marker, join('url'), depth, base64);
      if (found !== null) return found;
    }
  }
  if (depth < MAX_JSON_DEPTH) {
    const json = parseJson(text);
    if (json !== undefined) {
      const layer = join(`json${(depth + 1).toString()}`);
      for (const value of strings(json)) {
        const found = search(value, marker, layer, depth + 1, base64);
        if (found !== null) return found;
      }
    }
  }
  if (base64) {
    for (const match of text.matchAll(BASE64_TOKEN)) {
      if (match[0].length < MIN_BASE64) continue;
      const bytes = decodeBase64(match[0]);
      const decoded = bytes === null ? null : decodeUtf8(bytes);
      if (decoded === null) continue;
      // One base64 layer only: decoded text is not decoded again.
      const found = search(decoded, marker, join('base64'), depth, false);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * Where `marker` appears in any of `texts`: "raw" when it is there as sent,
 * else the path of layers undone, or null when it is nowhere.
 */
export function markerLayer(
  texts: readonly string[],
  marker: string,
): string | null {
  const needle = marker.toLowerCase();
  for (const text of texts) {
    const found = search(text, needle, '', 0, true);
    if (found !== null) return found === '' ? 'raw' : found;
  }
  return null;
}
