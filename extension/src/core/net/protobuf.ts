/**
 * Text inside protobuf-encoded bytes, for the request net (Gemini sends its
 * prompt as a base64 protobuf in a form field). No schema: a
 * length-delimited field that decodes as UTF-8 text (no control characters)
 * is a string; one that parses whole as a nested message with strings in it
 * is read as that message too. The wire format does not say which a field
 * is, and a nested message often reads as text (field 1, length 32–126:
 * "
" and a printable byte before its strings), so such a field gives both
 * the text and the nested strings.
 *
 * Bounded: nesting depth, strings found and input size are limited, and
 * each byte is read at most twice per nesting level (as text, as a
 * message), so the work is linear in the input times the depth. A limit reached throws
 * ProtobufLimitError (the caller blocks the request: fail closed).
 */

/** One string field: its field-number path ("2.1.1") and its text. */
export interface ProtobufString {
  readonly path: string;
  readonly text: string;
}

export const PROTOBUF_LIMITS = {
  /** Deepest nested message read. */
  maxDepth: 8,
  /** Most strings returned. */
  maxStrings: 10_000,
  /** Largest input, in bytes (the net's body limit). */
  maxBytes: 5_000_000,
} as const;

export class ProtobufLimitError extends Error {
  constructor(limit: keyof typeof PROTOBUF_LIMITS) {
    super(limit);
    this.name = 'ProtobufLimitError';
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Strict UTF-8 text without control characters (tab and newlines allowed). */
function asText(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch (error) {
    // Malformed UTF-8: the field is not text.
    if (error instanceof TypeError) return null;
    throw error;
  }
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      return null;
    }
  }
  return text;
}

/** A varint at `pos`: its value (up to 2^53) and the next position. */
function readVarint(
  bytes: Uint8Array,
  pos: number,
  end: number,
): { value: number; next: number } | null {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < 10; i += 1) {
    const at = pos + i;
    if (at >= end) return null;
    const byte = bytes[at] ?? 0;
    value += (byte & 0x7f) * scale;
    scale *= 128;
    if ((byte & 0x80) === 0) return { value, next: at + 1 };
  }
  return null;
}

interface Budget {
  strings: number;
}

/**
 * Reads bytes[start, end) as one message into `out`. False when they are
 * not a complete, well-formed message (then `out` is left as it was).
 */
function readMessage(
  bytes: Uint8Array,
  start: number,
  end: number,
  depth: number,
  prefix: string,
  out: ProtobufString[],
  budget: Budget,
): boolean {
  const mark = out.length;
  const marked = budget.strings;
  const fail = (): false => {
    out.length = mark;
    budget.strings = marked;
    return false;
  };
  let pos = start;
  while (pos < end) {
    const tag = readVarint(bytes, pos, end);
    if (tag === null) return fail();
    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;
    if (field < 1 || field > 0x1fffffff) return fail();
    pos = tag.next;
    const path =
      prefix === '' ? field.toString() : `${prefix}.${field.toString()}`;
    if (wire === 0) {
      const value = readVarint(bytes, pos, end);
      if (value === null) return fail();
      pos = value.next;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 2) {
      const length = readVarint(bytes, pos, end);
      if (length === null || length.next + length.value > end) return fail();
      const from = length.next;
      const to = from + length.value;
      const text = asText(bytes.subarray(from, to));
      if (text !== null) {
        budget.strings += 1;
        if (budget.strings > PROTOBUF_LIMITS.maxStrings) {
          throw new ProtobufLimitError('maxStrings');
        }
        out.push({ path, text });
      }
      if (to > from && depth < PROTOBUF_LIMITS.maxDepth) {
        // A nested message, kept when it parses whole (it adds nothing when
        // it has no strings, e.g. text that happens to parse as varints).
        readMessage(bytes, from, to, depth + 1, path, out, budget);
      }
      pos = to;
    } else {
      // Groups (3, 4) and unknown wire types: not a message we read.
      return fail();
    }
    if (pos > end) return fail();
  }
  return true;
}

/**
 * The strings in a protobuf message, or null when the bytes are not one
 * complete, well-formed message.
 */
export function protobufStrings(bytes: Uint8Array): ProtobufString[] | null {
  if (bytes.length > PROTOBUF_LIMITS.maxBytes) {
    throw new ProtobufLimitError('maxBytes');
  }
  if (bytes.length === 0) return null;
  const out: ProtobufString[] = [];
  const ok = readMessage(bytes, 0, bytes.length, 0, '', out, { strings: 0 });
  return ok ? out : null;
}
