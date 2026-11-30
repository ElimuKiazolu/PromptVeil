import { describe, expect, it, vi } from 'vitest';
import { createNerClient, NerServiceError } from '@/src/content/ner-client.ts';
import type { Messenger, Protocol } from '@/src/shared/messaging.ts';

type Send = Messenger<Protocol>['send'];

function client(send: (...args: Parameters<Send>) => unknown) {
  return createNerClient({ send: send as Send }, () => 0);
}

const OK = {
  ok: true,
  value: {
    status: 'ok',
    results: [{ spans: [{ start: 0, end: 4, kind: 'person', score: 0.9 }] }],
    windows: 1,
    tokens: 2,
    timings: { loadMs: 0, inferMs: 3 },
  },
};

describe('createNerClient', () => {
  it('sends the sentences and returns their spans', async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    const spans = await client(send).batch(['Dana wrote.']);
    expect(spans).toEqual([[{ start: 0, end: 4, kind: 'person', score: 0.9 }]]);
    expect(send).toHaveBeenCalledWith(
      'ner.detect',
      { texts: ['Dana wrote.'] },
      expect.objectContaining({ timeoutMs: expect.any(Number) as number }),
    );
  });

  it.each([
    [{ ok: true, value: { status: 'error', code: 'timeout' } }, 'timeout'],
    [{ ok: false, error: 'no-receiver' }, 'unavailable'],
    [{ ok: false, error: 'timeout' }, 'timeout'],
    [{ ok: false, error: 'send-failed' }, 'port-lost'],
  ])('rejects with the failure code: %j', async (reply, code) => {
    const failing = client(() => Promise.resolve(reply));
    const error: unknown = await failing.batch(['x']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NerServiceError);
    expect((error as NerServiceError).code).toBe(code);
  });

  it('rejects a reply with the wrong number of results', async () => {
    const failing = client(() => Promise.resolve(OK));
    await expect(failing.batch(['a', 'b'])).rejects.toBeInstanceOf(
      NerServiceError,
    );
  });

  it('warms the model once, and again after a failure', async () => {
    const replies = [
      { ok: false, error: 'timeout' },
      {
        ok: true,
        value: {
          status: 'ok',
          threads: 3,
          crossOriginIsolated: true,
          loadMs: 700,
        },
      },
    ];
    const send = vi.fn(() => Promise.resolve(replies.shift()));
    const ner = client(send);
    ner.warm();
    ner.warm();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    ner.warm();
    ner.warm();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledTimes(2);
    });
  });
});
