import { compactForm, MIN_FORM_LENGTH } from '@/src/core/net/compact.ts';
import {
  createFormHasher,
  fileDigest,
  normaliseValue,
  randomHashKey,
  type FileIdentity,
} from '@/src/core/net/hash.ts';
import { createRollingHash, rollingBase } from '@/src/core/net/rolling.ts';
import { promptKey } from '@/src/core/net/prompt-field.ts';
import type { NoticeItem } from '@/src/core/notice/text.ts';
import type { StandInMapping } from '@/src/core/restore/index.ts';
import type { EntityType } from '@/src/shared/entities.ts';
import { devlog, type DevDetails } from '@/src/shared/devlog.ts';
import {
  NET_KEY_OFFER,
  NET_MAIN_HELLO,
  isHandshakeWindowOpen,
  netChannelEvent,
  parseCopy,
  parseReport,
  parseUploadRequest,
  parseVerifyRequest,
  type NetAddition,
  type NetCategory,
  type NetDraft,
  type NetReport,
} from '@/src/shared/net-protocol.ts';

/** How often the isolated side tells the net a check is still running. */
export const VERIFY_HEARTBEAT_MS = 2_000;

/** The isolated side's verdict on the user's text in a first-party write. */
export interface VerifierResult {
  /** The text holds a value that should have been masked. */
  readonly block: boolean;
  /** "possible" values found (counted, never blocked). */
  readonly possible: number;
  /** What blocks it, by kind (for the notice). */
  readonly items: readonly NoticeItem[];
  /**
   * Keyed hashes of the compact forms of the values that block it (the
   * channel key), so a notice can tell whether the user typed them.
   */
  readonly hashes: readonly string[];
  /**
   * A rename's title with its values masked into the renamed chat; the
   * net sends it instead of the typed title (block must be false).
   */
  readonly title?: string;
}

/**
 * Decides whether the user's text in a first-party write may be sent. A
 * rejection blocks it. `rename`: the write is a chat rename of that
 * conversation (the site's ID); the verifier may mask its title.
 */
export type MessageVerifier = (
  texts: readonly string[],
  category: NetCategory,
  rename?: string,
) => Promise<VerifierResult>;

/**
 * The outcome of a verify request, for notices: the verifier's result, or
 * null when it failed (the write was blocked unchecked).
 */
/** Who a keyed form belongs to (no real value). */
export interface FormOwner {
  readonly type: EntityType;
  readonly standIn: string;
}

export type VerdictListener = (
  category: NetCategory,
  result: VerifierResult | null,
) => void;

/** A report from the net as dev-log details (fixed codes only). */
function reportDetails(report: NetReport): DevDetails {
  switch (report.event) {
    case 'net.redefined':
      return {
        redefined: {
          property: report.property,
          by: report.by,
          reaches: report.reaches,
        },
      };
    case 'net.prompt-field':
      return { promptField: { path: report.path, by: report.by } };
    case 'net.added':
      return { count: report.count };
    case 'net.verified':
      return { ms: report.ms, block: report.block };
    case 'net.upload':
      return { count: report.files, ms: report.ms, block: !report.allowed };
    case 'net.blocked':
      return {
        tier: report.tier,
        category: report.category,
        transport: report.transport,
        cause: report.cause,
      };
    case 'net.skipped-binary':
      return {
        category: report.category,
        transport: report.transport,
        skip: report.reason,
      };
    case 'net.write':
      return {
        category: report.category,
        transport: report.transport,
        write: {
          method: report.method,
          path: report.path,
          fields: report.fields,
          body: report.body,
          checked: report.checked,
          result: report.result,
        },
      };
    case 'net.checked':
    case 'net.failed':
      return { category: report.category, transport: report.transport };
    case 'net.audit':
      return { transport: report.transport, count: report.forms.length };
  }
}

