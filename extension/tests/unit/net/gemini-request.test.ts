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
  it('reads only the prompt the tab sent; the rest is for tier 2', () => {
    const { write, all } = requestTexts(processSession(), geminiNetRules, {
      isPrompt: (text) => text === PROMPT,
      isLatest: (text) => text === PROMPT,
      learned: null,
    });
    expect(write?.surface).toBe('message');
    expect(write?.promptField).toEqual({
      path: 'f.req:1.1',
      by: 'match',
      latest: 'f.req:1.1',
    });
    expect(write?.user).toEqual([PROMPT]);
    expect(write?.full).toEqual([PROMPT]);
    // Tier 2 sees every decoded string.
    expect(all).toContain(PROMPT);
    expect(all).toContain('An earlier answer');
    expect(all).toContain('AKrAJMronikZ9wjjzmuDEwNsZvqLakd63Q');
  });

  it('finds a regenerated earlier prompt by its hash too', () => {
    const { write } = requestTexts(processSession(), geminiNetRules, {
      isPrompt: (text) => text === 'An earlier question about invoices',
      isLatest: (text) => text === 'An earlier question about invoices',
      learned: null,
    });
    expect(write?.promptField).toEqual({
      path: 'f.req:4.1',
      by: 'match',
      latest: 'f.req:4.1',
    });
    expect(write?.full).toEqual(['An earlier question about invoices']);
  });

  it('falls back to the learned path, then the configured one, then the longest text', () => {
    const none = { isPrompt: () => false, isLatest: () => false };
    const learned = requestTexts(processSession(), geminiNetRules, {
      ...none,
      learned: 'f.req:4.2',
    });
    expect(learned.write?.promptField).toEqual({
      path: 'f.req:4.2',
      by: 'learned',
      latest: null,
    });
    expect(learned.write?.full).toEqual(['An earlier answer']);

    const [endpoint] = geminiNetRules.endpoints;
    if (endpoint === undefined) throw new Error('no endpoint');
    const configured: SiteNetRules = {
      ...geminiNetRules,
      endpoints: [{ ...endpoint, fullCheckPaths: ['f.req:1.1'] }],
    };
    const byConfig = requestTexts(processSession(), configured, {
      ...none,
      learned: null,
    });
    expect(byConfig.write?.promptField?.by).toBe('configured');
    expect(byConfig.write?.full).toEqual([PROMPT]);

    const longest = requestTexts(processSession(), geminiNetRules, {
      ...none,
      learned: null,
    });
    expect(longest.write?.promptField).toEqual({
      path: 'f.req:1.1',
      by: 'longest',
      latest: null,
    });
    expect(longest.write?.user).toEqual([PROMPT]);
  });

  it('never gives machine strings beside the prompt to tier 1 or the full check', () => {
    const labels = 'Search Grounding Experiment Arm';
    const blob = `${'Qm9va2luZyBmb3IgYSBsb25nZXIgYmxvYiBvZiBkYXRh'.repeat(2)}+/==`;
    const message: WireMessage = [
      ...MESSAGE,
      [
        5,
        [
          [1, labels],
          [2, blob],
          [3, 'contact ops-team@example.org'],
        ],
      ],
    ];
    const { write, all } = requestTexts(
      processSession(message),
      geminiNetRules,
      {
        isPrompt: (text) => text === PROMPT,
        isLatest: (text) => text === PROMPT,
        learned: null,
      },
    );
    expect(write?.user).toEqual([PROMPT]);
    expect(all).toEqual(expect.arrayContaining([labels, blob]));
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

  it('reads Google forms that end with "&" (batchexecute, processSession)', () => {
    const inner = JSON.stringify([
      null,
      [['c_0000000000000001', 'Notes robin_hale@example.com']],
    ]);
    const freq = JSON.stringify([[['MUAZcd', inner, null, 'generic']]]);
    const rename = requestTexts(
      request(
        'gemini.google.com',
        '/_/BardChatUi/data/batchexecute?rpcids=MUAZcd',
        `f.req=${encodeURIComponent(freq)}&at=AJvLN6xQ2pZ%3A1765497600000&`,
      ),
      geminiNetRules,
    );
    expect(rename.write?.user).toContain('Notes robin_hale@example.com');
    expect(rename.write?.fields).toEqual(['f.req', 'at']);
    const send = requestTexts(
      request(
        'geminiweb-pa.clients6.google.com',
        '/v1/processSession',
        `&f.req=${toBase64(encodeMessage(MESSAGE))}&&at=AJvLN6xQ2pZ&`,
      ),
      geminiNetRules,
    );
    expect(send.all).toContain(PROMPT);
    expect(send.write?.unreadable).toBe(false);
  });

  it('reads base64 sent with its "+" unescaped (form decoding reads "+" as a space)', () => {
    // A "~" (0x7e) at one of three alignments puts a "+" in the base64.
    const tried = [0, 1, 2].map((n) => {
      const text = `${'x'.repeat(n)}~ ${PROMPT}`;
      return { text, encoded: toBase64(encodeMessage([[1, [[1, text]]]])) };
    });
    const found = tried.find((item) => item.encoded.includes('+'));
    if (found === undefined) throw new Error('no base64 with a "+"');
    const { text: prompt, encoded } = found;
    const { all, write } = requestTexts(
      request(
        'geminiweb-pa.clients6.google.com',
        '/v1/processSession',
        `f.req=${encoded}&at=AJvLN6xQ2pZ&`,
      ),
      geminiNetRules,
      {
        isPrompt: (text) => text === prompt,
        isLatest: () => true,
        learned: null,
      },
    );
    expect(all).toContain(prompt);
    expect(write?.full).toEqual([prompt]);
  });

  describe('in WebChannel framing (live: /v1/<name>:processSession, count first)', () => {
    const PATH = '/v1/assistant:processSession';
    /** count, ofs, then req<N>___data__ per message, no final "&". */
    const channel = (
      messages: readonly string[],
      offset = 0,
    ): DescribedRequest => {
      const form = new URLSearchParams({
        count: messages.length.toString(),
        ofs: offset.toString(),
      });
      messages.forEach((data, index) => {
        form.set(`req${index.toString()}___data__`, data);
      });
      return request('geminiweb-pa.clients6.google.com', PATH, form.toString());
    };
    const pb = toBase64(encodeMessage(MESSAGE));
    const sent = {
      isPrompt: (text: string) => text === PROMPT,
      isLatest: (text: string) => text === PROMPT,
      learned: null,
    };

    it('matches the endpoint with a name before ":processSession"', () => {
      const { write } = requestTexts(channel([pb]), geminiNetRules, sent);
      expect(write?.surface).toBe('message');
      expect(write?.fields).toEqual(['count', 'ofs', 'req0___data__']);
    });

    it('reads a base64 protobuf message in req0___data__', () => {
      const { write, all } = requestTexts(channel([pb]), geminiNetRules, sent);
      expect(write?.promptField).toEqual({
        path: 'req0___data__:1.1',
        by: 'match',
        latest: 'req0___data__:1.1',
      });
      expect(write?.full).toEqual([PROMPT]);
      expect(all).toContain('An earlier answer');
    });

    it('reads every message of a request, JSON ones included', () => {
      const json = JSON.stringify([[PROMPT, 'en'], 'c_0000000000000001', null]);
      const { write, all } = requestTexts(
        channel(['[[1,"noop"],null,"bard-ka"]', json], 4),
        geminiNetRules,
        sent,
      );
      expect(write?.promptField).toEqual({
        path: 'req1___data__:j.0.0',
        by: 'match',
        latest: 'req1___data__:j.0.0',
      });
      expect(write?.full).toEqual([PROMPT]);
      expect(all).toContain('bard-ka');
      expect(all).toContain('c_0000000000000001');
    });

    it('applies a learned path whatever the request index of the message', () => {
      // Learned from a send where the prompt was req0; a request the tab
      // did not handle carries its prompt as req1 behind a control message.
      const unhandled = toBase64(
        encodeMessage([
          [
            1,
            [
              [1, 'Update my record for the clinic.'],
              [2, 'en'],
            ],
          ],
          [
            4,
            [
              [1, PROMPT],
              [2, 'An earlier answer'],
            ],
          ],
        ]),
      );
      const { write } = requestTexts(
        channel(['[[1,"noop"]]', unhandled], 7),
        geminiNetRules,
        { ...sent, learned: 'req0___data__:1.1' },
      );
      // The earlier prompt in the history matches; the new one at the
      // learned path is checked too.
      expect(write?.promptField?.by).toBe('match');
      expect(write?.full).toContain('Update my record for the clinic.');
      expect(write?.full).toContain(PROMPT);
    });

    it('applies configured paths whatever the request index', () => {
      const [endpoint] = geminiNetRules.endpoints;
      if (endpoint === undefined) throw new Error('no endpoint');
      const configured: SiteNetRules = {
        ...geminiNetRules,
        endpoints: [{ ...endpoint, fullCheckPaths: ['req0___data__:1.1'] }],
      };
      const { write } = requestTexts(
        channel(['[[1,"noop"]]', pb]),
        configured,
        { isPrompt: () => false, isLatest: () => false, learned: null },
      );
      expect(write?.promptField?.by).toBe('configured');
      expect(write?.full).toEqual([PROMPT]);
    });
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
