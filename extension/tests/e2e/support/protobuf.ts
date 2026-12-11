/**
 * A minimal protobuf wire-format writer and reader for tests and the local
 * Gemini copy, written independently of src/core/net/protobuf.ts so the
 * product parser is checked against another implementation.
 */

/** A field: a number and a value (text, bytes, a nested message or an int). */
export type WireValue = string | Uint8Array | WireMessage | number;
export type WireMessage = readonly (readonly [number, WireValue])[];

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
}

export function encodeMessage(message: WireMessage): Uint8Array {
  const out: number[] = [];
  for (const [field, value] of message) {
    if (typeof value === 'number') {
      out.push(...varint(field * 8), ...varint(value));
      continue;
    }
    const bytes =
      typeof value === 'string'
        ? new TextEncoder().encode(value)
        : value instanceof Uint8Array
          ? value
          : encodeMessage(value);
    out.push(...varint(field * 8 + 2), ...varint(bytes.length), ...bytes);
  }
  return Uint8Array.from(out);
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/**
 * The length-delimited fields of a message, by field number, as bytes
 * (no nesting: callers decode what they expect).
 */
export function readFields(bytes: Uint8Array): Map<number, Uint8Array[]> {
  const fields = new Map<number, Uint8Array[]>();
  let pos = 0;
  const read = (): number => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = bytes[pos];
      if (byte === undefined) throw new Error('truncated');
      pos += 1;
      value += (byte & 0x7f) * scale;
      scale *= 128;
      if ((byte & 0x80) === 0) return value;
    }
  };
  while (pos < bytes.length) {
    const tag = read();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) {
      read();
    } else if (wire === 2) {
      const length = read();
      const list = fields.get(field) ?? [];
      list.push(bytes.subarray(pos, pos + length));
      fields.set(field, list);
      pos += length;
    } else {
      throw new Error(`wire type ${wire.toString()}`);
    }
  }
  return fields;
}