export interface NetBridge {
  /** True once the MAIN-world net confirmed the handshake. */
  isReady(): boolean;
  /** Runs `callback` when the net is ready (at once if it already is). */
  onReady(callback: () => void): void;
  /**
   * Gives the net every mapping it has not seen yet: the keyed forms of the
   * real value and (emails) the stand-in. Synchronous, so the net knows a
   * value before any request could carry it.
   */
  sync(mappings: readonly StandInMapping[]): void;
  /**
   * Like sync, for values of another conversation (a renamed chat that is
   * not the one shown): the net learns them, the current chat's list stays.
   */
  learn(mappings: readonly StandInMapping[]): void;
  /**
   * Tells the net not to check these mappings' forms on message requests
   * (public names masked in one chat because of their context; the message
   * check decides them per conversation). Every other request still checks
   * them.
   */
  exemptFromMessages(mappings: readonly StandInMapping[]): void;
  /**
   * Tells the net the text about to be sent (as written into the composer,
   * masked or unchanged), as a keyed hash, so the message request's prompt
   * field identifies itself (src/core/net/prompt-field.ts). Synchronous, so
   * the net knows it before the send's request.
   */
  expectPrompt(text: string): void;
  /**
   * The net forms (src/core/net/forms.ts) of the values detected in the
   * tab's drafts now, replacing the previous set: the net stops background
   * writes (telemetry) that carry them. Forms of values already masked are
   * left out (the masked set covers them everywhere); an empty list clears
   * the set.
   */
  setDraft(forms: readonly string[]): void;
  /**
   * The net forms of the always-mask custom terms in force (F6), replacing
   * the previous set: every request carrying one is stopped, whether or
   * not it was masked before.
   */
  setTerms(forms: readonly string[]): void;
  /**
   * True when a keyed form hash belongs to a value of the conversation shown
   * now (the last mappings synced), false for one masked in another chat of
   * this page.
   */
  isCurrentForm(hash: string): boolean;
  /**
   * Development builds, assisted live checks: gives the net the run's
   * audit set (net forms of its fictional values), replacing the previous
   * one; the net reports requests that go out carrying them (net.audit),
   * never blocking. Returns each form's keyed hash, in order.
   */
  setAudit(forms: readonly string[]): string[];
  /**
   * Answers the net's verify requests for the user's text in first-party
   * writes sent with fetch. Until a verifier is set, every such request is
   * blocked.
   */
  setVerifier(verifier: MessageVerifier): void;
  /** Every verify outcome (after the net was answered). */
  onVerdict(listener: VerdictListener): void;
  /** Every report from the net, parsed (production reports included). */
  onReport(listener: (report: NetReport) => void): void;
  /**
   * The masked value a keyed form hash belongs to: its type and its
   * stand-in (which tells values apart; a value can have several forms).
   */
  valueOfForm(hash: string): FormOwner | null;
  /** The keyed hash of a compact form, as the net computes it. */
  hashForm(form: string): string;
  /** A file's identity as the net computes it over an upload's body. */
  identify(bytes: Uint8Array): FileIdentity;
  /**
   * Answers the net's upload requests (upload guard): true lets the
   * upload go. Until a judge is set, every upload is blocked. While the
   * judge waits (the user deciding), the net is told to keep waiting.
   */
  setUploadJudge(
    judge: (files: readonly FileIdentity[]) => Promise<boolean>,
  ): void;
  /**
   * The user's never-mask values as their rules say now (replacing the
   * last list): the net lets these forms through on every request; forms
   * left out are checked again at once.
   */
  allow(forms: readonly string[]): void;
  /**
   * Values the user let go as written in `text` (the Review panel): the net
   * lets these forms through only on a message request whose prompt is
   * exactly that text. Call before the send.
   */
  release(text: string, forms: readonly string[]): void;
  /** The user paused PromptVeil for the site (settings), or resumed it. */
  setPaused(paused: boolean): void;
  /**
   * The user's email policy for tier 1 (FB-1): 'only' with the compact
   * forms of the listed emails.
   */
  setEmailPolicy(mode: 'all' | 'only' | 'off', only: readonly string[]): void;
  /** Every mapping given to the net in this page (sync and learn). */
  knownMappings(): readonly StandInMapping[];
  /**
   * Answers the page's clipboard writes: resolves true when it wrote the
   * clipboard itself with this chat's real values.
   */
  setCopier(
    copier: (plain: string | null, html: string | null) => Promise<boolean>,
  ): void;
}

function formsOf(mapping: StandInMapping): readonly string[] {
  if (mapping.netForms !== undefined) return mapping.netForms;
  const form = compactForm(mapping.real);
  return form.length >= MIN_FORM_LENGTH ? [form] : [];
}

/**
 * The isolated-world end of the channel to the request safety net. Must run
 * at document_start: the handshake only succeeds before the page has any
 * element a script could run from. If the net never confirms, `isReady`
 * stays false and sends stay blocked.
 */
