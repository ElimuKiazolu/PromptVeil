import type { GuardedName, NetTransport } from '@/src/shared/net-protocol.ts';
import { readBodySync, readFetchBody, type BodyCodecs } from './body.ts';
import { parseRequestUrl, type DescribedRequest } from './request.ts';

/** The page globals the net wraps. */
export interface NetWindow {
  fetch: typeof fetch;
  XMLHttpRequest: { prototype: XMLHttpRequest };
  WebSocket: { prototype: WebSocket };
  Navigator: { prototype: Navigator };
  navigator: Navigator;
  ProgressEvent: new (type: string) => Event;
  location: { href: string };
  setTimeout: (handler: () => void, timeout?: number) => unknown;
}

/**
 * Decides whether a request may go out; false blocks it. Only fetch may wait
 * for an answer (a promise); the other transports must decide at once, and
 * anything but `true` blocks them.
 */
export type AllowRequest = (
  request: DescribedRequest,
  transport: NetTransport,
) => boolean | Promise<boolean>;

/** The current value of a function property, captured before the page runs. */
export function originalFunction<O extends object, K extends keyof O & string>(
  owner: O,
  name: K,
): O[K] {
  const value: unknown = Reflect.get(owner, name);
  if (typeof value !== 'function') {
    throw new TypeError(`${name} is not a function`);
  }
  return value as O[K];
}

/** One guarded property, as installed. */
export interface GuardedProperty {
  readonly name: GuardedName;
  readonly owner: object;
  readonly key: string;
  /** Our accessor's getter: the descriptor holds it while it is ours. */
  readonly getter: () => unknown;
  /** True once the page assigned a function (our setter swapped it in). */
  assigned(): boolean;
}

/**
 * Development builds only: recognises the diagnostic's own test calls
 * (src/net/redefined.ts). A guard that receives one records that it was
 * reached and returns at once, so nothing is sent.
 */
export interface NetProbe {
  /** `marker`: the URL (fetch, XHR open, beacon) or the body (sends). */
  claim(name: GuardedName, marker: unknown): boolean;
}

/** Any function: every function type is assignable to this one. */
type Callable = (this: never, ...args: never[]) => unknown;

/** Puts a guard in front of one implementation. */
type MakeGuard = (impl: Callable) => Callable;

/**
 * Turns a function property into an accessor that keeps the guard in front
 * of whatever the page puts there:
 * - reading returns the guard in front of the current implementation (the
 *   same function object each time for the same implementation);
 * - assigning, as libraries do to wrap or "restore" a function, replaces the
 *   implementation, and the guard stays in front of it;
 * - assigning on an instance gives that instance its own guarded accessor.
 * The accessor is configurable: pages redefine such functions with
 * Object.defineProperty (Gemini's start-up code wraps
 * XMLHttpRequest.prototype.send that way, and stops loading when that
 * throws). A redefinition builds on the value it reads, which is the guard,
 * so the guard stays in the chain next to the browser's function. A page
 * that puts in a function it did not get from here (a pristine copy from a
 * new frame) is outside what the net can stop; see the threat model.
 */
function installGuard(
  owner: object,
  name: string,
  makeGuard: MakeGuard,
  initial?: Callable,
): { getter: () => unknown; assigned: () => boolean } {
  const current: unknown = initial ?? Reflect.get(owner, name);
  if (typeof current !== 'function') {
    throw new TypeError(`${name} is not a function`);
  }
  let impl = current as Callable;
  const guards = new WeakMap<Callable, Callable>();
  const guarded = (fn: Callable): Callable => {
    let guard = guards.get(fn);
    if (!guard) {
      guard = makeGuard(fn);
      guards.set(fn, guard);
    }
    return guard;
  };

  let assigned = false;
  const getter = (): unknown => guarded(impl);
  Object.defineProperty(owner, name, {
    configurable: true,
    enumerable:
      Object.getOwnPropertyDescriptor(owner, name)?.enumerable ?? true,
    get: getter,
    set(this: unknown, value: unknown) {
      // Only functions replace the implementation; anything else is ignored,
      // which keeps the guarded function in place.
      if (typeof value !== 'function') return;
      if (this === owner) {
        impl = value as Callable;
        assigned = true;
      } else if (typeof this === 'object' && this !== null) {
        installGuard(this, name, makeGuard, value as Callable);
      }
    },
  });
  return { getter, assigned: () => assigned };
}

/**
 * Wraps fetch, XMLHttpRequest, WebSocket.send and navigator.sendBeacon so
 * every outgoing request passes `allow` first. Blocked requests fail the way
 * a network error would, so the page's own error handling takes over:
 * fetch rejects, XHR fires error, a WebSocket message is dropped, a beacon
 * returns false.
 */
