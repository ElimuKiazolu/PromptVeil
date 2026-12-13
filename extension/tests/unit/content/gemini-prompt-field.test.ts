import { afterEach, describe, expect, it, vi } from 'vitest';
import { geminiNetRules } from '@/src/adapters/gemini.ts';
import { startNetBridge } from '@/src/content/net-bridge.ts';
import { installNetGuard } from '@/src/net/guard.ts';
import {
  encodeMessage,
  toBase64,
  type WireMessage,
} from '../../e2e/support/protobuf.ts';
import { documentAtStart, fakeWindow, pageScriptsMayRun } from './net-fakes.ts';

const PROMPT = 'Plan the rota with the warehouse team for next week.';
const LABEL = 'Search Grounding Experiment Arm';
const API = 'https://geminiweb-pa.clients6.google.com/v1/processSession';

/** A processSession body as Gemini sends it: machine strings, final "&". */
function body(prompt: string): string {
  const message: WireMessage = [
    [
      1,
      [
        [1, prompt],
        [2, 'en'],
      ],
    ],
    [2, 'c_0000000000000001'],
    [
      5,
      [
        [1, LABEL],
        [2, 'boq_assistant-bard-web-server_20261208.07_p0'],
      ],
    ],
  ];
  const form = new URLSearchParams({
    'f.req': toBase64(encodeMessage(message)),
    at: 'AJvLN6xQ2pZ:1765497600000',
  });
  return `${form.toString()}&`;
}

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

describe('the Gemini prompt field identifies itself', () => {
  it('gives the full check only the text the tab sent', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { bridge, asked, sent, Xhr } = setUp();
    bridge.expectPrompt(`${PROMPT}\n`);
    const xhr = new Xhr();
    xhr.open('POST', API);
    xhr.send(body(PROMPT));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr']);
    });
    expect(asked).toEqual([[PROMPT]]);
    expect(
      info.mock.calls.some((call) =>
        String(call[0]).endsWith('net.prompt-field path=f.req:1.1 by=match'),
      ),
    ).toBe(true);
  });

  it('learns the path from a match and uses it for a send it did not see', async () => {
    const { bridge, asked, sent, Xhr } = setUp();
    bridge.expectPrompt(PROMPT);
    const first = new Xhr();
    first.open('POST', API);
    first.send(body(PROMPT));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr']);
    });
    const chip = 'Suggest three ideas';
    const second = new Xhr();
    second.open('POST', API);
    second.send(body(chip));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr', 'xhr']);
    });
    expect(asked.at(-1)).toEqual([chip]);
  });

  it('falls back to the longest text before any match', async () => {
    const { asked, Xhr } = setUp();
    const xhr = new Xhr();
    xhr.open('POST', API);
    xhr.send(body('Hi'));
    await settle();
    await vi.waitFor(() => {
      expect(asked).toHaveLength(1);
    });
    expect(asked[0]).toEqual([LABEL]);
  });

  it('reads WebChannel framing: JSON messages, a request index that moves', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { bridge, asked, sent, Xhr } = setUp();
    const channel = (messages: readonly string[]): string => {
      const form = new URLSearchParams({
        count: messages.length.toString(),
        ofs: '0',
      });
      messages.forEach((data, index) => {
        form.set(`req${index.toString()}___data__`, data);
      });
      return form.toString();
    };
    const message = (prompt: string): string =>
      JSON.stringify([[prompt, 'en'], 'c_0000000000000001', [LABEL]]);
    const path =
      'https://geminiweb-pa.clients6.google.com/v1/assistant:processSession';
    bridge.expectPrompt(PROMPT);
    const first = new Xhr();
    first.open('POST', path);
    first.send(channel([message(PROMPT)]));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr']);
    });
    expect(asked).toEqual([[PROMPT]]);
    expect(
      info.mock.calls.some((call) =>
        String(call[0]).endsWith(
          'net.prompt-field path=req0___data__:j.0.0 by=match',
        ),
      ),
    ).toBe(true);
    // A send the tab did not see, behind a control message (req1).
    const chip = 'Suggest three ideas';
    const second = new Xhr();
    second.open('POST', path);
    second.send(channel(['[[1,"noop"]]', message(chip)]));
    await vi.waitFor(() => {
      expect(sent).toEqual(['xhr', 'xhr']);
    });
    expect(asked.at(-1)).toEqual([chip]);
  });
});