export function startNetBridge(doc: Document = document): NetBridge {
  const key = randomHashKey((bytes) => crypto.getRandomValues(bytes));
  const hash = createFormHasher(key);
  const rolling = createRollingHash(rollingBase(key));
  let ready = false;
  let verifier: MessageVerifier | null = null;
  let uploadJudge:
    ((files: readonly FileIdentity[]) => Promise<boolean>) | null = null;
  let copier:
    ((plain: string | null, html: string | null) => Promise<boolean>) | null =
    null;
  const waiting: (() => void)[] = [];
  const synced = new Set<string>();
  const ownerByHash = new Map<string, FormOwner>();
  /** Form hashes of the mappings in the last sync (the current chat's). */
  let currentHashes = new Set<string>();
  const exempted = new Set<string>();
  const prompts = new Set<string>();
  /** Hashes of every form given to the net as a masked value. */
  const maskedForms = new Set<string>();
  /** The draft forms as last set, keyed (masked ones included). */
  let draftForms = new Map<string, { length: number; roll: number }>();
  /** The draft hashes the net holds now. */
  let sentDraft = new Set<string>();

  /** Sends the draft set without the values masked since. */
  const sendDraft = (): void => {
    const draft: NetDraft = { forms: [] };
    const hashes = new Set<string>();
    for (const [formHash, form] of draftForms) {
      if (maskedForms.has(formHash)) continue;
      hashes.add(formHash);
      draft.forms.push({ ...form, hash: formHash });
    }
    if (
      hashes.size === sentDraft.size &&
      [...hashes].every((formHash) => sentDraft.has(formHash))
    ) {
      return;
    }
    sentDraft = hashes;
    doc.dispatchEvent(
      new CustomEvent(netChannelEvent(key, 'draft'), {
        detail: JSON.stringify(draft),
      }),
    );
    devlog('net.draft', { count: hashes.size });
  };
  const allowed = new Set<string>();
  /** Mappings given to the net (their real values stay in this world). */
  const known = new Map<string, StandInMapping>();
  const dispatchAddition = (addition: NetAddition): void => {
    doc.dispatchEvent(
      new CustomEvent(netChannelEvent(key, 'add'), {
        detail: JSON.stringify(addition),
      }),
    );
  };
  const verdictListeners: VerdictListener[] = [];
  const reportListeners: ((report: NetReport) => void)[] = [];

  /** Gives the net the forms (and email stand-ins) it has not seen yet. */
  const add = (mappings: readonly StandInMapping[]): void => {
    const addition: NetAddition = {
      forms: [],
      standIns: [],
      messageExempt: [],
      prompts: [],
      exempt: [],
      revoked: [],
      releases: [],
    };
    for (const mapping of mappings) {
      if (synced.has(mapping.standIn)) continue;
      synced.add(mapping.standIn);
      known.set(mapping.standIn, mapping);
      for (const form of formsOf(mapping)) {
        const formHash = hash(form);
        if (mapping.entity !== undefined) {
          ownerByHash.set(formHash, {
            type: mapping.entity,
            standIn: mapping.standIn,
          });
        }
        maskedForms.add(formHash);
        addition.forms.push({
          length: form.length,
          roll: rolling.of(form),
          hash: formHash,
        });
      }
      // Tier 1's email check lets the email stand-ins through.
      if (mapping.boundary === 'email') {
        addition.standIns.push(normaliseValue('email', mapping.standIn));
      }
    }
    if (addition.forms.length === 0 && addition.standIns.length === 0) {
      return;
    }
    doc.dispatchEvent(
      new CustomEvent(netChannelEvent(key, 'add'), {
        detail: JSON.stringify(addition),
      }),
    );
    devlog('net.synced', { count: addition.forms.length });
    // A draft value masked now is covered by the masked set.
    if (addition.forms.some((form) => sentDraft.has(form.hash))) sendDraft();
  };
  const bridge: NetBridge = {
    isReady: () => ready,
    onReady(callback) {
      if (ready) callback();
      else waiting.push(callback);
    },
    sync(mappings) {
      if (!ready) return;
      // Sync always receives the conversation's whole mapping list.
      currentHashes = new Set(
        mappings.flatMap((mapping) =>
          formsOf(mapping).map((form) => hash(form)),
        ),
      );
      add(mappings);
    },
    learn(mappings) {
      if (!ready) return;
      add(mappings);
    },
    exemptFromMessages(mappings) {
      if (!ready) return;
      const hashes = mappings
        .flatMap((mapping) => formsOf(mapping).map((form) => hash(form)))
        .filter((formHash) => !exempted.has(formHash));
      if (hashes.length === 0) return;
      for (const formHash of hashes) exempted.add(formHash);
      const addition: NetAddition = {
        forms: [],
        standIns: [],
        messageExempt: hashes,
        prompts: [],
        exempt: [],
        revoked: [],
        releases: [],
      };
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'add'), {
          detail: JSON.stringify(addition),
        }),
      );
    },
    expectPrompt(text) {
      if (!ready) return;
      const promptHash = hash(promptKey(text));
      if (prompts.has(promptHash)) return;
      prompts.add(promptHash);
      const addition: NetAddition = {
        forms: [],
        standIns: [],
        messageExempt: [],
        prompts: [promptHash],
        exempt: [],
        revoked: [],
        releases: [],
      };
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'add'), {
          detail: JSON.stringify(addition),
        }),
      );
    },
    setDraft(forms) {
      if (!ready) return;
      draftForms = new Map(
        forms.map((form) => [
          hash(form),
          { length: form.length, roll: rolling.of(form) },
        ]),
      );
      sendDraft();
    },
    setTerms(forms) {
      if (!ready) return;
      const terms: NetDraft = {
        forms: [...new Set(forms)].map((form) => ({
          length: form.length,
          roll: rolling.of(form),
          hash: hash(form),
        })),
      };
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'terms'), {
          detail: JSON.stringify(terms),
        }),
      );
    },
    isCurrentForm: (formHash) => currentHashes.has(formHash),
    setAudit(forms) {
      if (!import.meta.env.DEV || !ready) return [];
      const audit: NetDraft = {
        forms: forms.map((form) => ({
          length: form.length,
          roll: rolling.of(form),
          hash: hash(form),
        })),
      };
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'audit'), {
          detail: JSON.stringify(audit),
        }),
      );
      return audit.forms.map((form) => form.hash);
    },
    setVerifier(next) {
      verifier = next;
    },
    setUploadJudge(next) {
      uploadJudge = next;
    },
    identify: (bytes) => ({
      size: bytes.byteLength,
      hash: fileDigest(key, [bytes]),
    }),
    setCopier(next) {
      copier = next;
    },
    onVerdict(listener) {
      verdictListeners.push(listener);
    },
    onReport(listener) {
      reportListeners.push(listener);
    },
    valueOfForm: (formHash) => ownerByHash.get(formHash) ?? null,
    hashForm: (form) => hash(form),
    allow(forms) {
      if (!ready) return;
      const next = new Set(forms.map((form) => hash(form)));
      const added = [...next].filter((formHash) => !allowed.has(formHash));
      const removed = [...allowed].filter((formHash) => !next.has(formHash));
      if (added.length === 0 && removed.length === 0) return;
      allowed.clear();
      for (const formHash of next) allowed.add(formHash);
      dispatchAddition({
        forms: [],
        standIns: [],
        messageExempt: [],
        prompts: [],
        exempt: added,
        revoked: removed,
        releases: [],
      });
      devlog('net.exempt', { count: allowed.size });
    },
    release(text, forms) {
      if (!ready || forms.length === 0) return;
      dispatchAddition({
        forms: [],
        standIns: [],
        messageExempt: [],
        prompts: [],
        exempt: [],
        revoked: [],
        releases: [
          {
            prompt: hash(promptKey(text)),
            forms: [...new Set(forms.map((form) => hash(form)))],
          },
        ],
      });
      devlog('net.released', { count: forms.length });
    },
    setEmailPolicy(mode, only) {
      if (!ready) return;
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'policy'), {
          detail: JSON.stringify({
            email: mode,
            only: [...new Set(only.map((form) => hash(form)))],
          }),
        }),
      );
    },
    knownMappings: () => [...known.values()],
    setPaused(paused) {
      if (!ready) return;
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'pause'), {
          detail: JSON.stringify({ paused }),
        }),
      );
      devlog('net.paused', { reason: paused ? 'on' : 'off' });
    },
  };

  const tell = (category: NetCategory, result: VerifierResult | null): void => {
    for (const listener of verdictListeners) listener(category, result);
  };

  const answer = (id: number, result: VerifierResult): void => {
    doc.dispatchEvent(
      new CustomEvent(netChannelEvent(key, 'verdict'), {
        detail: JSON.stringify({
          id,
          block: result.block,
          possible: result.possible,
          ...(result.title === undefined || result.block
            ? {}
            : { title: result.title }),
        }),
      }),
    );
  };
  const BLOCK: VerifierResult = {
    block: true,
    possible: 0,
    items: [],
    hashes: [],
  };
  const PASS: VerifierResult = { ...BLOCK, block: false };

  if (!isHandshakeWindowOpen(doc)) {
    devlog('net.missing');
    return bridge;
  }

  const offer = (): void => {
    doc.dispatchEvent(new CustomEvent(NET_KEY_OFFER, { detail: key }));
  };
  // A MAIN side that starts after us announces itself; answer only within
  // the handshake window, so a page script can never make us send the key.
  const onHello = (): void => {
    if (!ready && isHandshakeWindowOpen(doc)) offer();
  };

  doc.addEventListener(
    netChannelEvent(key, 'ready'),
    () => {
      ready = true;
      doc.removeEventListener(NET_MAIN_HELLO, onHello);
      devlog('net.ready');
      for (const callback of waiting.splice(0)) callback();
    },
    { once: true },
  );
  doc.addEventListener(netChannelEvent(key, 'report'), (event) => {
    if (!(event instanceof CustomEvent)) return;
    const report = parseReport(event.detail);
    if (!report) return;
    devlog(report.event, reportDetails(report));
    for (const listener of reportListeners) listener(report);
  });
  doc.addEventListener(netChannelEvent(key, 'copy'), (event) => {
    if (!(event instanceof CustomEvent)) return;
    const request = parseCopy(event.detail);
    if (!request) return;
    const answerCopy = (done: boolean): void => {
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'copied'), {
          detail: JSON.stringify({ id: request.id, done }),
        }),
      );
    };
    const current = copier;
    if (current === null) {
      answerCopy(false);
      return;
    }
    current(request.plain, request.html).then(answerCopy, () => {
      answerCopy(false);
    });
  });
  doc.addEventListener(netChannelEvent(key, 'verify'), (event) => {
    if (!(event instanceof CustomEvent)) return;
    const request = parseVerifyRequest(event.detail);
    if (!request) return;
    const current = verifier;
    if (current === null) {
      answer(request.id, BLOCK);
      tell(request.category, null);
      return;
    }
    // A heartbeat while the check runs, so a slow but working check (the
    // model on a long text) is waited for; the MAIN side blocks when it
    // stops.
    const heartbeat = setInterval(() => {
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'progress'), {
          detail: JSON.stringify({ id: request.id }),
        }),
      );
    }, VERIFY_HEARTBEAT_MS);
    current(request.texts, request.category, request.rename)
      .then(
        (result) => {
          answer(request.id, result);
          tell(request.category, result);
        },
        (error: unknown) => {
          devlog('net.failed', { error });
          answer(request.id, BLOCK);
          tell(request.category, null);
        },
      )
      .finally(() => {
        clearInterval(heartbeat);
      });
  });
  doc.addEventListener(netChannelEvent(key, 'upload'), (event) => {
    if (!(event instanceof CustomEvent)) return;
    const request = parseUploadRequest(event.detail);
    if (!request) return;
    const judge = uploadJudge;
    if (judge === null) {
      answer(request.id, BLOCK);
      return;
    }
    // Kept waiting while the user decides in the file's warning.
    const heartbeat = setInterval(() => {
      doc.dispatchEvent(
        new CustomEvent(netChannelEvent(key, 'progress'), {
          detail: JSON.stringify({ id: request.id }),
        }),
      );
    }, VERIFY_HEARTBEAT_MS);
    judge(request.files)
      .then(
        (allowed) => {
          answer(request.id, allowed ? PASS : BLOCK);
        },
        (error: unknown) => {
          devlog('net.failed', { error });
          answer(request.id, BLOCK);
        },
      )
      .finally(() => {
        clearInterval(heartbeat);
      });
  });
  doc.addEventListener(NET_MAIN_HELLO, onHello);
  offer();

  return bridge;
}
