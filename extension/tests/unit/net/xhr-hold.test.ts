import { beforeEach, describe, expect, it } from 'vitest';
import type { NetTransport } from '@/src/shared/net-protocol.ts';
import { captureCodecs } from '@/src/net/body.ts';
import type { DescribedRequest } from '@/src/net/request.ts';
import { wrapNetwork, type NetWindow } from '@/src/net/wrappers.ts';

/** A decision the test settles by hand. */
interface Pending {
  readonly request: DescribedRequest;
  resolve(ok: boolean): void;
  reject(error: Error): void;
}

function fakeWindow() {
  const sent: unknown[] = [];
  let failNextSend = false;
  class FakeXhr extends EventTarget {
    readyState = 0;
    open(...args: [string, string, boolean?]): void {
      this.readyState = args.length > 0 ? 1 : 0;
    }
    send(body?: unknown): void {
      if (failNextSend) {
        failNextSend = false;
        throw new DOMException('state', 'InvalidStateError');
      }
      sent.push(body);
    }
    abort(): void {
      // The browser's abort on a request that was never sent: no change.
    }
  }
  class FakeWebSocket extends EventTarget {
    url = 'wss://gemini.google.com/socket';
    send(): void {
      // Not used here.
    }
  }
  class FakeNavigator {
    sendBeacon(): boolean {
      return true;
    }
  }
  const win = {
    fetch: () => Promise.resolve(new Response('ok')),
    XMLHttpRequest: FakeXhr,
    WebSocket: FakeWebSocket,
    Navigator: FakeNavigator,
    navigator: new FakeNavigator(),
    ProgressEvent: Event,
    location: { href: 'https://gemini.google.com/app' },
    setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  };
  return {
    win: win as unknown as NetWindow,
    sent,
    FakeXhr,
    failNextSend: () => {
      failNextSend = true;
    },
  };
}

const tick = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/** Every event type an XHR fired, in order. */
function events(xhr: EventTarget): string[] {
  const seen: string[] = [];
  for (const type of ['error', 'loadend', 'abort']) {
    xhr.addEventListener(type, () => seen.push(type));
  }
  return seen;
}

describe('held XHR sends', () => {
  let env: ReturnType<typeof fakeWindow>;
  let pending: Pending[];
  let decided: { transport: NetTransport; synchronous: boolean }[];

  beforeEach(() => {
    env = fakeWindow();
    pending = [];
    decided = [];
    // Message requests wait for a decision; everything else goes out.
    wrapNetwork(env.win, captureCodecs(globalThis), (request, transport) => {
      decided.push({ transport, synchronous: request.synchronous === true });
      if (!request.url?.pathname.endsWith('/processSession')) return true;
      return new Promise<boolean>((resolve, reject) => {
        pending.push({ request, resolve, reject });
      });
    });
  });

  const open = (url = '/x/processSession', async = true) => {
    const xhr = new env.FakeXhr();
    xhr.open('POST', url, async);
    return xhr;
  };

  it('holds the send, then sends the same body once the check passes', async () => {
    const xhr = open();
    xhr.send('f.req=abc');
    expect(env.sent).toEqual([]);
    expect(pending).toHaveLength(1);
    pending[0]?.resolve(true);
    await tick();
    expect(env.sent).toEqual(['f.req=abc']);
  });

  it('fails a held send like a network error when the check blocks', async () => {
    const xhr = open();
    const seen = events(xhr);
    xhr.send('f.req=abc');
    pending[0]?.resolve(false);
    await tick();
    await tick();
    expect(env.sent).toEqual([]);
    expect(seen).toEqual(['error', 'loadend']);
  });

  it('blocks when the check itself fails', async () => {
    const xhr = open();
    const seen = events(xhr);
    xhr.send('f.req=abc');
    pending[0]?.reject(new Error('lost'));
    await tick();
    await tick();
    expect(env.sent).toEqual([]);
    expect(seen).toEqual(['error', 'loadend']);
  });

  it('refuses a second send while one is held, as the browser does', () => {
    const xhr = open();
    xhr.send('a=1');
    expect(() => {
      xhr.send('a=2');
    }).toThrow(DOMException);
    expect(pending).toHaveLength(1);
  });

  it('drops a held send the page aborts, with abort and loadend', async () => {
    const xhr = open();
    const seen = events(xhr);
    xhr.send('a=1');
    xhr.abort();
    expect(seen).toEqual(['abort', 'loadend']);
    pending[0]?.resolve(true);
    await tick();
    expect(env.sent).toEqual([]);
  });

  it('drops a held send when the page opens the request again', async () => {
    const xhr = open();
    xhr.send('a=old');
    xhr.open('POST', '/x/processSession');
    xhr.send('a=new');
    pending[0]?.resolve(true);
    await tick();
    expect(env.sent).toEqual([]);
    pending[1]?.resolve(true);
    await tick();
    expect(env.sent).toEqual(['a=new']);
  });

  it('never holds a synchronous XHR: it is blocked at once', async () => {
    const xhr = open('/x/processSession', false);
    const seen = events(xhr);
    xhr.send('a=1');
    expect(decided).toEqual([{ transport: 'xhr', synchronous: true }]);
    await tick();
    expect(env.sent).toEqual([]);
    expect(seen).toEqual(['error', 'loadend']);
  });

  it('sends other XHRs at once', () => {
    const xhr = open('/log');
    xhr.send('x');
    expect(env.sent).toEqual(['x']);
  });

  it('reports a browser send that fails at release as a network error', async () => {
    const xhr = open();
    const seen = events(xhr);
    xhr.send('a=1');
    env.failNextSend();
    pending[0]?.resolve(true);
    await tick();
    await tick();
    expect(seen).toEqual(['error', 'loadend']);
  });

  it('aborts normally when nothing is held', () => {
    const xhr = open('/log');
    const seen = events(xhr);
    xhr.abort();
    expect(seen).toEqual([]);
  });
});
