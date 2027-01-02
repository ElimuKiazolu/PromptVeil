import { describe, expect, it, vi } from 'vitest';
import { chatgptNetRules } from '@/src/adapters/chatgpt.ts';
import {
  startNetBridge,
  type VerifierResult,
} from '@/src/content/net-bridge.ts';
import type { FileIdentity } from '@/src/core/net/hash.ts';
import { installNetGuard } from '@/src/net/guard.ts';
import type { NetReport } from '@/src/shared/net-protocol.ts';
import { documentAtStart, fakeWindow, pageScriptsMayRun } from './net-fakes.ts';

const PASS: VerifierResult = {
  block: false,
  possible: 0,
  items: [],
  hashes: [],
};
const UPLOAD_URL =
  'https://sdmntprwestus.oaiusercontent.com/files/00000000-aaaa/raw?sig=abc&se=1';

function setUp() {
  const doc = documentAtStart();
  const env = fakeWindow();
  installNetGuard(env.win, doc, chatgptNetRules);
  const bridge = startNetBridge(doc);
  bridge.setVerifier(() => Promise.resolve(PASS));
  const reports: NetReport[] = [];
  bridge.onReport((report) => reports.push(report));
  pageScriptsMayRun(doc);
  return { ...env, doc, bridge, reports };
}

const bytesOf = async (blob: Blob): Promise<Uint8Array> =>
  new Uint8Array(await blob.arrayBuffer());

/** Sends an XHR PUT with `body` and waits for the net's decision. */
async function put(
  env: ReturnType<typeof setUp>,
  body: Blob,
): Promise<{ sent: boolean; failed: boolean }> {
  const xhr = new env.win.XMLHttpRequest();
  let failed = false;
  xhr.addEventListener('error', () => {
    failed = true;
  });
  xhr.open('PUT', UPLOAD_URL);
  xhr.send(body);
  await vi.waitFor(
    () => {
      expect(env.sent.includes('xhr') || failed).toBe(true);
    },
    { timeout: 3000 },
  );
  return { sent: env.sent.includes('xhr'), failed };
}

describe('upload guard in the net', () => {
  it('lets a confirmed file go to the pinned upload endpoint, as it is', async () => {
    const env = setUp();
    const file = new File(['Notes for Dana Whitfield'], 'notes.txt', {
      type: 'text/plain',
    });
    const expected = env.bridge.identify(await bytesOf(file));
    const asked: (readonly FileIdentity[])[] = [];
    env.bridge.setUploadJudge((files) => {
      asked.push(files);
      return Promise.resolve(true);
    });
    expect(await put(env, file)).toEqual({ sent: true, failed: false });
    expect(asked).toEqual([[expected]]);
    // The page's own File object went, untouched.
    expect(env.payloads).toEqual([file]);
    expect(env.reports).toContainEqual(
      expect.objectContaining({ event: 'net.upload', files: 1, allowed: true }),
    );
  });

  it('blocks a file the user did not confirm, and any upload without a judge', async () => {
    const env = setUp();
    env.bridge.setUploadJudge(() => Promise.resolve(false));
    expect(await put(env, new File(['x'], 'a.pdf'))).toEqual({
      sent: false,
      failed: true,
    });
    expect(env.reports).toContainEqual(
      expect.objectContaining({ event: 'net.blocked', cause: 'upload' }),
    );
    const bare = setUp();
    expect(await put(bare, new File(['y'], 'b.pdf'))).toEqual({
      sent: false,
      failed: true,
    });
  });

  it('asks about the file entries of a first-party form, not its text fields', async () => {
    const env = setUp();
    const file = new File(['PNG'], 'photo.png', { type: 'image/png' });
    const asked: (readonly FileIdentity[])[] = [];
    env.bridge.setUploadJudge((files) => {
      asked.push(files);
      return Promise.resolve(true);
    });
    const form = new FormData();
    form.append('purpose', 'attachment');
    form.append('file', file);
    await env.win.fetch('https://chatgpt.com/backend-api/upload', {
      method: 'POST',
      body: form,
    });
    expect(asked).toEqual([[env.bridge.identify(await bytesOf(file))]]);
    // A form without files is an ordinary write: no question.
    const plain = new FormData();
    plain.append('purpose', 'attachment');
    await env.win.fetch('https://chatgpt.com/backend-api/upload', {
      method: 'POST',
      body: plain,
    });
    expect(asked).toHaveLength(1);
    expect(env.sent).toEqual(['fetch', 'fetch']);
  });

  it('blocks a file where the page cannot wait: a beacon, a synchronous XHR', () => {
    const env = setUp();
    const judge = vi.fn(() => Promise.resolve(true));
    env.bridge.setUploadJudge(judge);
    const form = new FormData();
    form.append('file', new File(['z'], 'c.txt'));
    expect(
      env.win.navigator.sendBeacon(
        'https://chatgpt.com/backend-api/upload',
        form,
      ),
    ).toBe(false);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('PUT', UPLOAD_URL, false);
    expect(() => {
      xhr.send(new File(['z'], 'c.txt'));
    }).not.toThrow();
    expect(judge).not.toHaveBeenCalled();
    expect(env.sent).toEqual([]);
  });

  it('keeps the upload waiting while the user decides', async () => {
    const env = setUp();
    let decide: (allowed: boolean) => void = () => undefined;
    env.bridge.setUploadJudge(
      () =>
        new Promise<boolean>((resolve) => {
          decide = resolve;
        }),
    );
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('PUT', UPLOAD_URL);
    xhr.send(new File(['later'], 'd.txt'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.sent).toEqual([]);
    decide(true);
    await vi.waitFor(() => {
      expect(env.sent).toEqual(['xhr']);
    });
  });
});
