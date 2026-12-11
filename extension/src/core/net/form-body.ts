/**
 * Form bodies sent as text (application/x-www-form-urlencoded strings, as
 * Google's sites send them), taken apart for the request net: each field's
 * value as sent, the strings of a JSON value in it (with JSON held inside
 * strings followed, as Google's batchexecute nests it), and the strings of
 * a base64-encoded protobuf message in it (Gemini's processSession).
 */
import { BASE64_VALUE, decodeBase64 } from './base64.ts';
import { parseJsonText } from './checks.ts';
import { protobufStrings } from './protobuf.ts';

/** Deepest JSON-in-string nesting followed. */
const MAX_JSON_NESTING = 4;

export type DecodedKind = 'value' | 'json' | 'protobuf';

/**
 * A text in a form body. `path`: the field's key; for protobuf strings the
 * key, a colon and the field-number path ("f.req:2.1.1").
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

/** Keys are names (letters, digits, . _ $ - and percent escapes). */
const FORM = /^[\w.$%*~-]+=[^\s&]*(?:&[\w.$%*~-]+=[^\s&]*)*$/;

/** The fields of a form-encoded text, or null if it is not one. */
export function formFields(text: string): [string, string][] | null {
  if (!FORM.test(text)) return null;
  return Array.from(new URLSearchParams(text).entries());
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

function strings(value: unknown, out: string[]): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') out.push(current);
    else if (Array.isArray(current)) stack.push(...(current as unknown[]));
    else if (typeof current === 'object' && current !== null) {
      for (const [key, child] of Object.entries(current)) {
        out.push(key);
        stack.push(child);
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
  const out: DecodedField[] = [];
  const json: unknown[] = [];
  for (const [key, value] of fields) {
    out.push({ path: key, kind: 'value', text: value });
    const parsed = parseJsonText(value);
    if (parsed !== undefined) {
      const levels: unknown[] = [];
      jsonLevels(parsed, 1, levels);
      for (const level of levels) {
        json.push(level);
        const found: string[] = [];
        strings(level, found);
        for (const item of found) {
          out.push({ path: key, kind: 'json', text: item });
        }
      }
      continue;
    }
    if (options.protobuf && BASE64_VALUE.test(value)) {
      const bytes = decodeBase64(value);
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

/** True when `path` is `prefix` or a field under it. */
export function isUnderPath(path: string, prefix: string): boolean {
  return (
    path === prefix ||
    path.startsWith(`${prefix}.`) ||
    (!prefix.includes(':') && path.startsWith(`${prefix}:`))
  );
}
