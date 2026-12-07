import { describe, expect, it } from 'vitest';
import { decodeBase64, markerLayer } from '@/src/core/net/discover.ts';
import { parseDiscoverReport } from '@/src/shared/discover-protocol.ts';

const MARKER = 'pvmark7Q2';

describe('markerLayer', () => {
  it('finds the marker as sent, in any case', () => {
    expect(markerLayer(['hello PVMARK7q2 there'], MARKER)).toBe('raw');
    expect(markerLayer(['nothing here'], MARKER)).toBeNull();
  });

  // A marker of letters and digits shows as sent through ordinary URL or
  // JSON encoding; these helpers hide every character, as some encoders do.
  const hex = (c: string, width: number): string =>
    c.charCodeAt(0).toString(16).padStart(width, '0');
  /** Every character percent-encoded. */
  const percent = (text: string): string =>
    Array.from(text, (c) => `%${hex(c, 2)}`).join('');
  /** A JSON string literal with every character as a \u escape. */
  const escaped = (text: string): string =>
    `"${Array.from(text, (c) => `\\u${hex(c, 4)}`).join('')}"`;

  it('undoes URL encoding and form fields', () => {
    expect(markerLayer([`q=${percent(MARKER)}`], MARKER)).toBe('form');
    expect(markerLayer([`%20${percent(MARKER)}`], MARKER)).toBe('url');
  });

  it('follows f.req and JSON nested in strings (batchexecute shape)', () => {
    const inner = `[[null,${escaped(`say ${MARKER}`)}]]`;
    const outer = JSON.stringify([[['ESY5D', inner, null, 'generic']]]);
    const body = `f.req=${encodeURIComponent(outer)}&at=x`;
    expect(markerLayer([body], MARKER)).toBe('freq>json1>json2');
  });

  it('stops at four JSON levels', () => {
    let value = JSON.stringify(MARKER.split('').reverse().join(''));
    for (let i = 0; i < 6; i += 1) value = JSON.stringify([value]);
    expect(markerLayer([value], MARKER)).toBeNull();
  });

  it('decodes one layer of base64 text', () => {
    const encoded = btoa(`some text with ${MARKER} inside`);
    expect(markerLayer([`{"d":"${encoded}"}`], MARKER)).toBe('json1>base64');
    expect(decodeBase64('@@@@')).toBeNull();
  });
});

describe('discover reports', () => {
  const report = {
    transport: 'fetch',
    method: 'POST',
    host: 'gemini.google.com',
    path: '/_/BardChatUi/data/batchexecute',
    body: 'form',
    chars: 120,
    found: 'freq>json1>json2',
  };

  it('accepts a well-formed report', () => {
    expect(parseDiscoverReport(JSON.stringify(report))).toEqual(report);
  });

  it('refuses anything that could carry content', () => {
    for (const bad of [
      { ...report, path: '/x?q=secret' },
      { ...report, found: 'found it: pvmark7Q2 here' },
      { ...report, method: 'post with text' },
      { ...report, chars: -1 },
      { ...report, transport: 'pigeon' },
    ]) {
      expect(parseDiscoverReport(JSON.stringify(bad))).toBeNull();
    }
    expect(parseDiscoverReport('not json')).toBeNull();
  });
});
