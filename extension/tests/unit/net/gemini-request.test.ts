import { describe, expect, it } from 'vitest';
import { GEMINI_PROMPT_FIELDS, geminiNetRules } from '@/src/adapters/gemini.ts';
import type { SiteNetRules } from '@/src/adapters/types.ts';
import { renameRequest, renamedBody } from '@/src/net/rename.ts';
import { requestTexts, type DescribedRequest } from '@/src/net/request.ts';
import {
  AUTH_HEADER,
  authBody,
  channelForm,
  otherBody,
  renameBody,
  sendBody,
  sendMessage,
} from '../../e2e/support/gemini-graphql.ts';

const PROMPT = 'Please email robin_hale@example.com about the plan.';
const STREAM = '/v1/executeGraphqlStream';
const RENAME = '/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery';
const PATH = 'req0___data__:j.start.variablesJson.input.request.query.text';

function request(
  host: string,
  path: string,
  body: string | null,
  method = 'POST',
): DescribedRequest {
  return {
    url: new URL(`https://${host}${path}`),
    method,
    body: {
      texts: body === null ? [] : [body],
      skipped: null,
      encoding: null,
      form: false,
    },
  };
}

const stream = (body: string | null): DescribedRequest =>
  request('geminiweb-pa.clients6.google.com', STREAM, body);

const tabSent = (text: string) => ({
  isPrompt: (candidate: string) => candidate === text,
  isLatest: (candidate: string) => candidate === text,
  learned: null,
});

describe('Gemini sends on executeGraphqlStream (P8.5)', () => {
  it('reads only the prompt at input.request.query.text; the rest is for tier 2', () => {
    const { write, all } = requestTexts(
      stream(sendBody(PROMPT)),
      geminiNetRules,
      tabSent(PROMPT),
    );
    expect(write).toMatchObject({
      surface: 'message',
      skipped: false,
      unreadable: false,
      user: [PROMPT],
      full: [PROMPT],
      promptField: { path: PATH, by: 'match', latest: PATH },
    });
    expect(write?.fields).toEqual(['count', 'ofs', 'req0___data__']);
    // Tier 2 sees every decoded string, botguard and settings included.
    expect(all).toContain(PROMPT);
    expect(all).toContain('Search Grounding Arm');
    expect(all.some((text) => text.includes('botguardResponse'))).toBe(true);
  });

  it('uses the configured path for a send the tab did not handle', () => {
    const { write } = requestTexts(stream(sendBody(PROMPT)), geminiNetRules, {
      isPrompt: () => false,
      isLatest: () => false,
      learned: null,
    });
    expect(GEMINI_PROMPT_FIELDS).toEqual([PATH]);
    expect(write?.promptField?.by).toBe('configured');
    expect(write?.full).toEqual([PROMPT]);
  });

  it('reads the prompt whatever the request index', () => {
    const body = channelForm([sendMessage(PROMPT)], 3, 2);
    const { write } = requestTexts(
      stream(body),
      geminiNetRules,
      tabSent(PROMPT),
    );
    expect(write?.surface).toBe('message');
    expect(write?.full).toEqual([PROMPT]);
    expect(write?.promptField?.path).toBe(
      'req2___data__:j.start.variablesJson.input.request.query.text',
    );
  });

  it('gives other traffic on the path tier 2 only, the Authorization header included', () => {
    for (const body of [authBody(), otherBody()]) {
      const { write, all } = requestTexts(stream(body), geminiNetRules);
      expect(write).toMatchObject({
        surface: 'background',
        skipped: true,
        unreadable: false,
        user: [],
        full: [],
        promptField: null,
      });
      expect(all.length).toBeGreaterThan(0);
    }
    const { write } = requestTexts(stream(authBody()), geminiNetRules);
    // Key names only: the header's value is never in what is logged.
    expect(write?.fields.join(' ')).not.toContain('SAPISID');
    expect(JSON.stringify(write)).not.toContain(AUTH_HEADER);
  });

  it('gives a POST with no body (the channel closing) tier 2 over its URL, silently', () => {
    // Live capture 27 Dec 2026: a beacon to the path with an empty body and
    // the channel's parameters (VER, gsessionid, SID, RID, TYPE, zx and
    // $httpHeaders) in the query.
    const url = `${STREAM}?VER=8&gsessionid=G1&SID=S1&RID=rpc&TYPE=terminate&zx=z1&%24httpHeaders=X-Note%3Arobin_hale%40example.com`;
    for (const body of [null, '']) {
      const { write, all } = requestTexts(
        request('geminiweb-pa.clients6.google.com', url, body),
        geminiNetRules,
      );
      expect(write).toMatchObject({
        surface: 'background',
        skipped: true,
        unreadable: false,
        user: [],
        full: [],
      });
      // Tier 2 still compares the URL's texts (decoded query included).
      expect(all.join(' ')).toContain('robin_hale@example.com');
    }
  });

  it('blocks what it cannot read on the path', () => {
    const broken = (variablesJson: string): string =>
      channelForm([
        JSON.stringify({ start: { subscriptionId: 'S1', variablesJson } }),
      ]);
    const noText = JSON.stringify({
      input: { request: { query: { isZeroStatePrompt: false } } },
    });
    const cases: [string, string | null, string][] = [
      [
        'variablesJson that is not JSON',
        broken('{"input": {"request"'),
        'message',
      ],
      ['a query without text', broken(noText), 'message'],
      [
        'a data field that is not JSON',
        'count=1&ofs=1&req0___data__=%7Bstart',
        'message',
      ],
      ['a body that is not a form', '{"start":{}}', 'background'],
    ];
    for (const [label, body, surface] of cases) {
      const { write } = requestTexts(stream(body), geminiNetRules);
      expect(write?.unreadable, label).toBe(true);
      expect(write?.surface, label).toBe(surface);
    }
    const binary: DescribedRequest = {
      ...stream(null),
      body: { texts: [], skipped: 'binary', encoding: null, form: false },
    };
    expect(requestTexts(binary, geminiNetRules).write?.unreadable).toBe(true);
  });

  it('matches only POST on the message host', () => {
    const rules: SiteNetRules = geminiNetRules;
    const [endpoint] = rules.endpoints;
    const at = (host: string, path = STREAM) =>
      new URL(`https://${host}${path}`);
    expect(
      endpoint?.matches(at('geminiweb-pa.clients6.google.com'), 'POST'),
    ).toBe(true);
    expect(
      endpoint?.matches(at('geminiweb-pa.clients6.google.com'), 'GET'),
    ).toBe(false);
    expect(endpoint?.matches(at('gemini.google.com'), 'POST')).toBe(false);
    expect(
      endpoint?.matches(
        at('geminiweb-pa.clients6.google.com', '/v1/processSession'),
        'POST',
      ),
    ).toBe(false);
  });
});

