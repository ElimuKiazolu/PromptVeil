import {
  NET_KEY_OFFER,
  NET_MAIN_HELLO,
  isHandshakeWindowOpen,
  isValidKey,
  netChannelEvent,
  parseAddition,
  parseDraft,
  parseCopied,
  parsePause,
  parsePolicy,
  parseProgress,
  parseVerdict,
  type NetAddition,
  type NetCategory,
  type NetDraft,
  type NetPause,
  type NetPolicy,
  type NetReport,
} from '@/src/shared/net-protocol.ts';
import { originalFunction } from './wrappers.ts';

/** The isolated side's answer on the user's text of a write. */
export interface VerifyOutcome {
  readonly block: boolean;
  /** "possible" values found (logged only). */
  readonly possible: number;
  /** A rename's title with its values masked; absent: send as typed. */
  readonly title?: string;
}

const NO_ANSWER: VerifyOutcome = { block: true, possible: 0 };

export interface MainChannel {
  /** Sends a report to the isolated side; dropped before the handshake. */
  report(report: NetReport): void;
  /**
   * Asks the isolated side whether the user's text may be sent. Blocks
   * before the handshake, when no heartbeat (or verdict) comes for
   * `stallMs`, or without a verdict within `maxMs`.
   */
  verify(
    texts: readonly string[],
    category: NetCategory,
    limits: { stallMs: number; maxMs: number },
    /** A chat rename: the renamed conversation's ID (see rename.ts). */
    rename?: string,
  ): Promise<VerifyOutcome>;
  /**
   * Hands clipboard text to the isolated side; true when it wrote the
   * clipboard itself (with real values), false (also after `ms`) when the
   * page's own write should go ahead.
   */
  copy(plain: string | null, html: string | null, ms: number): Promise<boolean>;
  /**
   * Asks the isolated side whether an upload's files may go (size and
   * keyed hash of each); false before the handshake, when the heartbeat
   * stops for `stallMs` (the user is still deciding while it comes), or
   * after `maxMs`.
   */
  upload(
    files: readonly { size: number; hash: string }[],
    limits: { stallMs: number; maxMs: number },
  ): Promise<boolean>;
}

export interface MainChannelHandlers {
  onKey(key: string): void;
  onAdd(addition: NetAddition): void;
  /** The values in the tab's drafts now (replaces the previous set). */
  onDraft(draft: NetDraft): void;
  /** The always-mask custom terms now (replaces the previous set). */
  onTerms?(terms: NetDraft): void;
  /** The user paused PromptVeil for the site, or resumed it. */
  onPause?(pause: NetPause): void;
  /** The user's email policy for tier 1. */
  onPolicy?(policy: NetPolicy): void;
  /**
   * Development builds: the assisted live checks' audit set (replaces the
   * previous one); requests that carry it are reported, never blocked.
   */
  onAudit?(audit: NetDraft): void;
  /** Captured before page scripts run, so the page cannot stop a timeout. */
  setTimer(handler: () => void, ms: number): void;
  /** Monotonic ms clock, captured likewise. */
  now(): number;
}

interface Waiting {
  readonly settle: (outcome: VerifyOutcome) => void;
  /** When the last heartbeat (or the request) was seen. */
  last: number;
}

/**
 * The MAIN-world end of the channel. DOM functions are captured when this
 * runs (at document_start, before any page script), so later changes the
 * page makes to EventTarget or CustomEvent cannot intercept it.
 *
 * Only one key is ever accepted, and only during the handshake window.
 * Additions can only grow the block lists; there is no way to remove an
 * entry. The one set that is replaced is the draft set (values typed but
 * not sent), which only background writes are checked against; replacing
 * it never touches the masked values. The user's pause of the site
 * (settings, extension UI) switches the checks off and on again; the page
 * cannot send it, since it does not know the key.
 */
