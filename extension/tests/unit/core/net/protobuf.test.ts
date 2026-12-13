import { describe, expect, it } from 'vitest';
import { decodeBase64 } from '@/src/core/net/base64.ts';
import {
  decodeFormBody,
  formFields,
  isUnderPath,
} from '@/src/core/net/form-body.ts';
import {
  PROTOBUF_LIMITS,
  ProtobufLimitError,
  protobufStrings,
} from '@/src/core/net/protobuf.ts';
import {
  encodeMessage,
  toBase64,
  type WireMessage,
} from '../../../e2e/support/protobuf.ts';

/** A message shaped like a chat request: prompt, IDs, numbers, history. */
const REQUEST: WireMessage = [
  [
    1,
    [
      [1, 'Please email robin_hale@example.com about the plan.'],
      [3, 1],
      [4, 'en'],
    ],
  ],
  [2, 'c_88c49d2590c715d4'],
  [3, 42],
  [
    4,
    [
      [1, 'An earlier question'],
      [2, 'An earlier answer'],
    ],
  ],
];

describe('protobufStrings', () => {
  it('finds every string with its field path, nested ones included', () => {
    expect(protobufStrings(encodeMessage(REQUEST))).toEqual([
      {
        path: '1.1',
        text: 'Please email robin_hale@example.com about the plan.',
      },
      { path: '1.4', text: 'en' },
      { path: '2', text: 'c_88c49d2590c715d4' },
      { path: '4.1', text: 'An earlier question' },
      { path: '4.2', text: 'An earlier answer' },
    ]);
  });

  it('reads a nested message whose bytes are printable both as text and as a message', () => {
    // {1: {1: prompt}}: the inner message starts with "\n" and a printable
    // length byte, so it also reads as text.
    const prompt = 'Please email robin_hale@example.com about the plan.';
    const found = protobufStrings(encodeMessage([[1, [[1, prompt]]]]));
    expect(found).toContainEqual({ path: '1.1', text: prompt });
    expect(
      found?.find((item) => item.path === '1')?.text.endsWith(prompt),
    ).toBe(true);
  });

  it('reads fixed-width fields and large varints', () => {
    const bytes = Uint8Array.from([
      0x09,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8, // field 1, 64-bit
      0x15,
      1,
      2,
      3,
      4, // field 2, 32-bit
      0x18,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0x01, // field 3, varint
      0x22,
      2,
      0x68,
      0x69, // field 4, "hi"
    ]);
    expect(protobufStrings(bytes)).toEqual([{ path: '4', text: 'hi' }]);
  });

  it('reads text in any script and keeps tabs and line breaks', () => {
    const text = 'Позвоните Ивану\n请把报告发给李国强先生。\tok';
    expect(protobufStrings(encodeMessage([[5, text]]))).toEqual([
      { path: '5', text },
    ]);
  });

  it('returns null for bytes that are not one whole message', () => {
    const whole = encodeMessage(REQUEST);
    expect(protobufStrings(whole.subarray(0, whole.length - 3))).toBeNull();
    expect(protobufStrings(new TextEncoder().encode('{"a":1}'))).toBeNull();
    expect(protobufStrings(Uint8Array.from([0x0b, 0x0c]))).toBeNull(); // group
    expect(protobufStrings(Uint8Array.from([0x00, 0x01]))).toBeNull(); // field 0
    expect(protobufStrings(new Uint8Array(0))).toBeNull();
  });

  it('does not take bytes that are not text for a string', () => {
    const binary = Uint8Array.from([0xff, 0xfe, 0x00, 0x01]);
    expect(protobufStrings(encodeMessage([[1, binary]]))).toEqual([]);
  });

  it('stops at the depth limit without failing', () => {
    let message: WireMessage = [[1, 'deep text']];
    for (let i = 0; i < PROTOBUF_LIMITS.maxDepth + 2; i += 1) {
      message = [[1, message]];
    }
    expect(protobufStrings(encodeMessage(message))).toEqual([]);
  });

  it('throws at the string and size limits (the caller blocks)', () => {
    const many: [number, string][] = Array.from(
      { length: PROTOBUF_LIMITS.maxStrings + 1 },
      () => [1, 'x'],
    );
    expect(() => protobufStrings(encodeMessage(many))).toThrow(
      ProtobufLimitError,
    );
    expect(() =>
      protobufStrings(new Uint8Array(PROTOBUF_LIMITS.maxBytes + 1)),
    ).toThrow(ProtobufLimitError);
  });

  it('never throws anything but its limit error on random bytes', () => {
    let seed = 20261210;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let run = 0; run < 2000; run += 1) {
      const bytes = Uint8Array.from(
        { length: next() % 200 },
        () => next() % 256,
      );
      const result = protobufStrings(bytes);
      expect(result === null || Array.isArray(result)).toBe(true);
    }
  });
});