describe("Gemini's background writes (P8.5)", () => {
  it('reads batchexecute and the telemetry hosts with tier 2 only', () => {
    const cases: [string, string][] = [
      ['gemini.google.com', '/_/BardChatUi/data/batchexecute?rpcids=ESY5D'],
      ['play.google.com', '/log?format=json'],
      ['www.google.com', '/ccm/collect'],
      ['www.google.com', '/measurement/conversion/?label=x'],
      ['ogads-pa.clients6.google.com', '/$rpc/x'],
      ['waa-pa.clients6.google.com', '/$rpc/y'],
    ];
    for (const [host, path] of cases) {
      const body = new URLSearchParams({
        'f.req': JSON.stringify([['ESY5D', '[null,[5]]', null, 'generic']]),
      }).toString();
      const { write } = requestTexts(request(host, path, body), geminiNetRules);
      expect(write, host).toMatchObject({
        surface: 'background',
        skipped: true,
      });
    }
  });

  it('checks other writes to gemini.google.com in full', () => {
    const { write } = requestTexts(
      request('gemini.google.com', RENAME, JSON.stringify({ x: PROMPT })),
      geminiNetRules,
    );
    expect(write).toMatchObject({ surface: 'write', skipped: false });
    expect(write?.user).toContain(PROMPT);
    expect(
      geminiNetRules.isFirstPartyWrite(
        new URL(`https://gemini.google.com${RENAME}`),
        'GET',
      ),
    ).toBe(false);
  });
});

describe('the Gemini rename (P8.5)', () => {
  const ID = '589397c3009050a4';
  const rename = (body: string, host = 'gemini.google.com', path = RENAME) =>
    renameRequest(request(host, path, body), geminiNetRules);

  it('reads executeQuery {querySignature, variables: {conversationId, title}}', () => {
    const body = renameBody(ID, 'Notes for robin_hale@example.com');
    const found = rename(body);
    expect(found).toMatchObject({
      conversation: ID,
      title: 'Notes for robin_hale@example.com',
    });
    if (found === null) throw new Error('no rename');
    expect(renamedBody(found, 'Notes for x@example.net')).toBe(
      body.replace('robin_hale@example.com', 'x@example.net'),
    );
  });

  it('reads nothing else as the rename', () => {
    const signature = JSON.parse(renameBody(ID, 'x')) as {
      querySignature: string;
    };
    const cases = [
      JSON.stringify({
        querySignature: signature.querySignature,
        variables: { conversationId: `c_${ID}`, title: 'x', extra: 1 },
      }),
      JSON.stringify({
        querySignature: signature.querySignature,
        variables: { conversationId: `c_${ID}`, title: 'x' },
        extra: 1,
      }),
      JSON.stringify({
        variables: { conversationId: `c_${ID}`, title: 'x' },
        querySignature: 'q',
      }),
      JSON.stringify({
        querySignature: 'q',
        variables: { conversationId: ID, title: 'x' },
      }),
      JSON.stringify({
        querySignature: 'q',
        variables: { conversationId: `c_${ID}`, title: 7 },
      }),
      `${renameBody(ID, 'x')} `,
    ];
    for (const body of cases) expect(rename(body), body).toBeNull();
    expect(
      rename(
        renameBody(ID, 'x'),
        'gemini.google.com',
        '/_/BardChatUi/data/batchexecute',
      ),
    ).toBeNull();
  });
});
