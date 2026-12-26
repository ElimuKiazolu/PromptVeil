import { afterEach, describe, expect, it, vi } from 'vitest';
import { geminiNetRules } from '@/src/adapters/gemini.ts';
import { startNetBridge } from '@/src/content/net-bridge.ts';
import { installNetGuard } from '@/src/net/guard.ts';
import {
  AUTH_HEADER,
  authBody,
  channelForm,
  otherBody,
  sendBody,
} from '../../e2e/support/gemini-graphql.ts';
import { documentAtStart, fakeWindow, pageScriptsMayRun } from './net-fakes.ts';

const PROMPT = 'Plan the rota with the warehouse team for next week.';
const API = 'https://geminiweb-pa.clients6.google.com/v1/executeGraphqlStream';
const PATH = 'req0___data__:j.start.variablesJson.input.request.query.text';

function setUp() {
  const doc = documentAtStart();
  const env = fakeWindow();
  installNetGuard(env.win, doc, geminiNetRules);
  const bridge = startNetBridge(doc);
  const asked: string[][] = [];
  bridge.setVerifier((texts) => {
    asked.push([...texts]);
    return Promise.resolve({
      block: false,
      possible: 0,
      items: [],
      values: [],
      hashes: [],
    });
  });
  pageScriptsMayRun(doc);
  const Xhr = env.win.XMLHttpRequest as unknown as new () => XMLHttpRequest;
  return { ...env, bridge, asked, Xhr };
}

const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Gemini sends through the net (P8.5)', () => {
  it('holds a send for the full check, which reads only the prompt', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { bridge, asked, sent, Xhr } = setUp();
    bridge.expectPrompt(`${PROMPT}\n`);
    const xhr = new Xhr();
    xhr.open('POST', API);
    xhr.send(sendBody(PROMPT));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr']);
    });
    expect(asked).toEqual([[PROMPT]]);
    const lines = info.mock.calls.map((call) => String(call[0]));
    expect(
      lines.some((line) =>
        line.endsWith(`net.prompt-field path=${PATH} by=match`),
      ),
    ).toBe(true);
    expect(
      lines.some((line) =>
        line.includes(
          'net.write category=message transport=xhr method=POST path=/v1/:id fields=count,ofs,req0___data__ body=text checked=full result=pass',
        ),
      ),
    ).toBe(true);
  });

  it('reads a send the tab did not see at the configured path', async () => {
    const { asked, sent, Xhr } = setUp();
    const chip = 'Suggest three ideas for the rota';
    const xhr = new Xhr();
    xhr.open('POST', API);
    xhr.send(sendBody(chip));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr']);
    });
    expect(asked).toEqual([[chip]]);
  });

  it('lets other traffic on the path through with tier 2 only, logging no value', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { asked, sent, Xhr } = setUp();
    for (const body of [authBody(), otherBody()]) {
      const xhr = new Xhr();
      xhr.open('POST', API);
      xhr.send(body);
    }
    await settle();
    expect(sent).toEqual(['xhr', 'xhr']);
    expect(asked).toEqual([]);
    const lines = info.mock.calls.map((call) => String(call[0])).join('\n');
    expect(lines).toContain(
      'net.write category=background transport=xhr method=POST path=/v1/:id fields=count,ofs,headers,req0___data__ body=text checked=skipped result=pass',
    );
    expect(lines).not.toContain('SAPISID');
    expect(lines).not.toContain(AUTH_HEADER.slice(15, 40));
  });

  it('blocks a send it cannot read', async () => {
    const { asked, sent, Xhr } = setUp();
    const xhr = new Xhr();
    const failed = vi.fn();
    xhr.addEventListener('error', failed);
    xhr.open('POST', API);
    xhr.send(
      channelForm([
        JSON.stringify({ start: { variablesJson: '{"input":{"request"' } }),
      ]),
    );
    await settle();
    expect(sent).toEqual([]);
    expect(asked).toEqual([]);
    expect(failed).toHaveBeenCalled();
  });
});