export function startMainChannel(
  doc: Document,
  handlers: MainChannelHandlers,
): MainChannel {
  const proto = EventTarget.prototype;
  const addListener = originalFunction(proto, 'addEventListener');
  const removeListener = originalFunction(proto, 'removeEventListener');
  const dispatch = originalFunction(proto, 'dispatchEvent');
  const CustomEventCtor = CustomEvent;

  let key: string | null = null;
  let nextId = 0;
  const pending = new Map<number, Waiting>();
  const copies = new Map<number, (done: boolean) => void>();

  const onCopied = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const copied = parseCopied(event.detail);
    if (!copied) return;
    const settle = copies.get(copied.id);
    copies.delete(copied.id);
    settle?.(copied.done);
  };

  const onAdd = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const addition = parseAddition(event.detail);
    if (addition) handlers.onAdd(addition);
  };

  const onDraft = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const draft = parseDraft(event.detail);
    if (draft) handlers.onDraft(draft);
  };

  const onTerms = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const terms = parseDraft(event.detail);
    if (terms) handlers.onTerms?.(terms);
  };

  const onPause = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const pause = parsePause(event.detail);
    if (pause) handlers.onPause?.(pause);
  };

  const onPolicy = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const policy = parsePolicy(event.detail);
    if (policy) handlers.onPolicy?.(policy);
  };

  const onAudit = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const audit = parseDraft(event.detail);
    if (audit) handlers.onAudit?.(audit);
  };

  const onVerdict = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const verdict = parseVerdict(event.detail);
    if (!verdict) return;
    const waiting = pending.get(verdict.id);
    pending.delete(verdict.id);
    waiting?.settle({
      block: verdict.block,
      possible: verdict.possible,
      ...(verdict.title === undefined ? {} : { title: verdict.title }),
    });
  };

  const onProgress = (event: Event): void => {
    if (!(event instanceof CustomEventCtor)) return;
    const progress = parseProgress(event.detail);
    const waiting = progress === null ? undefined : pending.get(progress.id);
    if (waiting !== undefined) waiting.last = handlers.now();
  };

  const onOffer = (event: Event): void => {
    if (key !== null || !isHandshakeWindowOpen(doc)) return;
    if (!(event instanceof CustomEventCtor)) return;
    const offered: unknown = event.detail;
    if (!isValidKey(offered)) return;
    key = offered;
    removeListener.call(doc, NET_KEY_OFFER, onOffer);
    addListener.call(doc, netChannelEvent(offered, 'add'), onAdd);
    addListener.call(doc, netChannelEvent(offered, 'draft'), onDraft);
    addListener.call(doc, netChannelEvent(offered, 'terms'), onTerms);
    addListener.call(doc, netChannelEvent(offered, 'pause'), onPause);
    addListener.call(doc, netChannelEvent(offered, 'policy'), onPolicy);
    addListener.call(doc, netChannelEvent(offered, 'copied'), onCopied);
    if (import.meta.env.DEV) {
      addListener.call(doc, netChannelEvent(offered, 'audit'), onAudit);
    }
    addListener.call(doc, netChannelEvent(offered, 'verdict'), onVerdict);
    addListener.call(doc, netChannelEvent(offered, 'progress'), onProgress);
    handlers.onKey(offered);
    dispatch.call(doc, new CustomEventCtor(netChannelEvent(offered, 'ready')));
  };

  addListener.call(doc, NET_KEY_OFFER, onOffer);
  // Lets an isolated side that started earlier send its key now.
  if (isHandshakeWindowOpen(doc)) {
    dispatch.call(doc, new CustomEventCtor(NET_MAIN_HELLO));
  }

  /** Sends `detail` as `message` and waits for its verdict (see verify). */
  const ask = (
    message: 'verify' | 'upload',
    detail: (id: number) => unknown,
    stallMs: number,
    maxMs: number,
  ): Promise<VerifyOutcome> => {
    if (key === null) return Promise.resolve(NO_ANSWER);
    const id = nextId;
    nextId += 1;
    const started = handlers.now();
    const answer = new Promise<VerifyOutcome>((resolve) => {
      const waiting: Waiting = { settle: resolve, last: started };
      pending.set(id, waiting);
      const check = (): void => {
        if (pending.get(id) !== waiting) return;
        const now = handlers.now();
        const stalled = now - waiting.last >= stallMs;
        if (stalled || now - started >= maxMs) {
          pending.delete(id);
          resolve(NO_ANSWER);
          return;
        }
        handlers.setTimer(
          check,
          Math.min(stallMs - (now - waiting.last), maxMs - (now - started)),
        );
      };
      handlers.setTimer(check, Math.min(stallMs, maxMs));
    });
    dispatch.call(
      doc,
      new CustomEventCtor(netChannelEvent(key, message), {
        detail: JSON.stringify(detail(id)),
      }),
    );
    return answer;
  };

  return {
    upload(files, { stallMs, maxMs }) {
      return ask('upload', (id) => ({ id, files }), stallMs, maxMs).then(
        (outcome) => !outcome.block,
      );
    },
    copy(plain, html, ms) {
      if (key === null) return Promise.resolve(false);
      const id = nextId;
      nextId += 1;
      const answer = new Promise<boolean>((resolve) => {
        copies.set(id, resolve);
        handlers.setTimer(() => {
          if (!copies.has(id)) return;
          copies.delete(id);
          resolve(false);
        }, ms);
      });
      dispatch.call(
        doc,
        new CustomEventCtor(netChannelEvent(key, 'copy'), {
          detail: JSON.stringify({ id, plain, html }),
        }),
      );
      return answer;
    },
    report(report) {
      if (key === null) return;
      dispatch.call(
        doc,
        new CustomEventCtor(netChannelEvent(key, 'report'), {
          detail: JSON.stringify(report),
        }),
      );
    },
    verify(texts, category, { stallMs, maxMs }, rename) {
      return ask(
        'verify',
        (id) =>
          rename === undefined
            ? { id, texts, category }
            : { id, texts, category, rename },
        stallMs,
        maxMs,
      );
    },
  };
}
