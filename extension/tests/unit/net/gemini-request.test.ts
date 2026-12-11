import { describe, expect, it } from 'vitest';
import { geminiNetRules } from '@/src/adapters/gemini.ts';
import type { SiteNetRules } from '@/src/adapters/types.ts';
import { ProtobufLimitError } from '@/src/core/net/protobuf.ts';
import { requestTexts, type DescribedRequest } from '@/src/net/request.ts';
import {
  encodeMessage,
  toBase64,
  type WireMessage,
} from '../../e2e/support/protobuf.ts';

const PROMPT = 'Please email robin_hale@example.com about the plan.';

/** A processSession-like message: prompt, IDs, and two earlier turns. */
const MESSAGE: WireMessage = [
  [
    1,
    [
      [1, PROMPT],
      [2, 'en'],
    ],
  ],
  [2, 'c_0000000000000001'],
  [3, 'AKrAJMronikZ9wjjzmuDEwNsZvqLakd63Q'],
  [
    4,
    [
      [1, 'An earlier question about invoices'],
      [2, 'An earlier answer'],
    ],
  ],
];

function request(host: string, path: string, body: string): DescribedRequest {
  return {
    url: new URL(`https://${host}${path}`),
    method: 'POST',
    body: { texts: [body], skipped: null, encoding: null, form: false },
  };
}

const processSession = (message: WireMessage = MESSAGE): DescribedRequest =>
  request(
    'geminiweb-pa.clients6.google.com',
    '/v1/processSession',
    new URLSearchParams({
      'f.req': toBase64(encodeMessage(message)),
      at: 'AJvLN6xQ2pZ',
    }).toString(),
  );

describe('Gemini requests as the net reads them', () => {
  it('reads the prompt and earlier turns of processSession, not its tokens', () => {
    const { write, all } = requestTexts(processSession(), geminiNetRules);
    expect(write?.surface).toBe('message');
    expect(write?.user).toEqual(
      expect.arrayContaining([
        PROMPT,
        'An earlier question about invoices',
        'An earlier answer',
      ]),
    );
    expect(write?.user).not.toContain('AKrAJMronikZ9wjjzmuDEwNsZvqLakd63Q');
    // Until the prompt's field is confirmed, the full check reads it all.
    expect(write?.full).toEqual(write?.user);
    // Tier 2 sees every decoded string.
    expect(all).toContain(PROMPT);
    expect(all).toContain('AKrAJMronikZ9wjjzmuDEwNsZvqLakd63Q');
  });

  it('narrows the full check to a configured field path', () => {
    const [endpoint] = geminiNetRules.endpoints;
    if (endpoint === undefined) throw new Error('no endpoint');
    const narrowed: SiteNetRules = {
      ...geminiNetRules,
      endpoints: [{ ...endpoint, fullCheckPaths: ['f.req:1.1'] }],
    };
    const { write } = requestTexts(processSession(), narrowed);
    expect(write?.full).toEqual([PROMPT]);
    // The rest still gets the synchronous checks.
    expect(write?.user).toContain('An earlier question about invoices');
  });

  it('reads a rename in batchexecute through JSON held in strings', () => {
    const inner = JSON.stringify([
      null,
      [['c_0000000000000001', 'Notes for robin_hale@example.com']],
    ]);
    const freq = JSON.stringify([[['MUAZcd', inner, null, 'generic']]]);
    const { write } = requestTexts(
      request(
        'gemini.google.com',
        '/_/BardChatUi/data/batchexecute?rpcids=MUAZcd',
        `f.req=${encodeURIComponent(freq)}&at=AJvLN6xQ2pZ`,
      ),
      geminiNetRules,
    );
    expect(write?.surface).toBe('write');
    expect(write?.user).toContain('Notes for robin_hale@example.com');
    expect(write?.fields).toEqual(['f.req', 'at']);
  });

  it('does not decode protobuf in requests to other sites (tier 2 only)', () => {
    const { write, all } = requestTexts(
      request(
        'play.google.com',
        '/log',
        `f.req=${toBase64(encodeMessage(MESSAGE))}`,
      ),
      geminiNetRules,
    );
    expect(write).toBeNull();
    expect(all).not.toContain(PROMPT);
  });

  it('throws on a message over the parser limits (the net then blocks)', () => {
    const many: [number, string][] = Array.from({ length: 10_001 }, () => [
      1,
      'x',
    ]);
    expect(() => requestTexts(processSession(many), geminiNetRules)).toThrow(
      ProtobufLimitError,
    );
  });
});