describe('decodeBase64', () => {
  it('reads standard and URL-safe base64, with or without padding', () => {
    const bytes = Uint8Array.from([0xfb, 0xff, 0xbf, 0x01]);
    const standard = Buffer.from(bytes).toString('base64');
    const urlSafe = Buffer.from(bytes).toString('base64url');
    expect(decodeBase64(standard)).toEqual(bytes);
    expect(decodeBase64(urlSafe)).toEqual(bytes);
    expect(decodeBase64(standard.replace(/=+$/, ''))).toEqual(bytes);
    expect(decodeBase64('a$b=')).toBeNull();
    expect(decodeBase64('abcde')).toBeNull();
  });
});

describe('decodeFormBody', () => {
  it('reads a base64 protobuf field (Gemini processSession)', () => {
    const value = toBase64(encodeMessage(REQUEST));
    const body = new URLSearchParams({
      'f.req': value,
      at: 'AJvLN6x',
    }).toString();
    const form = decodeFormBody(body, { protobuf: true });
    const protobuf = form?.fields.filter((field) => field.kind === 'protobuf');
    expect(protobuf?.map((field) => field.path)).toEqual([
      'f.req:1.1',
      'f.req:1.4',
      'f.req:2',
      'f.req:4.1',
      'f.req:4.2',
    ]);
    expect(protobuf?.[0]?.text).toContain('robin_hale@example.com');
  });

  it('leaves protobuf alone unless asked (requests to other sites)', () => {
    const value = toBase64(encodeMessage(REQUEST));
    const form = decodeFormBody(`f.req=${encodeURIComponent(value)}`, {
      protobuf: false,
    });
    expect(form?.fields.map((field) => field.kind)).toEqual(['value']);
  });

  it('follows JSON held in strings (Google batchexecute)', () => {
    const inner = JSON.stringify([null, ['Notes for robin_hale@example.com']]);
    const freq = JSON.stringify([[['MUAZcd', inner, null, 'generic']]]);
    const body = `f.req=${encodeURIComponent(freq)}&at=AJvLN6x`;
    const form = decodeFormBody(body, { protobuf: true });
    expect(
      form?.fields.filter((f) => f.kind === 'json').map((f) => f.text),
    ).toContain('Notes for robin_hale@example.com');
    expect(form?.json).toHaveLength(2);
  });

  it('returns null for text that is not a form', () => {
    expect(decodeFormBody('hello there', { protobuf: true })).toBeNull();
    expect(decodeFormBody('{"a":"b=c"}', { protobuf: true })).toBeNull();
    expect(formFields('a=1&b=2')).toEqual([
      ['a', '1'],
      ['b', '2'],
    ]);
  });
});

describe('isUnderPath', () => {
  it('matches a field path and the fields under it', () => {
    expect(isUnderPath('f.req:1.1', 'f.req:1')).toBe(true);
    expect(isUnderPath('f.req:1', 'f.req:1')).toBe(true);
    expect(isUnderPath('f.req:11', 'f.req:1')).toBe(false);
    expect(isUnderPath('f.req:2', 'f.req')).toBe(true);
    expect(isUnderPath('f.request:2', 'f.req')).toBe(false);
  });
});