export function wrapNetwork(
  win: NetWindow,
  codecs: BodyCodecs,
  allow: AllowRequest,
  probe?: NetProbe,
): GuardedProperty[] {
  const base = (): string => win.location.href;
  const installed: GuardedProperty[] = [];
  const install = (
    name: GuardedName,
    owner: object,
    key: string,
    makeGuard: MakeGuard,
    initial?: Callable,
  ): void => {
    installed.push({
      name,
      owner,
      key,
      ...installGuard(owner, key, makeGuard, initial),
    });
  };

  install(
    'fetch',
    win,
    'fetch',
    (impl) =>
      async function guardedFetch(
        this: unknown,
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> {
        const raw =
          input instanceof Request
            ? input.url
            : input instanceof URL
              ? input.href
              : input;
        if (probe?.claim('fetch', raw) === true) {
          return new Response(null, { status: 204 });
        }
        const request: DescribedRequest = {
          url: parseRequestUrl(raw, base()),
          method: (
            init?.method ?? (input instanceof Request ? input.method : 'GET')
          ).toUpperCase(),
          body: await readFetchBody(input, init, codecs),
        };
        if (!(await allow(request, 'fetch'))) {
          throw new TypeError('Failed to fetch');
        }
        return Reflect.apply(impl, this ?? win, [
          input,
          init,
        ]) as Promise<Response>;
      },
  );

  const ProgressEventCtor = win.ProgressEvent;
  const xhrProto = win.XMLHttpRequest.prototype;
  const opened = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  install(
    'xhr-open',
    xhrProto,
    'open',
    (impl) =>
      function guardedOpen(this: XMLHttpRequest, ...args: unknown[]): unknown {
        const [method, url] = args;
        if (probe?.claim('xhr-open', url) === true) return undefined;
        opened.set(this, {
          method: typeof method === 'string' ? method.toUpperCase() : 'GET',
          url: url instanceof URL ? url.href : String(url),
        });
        return Reflect.apply(impl, this, args) as unknown;
      },
  );
  install(
    'xhr-send',
    xhrProto,
    'send',
    (impl) =>
      function guardedXhrSend(
        this: XMLHttpRequest,
        body?: Document | XMLHttpRequestBodyInit | null,
      ): unknown {
        if (probe?.claim('xhr-send', body) === true) return undefined;
        const target = opened.get(this);
        const request: DescribedRequest = {
          url: target ? parseRequestUrl(target.url, base()) : null,
          method: target?.method ?? 'GET',
          body: readBodySync(body, codecs),
        };
        if (allow(request, 'xhr') !== true) {
          // Report it the way a network failure would be reported.
          win.setTimeout(() => {
            this.dispatchEvent(new ProgressEventCtor('error'));
            this.dispatchEvent(new ProgressEventCtor('loadend'));
          }, 0);
          return undefined;
        }
        return Reflect.apply(impl, this, [body]) as unknown;
      },
  );

  install(
    'websocket-send',
    win.WebSocket.prototype,
    'send',
    (impl) =>
      function guardedWsSend(
        this: WebSocket,
        data: string | ArrayBufferLike | Blob | ArrayBufferView,
      ): unknown {
        if (probe?.claim('websocket-send', data) === true) return undefined;
        const request: DescribedRequest = {
          url: parseRequestUrl(this.url, base()),
          method: 'SEND',
          body: readBodySync(data, codecs),
        };
        // A blocked message is dropped; closing the socket could make the page
        // reconnect and resend it.
        if (allow(request, 'websocket') !== true) return undefined;
        return Reflect.apply(impl, this, [data]) as unknown;
      },
  );

  const beaconGuard =
    (name: GuardedName): MakeGuard =>
    (impl) =>
      function guardedBeacon(
        this: unknown,
        url: string | URL,
        data?: BodyInit | null,
      ): boolean {
        if (probe?.claim(name, url) === true) return false;
        const request: DescribedRequest = {
          url: parseRequestUrl(url instanceof URL ? url.href : url, base()),
          method: 'POST',
          body: readBodySync(data, codecs),
        };
        if (allow(request, 'beacon') !== true) return false;
        return Reflect.apply(impl, this ?? win.navigator, [url, data]) === true;
      };
  const nativeBeacon = originalFunction(win.Navigator.prototype, 'sendBeacon');
  install(
    'beacon',
    win.Navigator.prototype,
    'sendBeacon',
    beaconGuard('beacon'),
  );
  // The navigator object gets its own guarded property too, so assigning on
  // it keeps the guard in front.
  install(
    'navigator-beacon',
    win.navigator,
    'sendBeacon',
    beaconGuard('navigator-beacon'),
    nativeBeacon,
  );
  return installed;
}
