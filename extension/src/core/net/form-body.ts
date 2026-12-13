/**
 * Form bodies sent as text (application/x-www-form-urlencoded strings, as
 * Google's sites send them), taken apart for the request net: each field's
 * value as sent, the strings of a JSON value in it (with JSON held inside
 * strings followed, as Google's batchexecute nests it), and the strings of
 * a base64-encoded protobuf message in it (Gemini's processSession).
 *
 * WebChannel (BrowserChannel) framing is a form too: `count` and `ofs`,
 * then one or more messages as `req<N>___data__` (the message as JSON or
 * base64) or `req<N>_<key>` (a map). Every field is decoded the same way;
 * the request index N counts from `ofs`, so it changes between requests
 * and paths are compared without it (`fieldPathKey`).
 */
import { BASE64_VALUE, decodeBase64 } from './base64.ts';
import { parseJsonText } from './checks.ts';
import { protobufStrings } from './protobuf.ts';

/** Deepest JSON-in-string nesting followed. */
const MAX_JSON_NESTING = 4;

/**
 * 'json': a string value inside JSON in a field; 'json-key': an object
 * key there (tier 2 only, never a prompt).
 */
export type DecodedKind = 'value' | 'json' | 'json-key' | 'protobuf';

/**
 * A text in a form body. `path`: the field's key; for protobuf strings the
 * key, a colon and the field-number path ("f.req:2.1.1"); for JSON strings
 * the key, ":j" and the array indices and object keys leading to it
 * ("req0___data__:j.0.2.0"; a key that is not a plain name prints as "?";
 * JSON held in a string continues the string's path).
 */
export interface DecodedField {
  readonly path: string;
  readonly kind: DecodedKind;
  readonly text: string;
}

export interface DecodedForm {
  readonly fields: readonly DecodedField[];
  /**
   * Every JSON value found (a field's value and JSON held in its strings),
   * for the free-text selection, which reads key names.
   */
  readonly json: readonly unknown[];
}

/**
 * Form-encoded text: key=value pairs joined by "&", keys are names
 * (letters, digits, . _ $ - and percent escapes). Empty pairs are allowed
 * anywhere (Google's forms end with "&"), but at least one pair is needed.
 */
const FORM = /^&*[\w.$%*~-]+=[^\s&]*(?:&+[\w.$%*~-]+=[^\s&]*)*&*$/;

/** The fields of a form-encoded text, or null if it is not one. */
export function formFields(text: string): [string, string][] | null {
  if (!FORM.test(text)) return null;
  return Array.from(new URLSearchParams(text).entries());
}

/** A text that starts like a form (a key, then "="). */
const FORM_START = /^&*[\w.$%*~-]+=/;

// Made when the net starts (document_start), before any page script.
const utf8 = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();

/** URL-encoded text, decoded; or escapes that are not UTF-8 text. */
export type PercentDecoded =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'unreadable' }
  | null;

/** A percent escape (%XX). */
const PERCENT_ESCAPE = /%[0-9a-f]{2}/i;

/**
 * Text that looks URL-encoded without being a form this module reads
 * (a pair with a space or an odd key): its percent escapes and "+" signs
 * undone as UTF-8, so the checks see what the server will read. Null when
 * there is nothing to undo; 'unreadable' when the escapes do not decode to
 * UTF-8 text (the server may still read them: callers block such writes).
 */
export function percentDecoded(text: string): PercentDecoded {
  if (!FORM_START.test(text) || !PERCENT_ESCAPE.test(text)) return null;
  const bytes: number[] = [];
  for (let i = 0; i < text.length;) {
    const char = text[i] ?? '';
    const escape = char === '%' ? /^%([0-9a-f]{2})/i.exec(text.slice(i)) : null;
    if (escape !== null) {
      bytes.push(Number.parseInt(escape[1] ?? '', 16));
      i += 3;
      continue;
    }
    const point = text.codePointAt(i) ?? 0;
    const piece = char === '+' ? ' ' : String.fromCodePoint(point);
    bytes.push(...encoder.encode(piece));
    i += point > 0xffff ? 2 : 1;
  }
  try {
    return { kind: 'text', text: utf8.decode(Uint8Array.from(bytes)) };
  } catch (error) {
    if (error instanceof TypeError) return { kind: 'unreadable' };
    throw error;
  }
}

/** Every JSON value in `value`, following JSON held in strings. */
function jsonLevels(value: unknown, depth: number, out: unknown[]): void {
  out.push(value);
  if (depth >= MAX_JSON_NESTING) return;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      const nested = parseJsonText(current);
      if (nested !== undefined) jsonLevels(nested, depth + 1, out);
    } else if (Array.isArray(current)) {
      stack.push(...(current as unknown[]));
    } else if (typeof current === 'object' && current !== null) {
      stack.push(...Object.values(current as Record<string, unknown>));
    }
  }
}

