import { inflateRawSync, inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_MS,
  countItems,
  DECIDE_MS,
  pieces,
  startUploadGuard,
} from '@/src/content/upload-guard.ts';
import type { WarningText } from '@/src/core/files/warning.ts';
import { fileDigest, type FileIdentity } from '@/src/core/net/hash.ts';
import type { NoticeItem } from '@/src/core/notice/text.ts';
import type { UploadChoice } from '@/src/ui/upload/warning.ts';

const KEY = 'cd'.repeat(32);
const EMAIL = /[\w.]+@[\w.]+\.\w+/gu;

const aborts: AbortController[] = [];
afterEach(() => {
  for (const controller of aborts.splice(0)) controller.abort();
  document.body.replaceChildren();
});

function setUp(options: { conversation?: () => string | null } = {}) {
  const controller = new AbortController();
  aborts.push(controller);
  const warnings: { text: WarningText; choose: (c: UploadChoice) => void }[] =
    [];
  const logged: (readonly NoticeItem[])[] = [];
  let clock = 1_000_000;
  const guard = startUploadGuard({
    doc: document,
    signal: controller.signal,
    identify: (bytes) => ({
      size: bytes.byteLength,
      hash: fileDigest(KEY, [bytes]),
    }),
    inflate: {
      raw: (b) => Promise.resolve(new Uint8Array(inflateRawSync(b))),
      zlib: (b) => Promise.resolve(new Uint8Array(inflateSync(b))),
    },
    // Emails only, as the detector would find them.
    scan: (text) =>
      Promise.resolve(
        countItems(
          [...text.matchAll(EMAIL)].map(() => ({
            type: 'EMAIL' as const,
            subtype: null,
          })),
        ),
      ),
    warn: (text) => {
      let resolve: (c: UploadChoice) => void = () => undefined;
      const choice = new Promise<UploadChoice>((r) => {
        resolve = r;
      });
      let closed = false;
      const close = (c: UploadChoice): void => {
        if (closed) return;
        closed = true;
        resolve(c);
      };
      warnings.push({ text, choose: close });
      return { choice, close };
    },
    log: (found) => logged.push(found),
    conversation: options.conversation ?? (() => 'chat-1'),
    now: () => clock,
    setTimer: (handler, ms) => {
      setTimeout(handler, ms);
    },
  });
  const input = document.createElement('input');
  input.type = 'file';
  document.body.append(input);
  const add = (...files: File[]): void => {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const identity = async (file: File): Promise<FileIdentity> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { size: bytes.byteLength, hash: fileDigest(KEY, [bytes]) };
  };
  return {
    guard,
    warnings,
    logged,
    add,
    identity,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const withEmail = () =>
  new File(['Write to dana.whitfield@example.com today.'], 'notes.txt', {
    type: 'text/plain',
  });

describe('startUploadGuard', () => {
  it('warns about a text file with an email and lets it go after "Upload anyway"', async () => {
    const { guard, warnings, logged, add, identity } = setUp();
    const file = withEmail();
    add(file);
    const asked = guard.judge([await identity(file)]);
    await vi.waitFor(() => {
      expect(warnings).toHaveLength(1);
    });
    expect(warnings[0]?.text.title).toBe('This file contains personal data');
    expect(warnings[0]?.text.lines[0]).toMatch(
      /^Text file, \d+ bytes: This file contains 1 email/u,
    );
    expect(warnings[0]?.text.note).toMatch(/can't replace data inside files/u);
    warnings[0]?.choose('upload');
    expect(await asked).toBe(true);
    expect(logged).toEqual([[{ type: 'EMAIL', subtype: null, count: 1 }]]);
  });

  it('keeps the upload blocked after "Remove file"', async () => {
    const { guard, warnings, logged, add, identity } = setUp();
    const file = withEmail();
    add(file);
    const asked = guard.judge([await identity(file)]);
    await vi.waitFor(() => {
      expect(warnings).toHaveLength(1);
    });
    warnings[0]?.choose('remove');
    expect(await asked).toBe(false);
    expect(logged).toEqual([]);
  });

  it('says images are not checked, and never mentions the file name', async () => {
    const { warnings, add } = setUp();
    add(
      new File(
        [new Uint8Array([137, 80, 78, 71])],
        'dana.whitfield@example.com.png',
        { type: 'image/png' },
      ),
    );
    await vi.waitFor(() => {
      expect(warnings).toHaveLength(1);
    });
    const text = warnings[0]?.text;
    expect(text?.lines[0]).toMatch(
      /^Image, 4 bytes: PromptVeil doesn't check images\. Its name contains 1 email/u,
    );
    expect(JSON.stringify(text)).not.toContain('dana');
  });

  it('lets a file with nothing found go without a warning', async () => {
    const { guard, warnings, logged, add, identity } = setUp();
    const file = new File(['Quarterly figures, nothing personal.'], 'q1.csv');
    add(file);
    expect(await guard.judge([await identity(file)])).toBe(true);
    expect(warnings).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('refuses a file it never saw, one added in another chat, and an expired choice', async () => {
    const chat = { id: 'chat-1' };
    const { guard, warnings, add, identity, tick } = setUp({
      conversation: () => chat.id,
    });
    const unseen = new File(['never added'], 'x.txt');
    expect(await guard.judge([await identity(unseen)])).toBe(false);
    const file = withEmail();
    add(file);
    const id = await identity(file);
    const asked = guard.judge([id]);
    await vi.waitFor(() => {
      expect(warnings).toHaveLength(1);
    });
    warnings[0]?.choose('upload');
    expect(await asked).toBe(true);
    chat.id = 'chat-2';
    expect(await guard.judge([id])).toBe(false);
    chat.id = 'chat-1';
    tick(CONFIRM_MS + 1);
    expect(await guard.judge([id])).toBe(false);
  });

  it('removes the file when no choice comes in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { guard, warnings, add, identity } = setUp();
      const file = withEmail();
      add(file);
      const id = await identity(file);
      await vi.waitFor(() => {
        expect(warnings).toHaveLength(1);
      });
      const asked = guard.judge([id]);
      await vi.advanceTimersByTimeAsync(DECIDE_MS + 1);
      expect(await asked).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('namesCover', () => {
  it("lets a write carrying a just-added file name wait for the file's choice", async () => {
    const { guard, warnings, add } = setUp();
    add(
      new File(['CV'], 'dana.whitfield@example.com CV.pdf', {
        type: 'application/pdf',
      }),
    );
    const covered = guard.namesCover(['dana.whitfield@example.com']);
    expect(covered).not.toBeNull();
    // A value in no file's name is not covered.
    expect(guard.namesCover(['orla@example.org'])).toBeNull();
    expect(guard.namesCover([])).toBeNull();
    await vi.waitFor(() => {
      expect(warnings).toHaveLength(1);
    });
    warnings[0]?.choose('upload');
    expect(await covered).toBe(true);
  });

  it('answers false after "Remove file"', async () => {
    const { guard, warnings, add } = setUp();
    add(new File(['x'], 'orla@example.org.txt'));
    const covered = guard.namesCover(['orla@example.org']);
    await vi.waitFor(() => {
      expect(warnings).toHaveLength(1);
    });
    warnings[0]?.choose('remove');
    expect(await covered).toBe(false);
  });
});

describe('pieces', () => {
  it('splits long text at line breaks into pieces the detector can take', () => {
    const text = `${'a'.repeat(3000)}\n${'b'.repeat(3000)}\n${'c'.repeat(10)}`;
    const out = pieces(text);
    expect(out.join('')).toBe(text);
    expect(out.every((piece) => piece.length <= 4000)).toBe(true);
    expect(pieces('   ')).toEqual([]);
  });
});