/** A JSON object key as it may appear in a path. */
const PATH_KEY = /^[A-Za-z_][\w]{0,31}$/;

/** A JSON value still to walk, at its path and JSON-in-string depth. */
interface JsonItem {
  readonly path: string;
  readonly value: unknown;
  readonly depth: number;
}

/**
 * The strings (and object keys) of a JSON value with their paths, in
 * order, following JSON held in strings up to MAX_JSON_NESTING levels.
 */
function jsonFields(key: string, value: unknown, out: DecodedField[]): void {
  const stack: JsonItem[] = [{ path: `${key}:j`, value, depth: 1 }];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { path, value: current, depth } = item;
    if (typeof current === 'string') {
      out.push({ path, kind: 'json', text: current });
      const nested =
        depth < MAX_JSON_NESTING ? parseJsonText(current) : undefined;
      if (nested !== undefined) {
        stack.push({ path, value: nested, depth: depth + 1 });
      }
    } else if (Array.isArray(current)) {
      const children = current as unknown[];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        stack.push({
          path: `${path}.${index.toString()}`,
          value: children[index],
          depth,
        });
      }
    } else if (typeof current === 'object' && current !== null) {
      const entries = Object.entries(current as Record<string, unknown>);
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry === undefined) continue;
        const name = PATH_KEY.test(entry[0]) ? entry[0] : '?';
        stack.push({ path: `${path}.${name}`, value: entry[1], depth });
      }
      for (const [name] of entries) {
        out.push({ path, kind: 'json-key', text: name });
      }
    }
  }
}

/**
 * The texts in a form-encoded body, or null when `text` is not form
 * encoded. With `protobuf`, base64 values that decode to a protobuf
 * message give its strings. Throws ProtobufLimitError when a message is
 * over the parser's limits.
 */
export function decodeFormBody(
  text: string,
  options: { readonly protobuf: boolean },
): DecodedForm | null {
  const fields = formFields(text);
  if (fields === null) return null;
  const sent = rawValues(text);
  const out: DecodedField[] = [];
  const json: unknown[] = [];
  for (const [index, [key, value]] of fields.entries()) {
    out.push({ path: key, kind: 'value', text: value });
    const parsed = parseJsonText(value);
    if (parsed !== undefined) {
      const levels: unknown[] = [];
      jsonLevels(parsed, 1, levels);
      json.push(...levels);
      jsonFields(key, parsed, out);
      continue;
    }
    // Form decoding reads "+" as a space; base64 sent without escaping
    // its "+" is read as sent.
    const token = BASE64_VALUE.test(value) ? value : (sent[index] ?? null);
    if (options.protobuf && token !== null && BASE64_VALUE.test(token)) {
      const bytes = decodeBase64(token);
      const found = bytes === null ? null : protobufStrings(bytes);
      for (const item of found ?? []) {
        out.push({
          path: `${key}:${item.path}`,
          kind: 'protobuf',
          text: item.text,
        });
      }
    }
  }
  return { fields: out, json };
}

/**
 * The values of a form's pairs as sent, percent escapes undone but "+"
 * kept, in the order URLSearchParams reads the pairs (empty pairs left
 * out); null for a value whose escapes do not decode.
 */
function rawValues(text: string): (string | null)[] {
  return text
    .split('&')
    .filter((pair) => pair.length > 0)
    .map((pair) => {
      const at = pair.indexOf('=');
      const value = at < 0 ? '' : pair.slice(at + 1);
      try {
        return decodeURIComponent(value);
      } catch (error) {
        if (error instanceof URIError) return null;
        throw error;
      }
    });
}

/** A WebChannel message key's request index ("req3_" → "req_"). */
const WEBCHANNEL_INDEX = /^req\d+_/;

/**
 * A decoded-field path without the WebChannel request index, which counts
 * from the request's `ofs` and so differs between requests carrying the
 * same message field.
 */
export function fieldPathKey(path: string): string {
  return path.replace(WEBCHANNEL_INDEX, 'req_');
}

/** True when two paths name the same field (`fieldPathKey`). */
export function isSamePath(a: string, b: string): boolean {
  return fieldPathKey(a) === fieldPathKey(b);
}

/**
 * True when `path` is `prefix` or a field under it (request indices
 * ignored, `fieldPathKey`).
 */
export function isUnderPath(pathAsSent: string, prefixAsSent: string): boolean {
  const path = fieldPathKey(pathAsSent);
  const prefix = fieldPathKey(prefixAsSent);
  return (
    path === prefix ||
    path.startsWith(`${prefix}.`) ||
    (!prefix.includes(':') && path.startsWith(`${prefix}:`))
  );
}
