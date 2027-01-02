/**
 * Development-only diagnostics.
 *
 * The signature only accepts fixed codes, so prompt text or detected values
 * can never be passed in. For errors, only the error's class name is printed,
 * never its message. Production builds compile every call away.
 */

import type {
  NetBlockCause,
  NetCategory,
  NetSkipReason,
  NetTransport,
  NetWriteCheck,
  NetWriteResult,
  RedefinedReport,
} from './net-protocol.ts';
import type { VaultFailureCode } from './vault-protocol.ts';
import type { DiscoverReport } from './discover-protocol.ts';
import type { NerErrorCode } from './ner-protocol.ts';
import type { NoticeSurface } from '../core/notice/text.ts';

export type DevEvent =
  | 'instance.starting'
  | 'instance.ready'
  | 'instance.orphaned'
  | 'instance.superseded'
  | 'send.intercepted'
  | 'send.passthrough'
  | 'send.masked'
  | 'send.blocked'
  | 'send.ignored-busy'
  | 'guard.installed'
  | 'guard.blocked'
  | 'restore.started'
  | 'restore.stopped'
  | 'restore.applied'
  | 'restore.leak-check'
  | 'restore.leak'
  | 'restore.cross'
  | 'restore.titles'
  | 'rename.masked'
  | 'rename.blocked'
  | 'pipeline.site-reused'
  | 'pipeline.site-fallback'
  | 'pipeline.part-skipped'
  | 'pipeline.site-parts'
  | 'restore.protected'
  | 'restore.unrestored'
  | 'net.ready'
  | 'net.missing'
  | 'net.blocked'
  | 'net.skipped-binary'
  | 'net.checked'
  | 'net.failed'
  | 'net.synced'
  | 'net.draft'
  | 'net.added'
  | 'net.verified'
  /** An upload the upload guard decided (files, wait, outcome). */
  | 'net.upload'
  /** Upload guard: files checked with nothing to warn of, confirmed or removed after the warning, or failed to check. */
  | 'upload.checked'
  | 'upload.confirmed'
  | 'upload.removed'
  | 'upload.failed'
  /** A write whose blocking values were all in a confirmed file's name. */
  | 'write-check.file-name'
  | 'net.write'
  | 'net.redefined'
  | 'net.prompt-field'
  /** Development builds: an audited request carried a run value. */
  | 'net.audit'
  | 'message.rejected'
  | 'message.failed'
  | 'prepass.failed'
  | 'detection.loaded'
  | 'detection.failed'
  | 'warmup.done'
  | 'warmup.failed'
  | 'vault.ready'
  | 'vault.keys-lost'
  | 'vault.failed'
  | 'vault.forbidden'
  | 'vault.masked'
  | 'vault.loaded'
  | 'vault.load-failed'
  | 'vault.migrated'
  | 'vault.cleaned'
  | 'vault.deleted-all'
  | 'notice.failed'
  | 'write-notice.shown'
  | 'write-notice.hidden'
  | 'write-notice.scanned'
  | 'write-notice.silent'
  | 'write-check.blocked'
  | 'session.conversation'
  | 'session.loaded'
  | 'session.failed'
  | 'session.migrated'
  | 'session.dropped'
  | 'pipeline.timing'
  | 'pipeline.possible'
  | 'pipeline.ambiguous-dates'
  | 'pipeline.card-fallback'
  | 'pipeline.next-reading'
  | 'settings.loaded'
  | 'settings.failed'
  | 'ner.forbidden'
  | 'ner.failed'
  | 'ner.batch'
  | 'ner.embed'
  | 'ner.warmed'
  | 'ner.warm-failed'
  | 'pipeline.kept'
  | 'transform.failed'
  | 'discover.ready'
  | 'discover.missing'
  | 'discover.marker'
  | 'discover.request'
  | 'pipeline.carried'
  | 'pipeline.dictionary'
  | 'public-names.failed'
  /** The user's per-value rules (P9). */
  | 'policy.saved'
  | 'policy.loaded'
  | 'policy.failed'
  | 'concept.loaded'
  | 'concept.failed'
  | 'concept.blocked'
  /** The Review panel: shown, sent from, cancelled (counts only). */
  | 'review.shown'
  | 'review.sent'
  | 'review.cancelled'
  /** Values sent as written by the user's choice (counts only). */
  | 'pipeline.released'
  /** Detections changed by the user's rules (counts only). */
  | 'pipeline.policy'
  | 'send.cancelled'
  | 'send.paused'
  | 'net.released'
  | 'net.exempt'
  | 'net.paused'
  /** The in-page layer: its font, and the status mark's state. */
  | 'ui.font'
  | 'ui.mark'
  /** A copy put real values on the clipboard (on), or could not (off). */
  | 'copy.restored'
  /** The rename box shows the real title (count of stand-ins restored). */
  | 'rename.box'
  | 'ui.summary';

export type DevReason =
  | 'on'
  | 'off'
  | 'editor-missing'
  | 'send-button-missing'
  | 'send-button-disabled'
  | 'send-button-stop'
  | 'prompt-changed'
  | 'write-mismatch'
  | 'restore-failed'
  | 'transform-failed'
  | 'send-failed'
  | 'context-invalidated'
  | 'net-missing'
  | 'unexpected-error'
  | 'foreign-sender'
  | 'invalid-shape'
  | 'handler-failed'
  | 'timeout'
  | 'load-failed'
  | 'load-timeout'
  | 'invalid-module'
  | 'disposed'
  | 'no-receiver'
  | 'rejected'
  | 'invalid-response'
  | 'keys-lost'
  | 'vault-error'
  | 'count-mismatch'
  | 'no-mappings'
  | 'decrypt-failed'
  | 'no-match'
  /** A stopped write carried only what was typed in a main composer. */
  | 'draft'
  /** The user closed the Review panel without sending. */
  | 'cancelled'
  /** PromptVeil is paused for the site (settings). */
  | 'paused'
  /** The user's rules could not be read or saved. */
  | 'policy-failed'
  /** The prompt is about a concept the user blocks (FB-1.4). */
  | 'concept-blocked'
  | NerErrorCode;

/** The in-page status mark's states (ui.mark). */
export type MarkStateName =
  'protecting' | 'checking' | 'masked' | 'blocked' | 'paused' | 'error';

const PREFIX = '[PromptVeil]';

/** Distinguishes content-script instances (one per page load or injection). */
const INSTANCE_TAG = Math.random().toString(36).slice(2, 6);

/** Phases of a send whose time is logged (ms). */
export type TimingPhase =
  'rules' | 'prepare' | 'generate' | 'commit' | 'write' | 'total';

export interface DevDetails {
  reason?: DevReason;
  /** Only the error's class name is printed. */
  error?: unknown;
  /** A count, e.g. of values restored or stand-ins left visible. */
  count?: number;
  /** Request safety net: which check blocked, and what kind of request. */
  tier?: 1 | 2;
  category?: NetCategory;
  transport?: NetTransport;
  /** Why the net blocked (email, masked, verified, unreadable). */
  cause?: NetBlockCause;
  /** Kinds of values a full check blocked for (type or type/subtype). */
  kinds?: readonly string[];
  /** Which notice (write notices): card, message or write. */
  surface?: NoticeSurface;
  /** Why a request body was not read. */
  skip?: NetSkipReason;
  /**
   * A first-party write (net.write): method, path with IDs replaced, key
   * names, body kind, how it was checked and the outcome. Never values.
   */
  write?: {
    method: string;
    path: string;
    fields: readonly string[];
    body: string;
    checked: NetWriteCheck;
    result: NetWriteResult;
  };
  /** Vault failure code. */
  vault?: VaultFailureCode;
  /** A duration in ms (e.g. a message request's verification). */
  ms?: number;
  /** Whether a verified message request was blocked. */
  block?: boolean;
  /** Durations of a send's phases, in ms. */
  timings?: Readonly<Partial<Record<TimingPhase, number>>>;
  /**
   * Request discovery (Gemini, development builds): one request's transport,
   * method, host, path with IDs replaced, body kind, text length and the
   * layer where the owner's marker was found. Never content.
   */
  discover?: DiscoverReport;
  /**
   * A guarded network function the page changed (net.redefined): which,
   * how, and whether a test call still reaches the guard.
   */
  redefined?: RedefinedReport;
  /**
   * Where a message request's prompt was found (net.prompt-field): the
   * decoded-field path (e.g. f.req:1.1) and how (match, learned,
   * configured, longest, none). Never content.
   */
  promptField?: { path: string; by: string };
  /**
   * A stand-in the leak check counted that was not restored (restore.leak):
   * its type and rule, why (glued, case, overlap) and the tag names of the
   * elements around it (e.g. BUTTON>SPAN). Never content.
   */
  leak?: { type: string; boundary: string; why: string; at: string };
  /** Stand-ins of other chats left alone: several real values matched. */
  ambiguous?: number;
  /** The status mark's state (ui.mark). */
  state?: MarkStateName;
}

const TIMING_PHASES: readonly TimingPhase[] = [
  'rules',
  'prepare',
  'generate',
  'commit',
  'write',
  'total',
];

const ms = (value: number): string => value.toFixed(1);

export function devlog(event: DevEvent, details: DevDetails = {}): void {
  if (!import.meta.env.DEV) return;
  const parts: string[] = [PREFIX, 'dev', INSTANCE_TAG, event];
  if (details.reason !== undefined) parts.push(details.reason);
  if (details.error !== undefined) parts.push(errorName(details.error));
  if (details.count !== undefined)
    parts.push(`count=${details.count.toString()}`);
  if (details.tier !== undefined) parts.push(`tier=${details.tier.toString()}`);
  if (details.category !== undefined) {
    parts.push(`category=${details.category}`);
  }
  if (details.transport !== undefined) {
    parts.push(`transport=${details.transport}`);
  }
  if (details.cause !== undefined) parts.push(`cause=${details.cause}`);
  if (details.skip !== undefined) parts.push(`skip=${details.skip}`);
  if (details.surface !== undefined) parts.push(`surface=${details.surface}`);
  if (details.kinds !== undefined)
    parts.push(`kinds=${details.kinds.join(',')}`);
  if (details.write !== undefined) {
    const w = details.write;
    parts.push(
      `method=${w.method}`,
      `path=${w.path}`,
      `fields=${w.fields.join(',')}`,
      `body=${w.body}`,
      `checked=${w.checked}`,
      `result=${w.result}`,
    );
  }
  if (details.vault !== undefined) parts.push(`vault=${details.vault}`);
  if (details.ambiguous !== undefined) {
    parts.push(`ambiguous=${details.ambiguous.toString()}`);
  }
  if (details.leak !== undefined) {
    const l = details.leak;
    parts.push(
      `type=${l.type}`,
      `boundary=${l.boundary}`,
      `why=${l.why}`,
      `at=${l.at}`,
    );
  }
  if (details.state !== undefined) parts.push(`state=${details.state}`);
  if (details.ms !== undefined) parts.push(`ms=${ms(details.ms)}`);
  if (details.block !== undefined) parts.push(`block=${String(details.block)}`);
  if (details.timings !== undefined) {
    for (const phase of TIMING_PHASES) {
      const value = details.timings[phase];
      if (value !== undefined) parts.push(`${phase}=${ms(value)}`);
    }
  }
  if (details.discover !== undefined) {
    const d = details.discover;
    parts.push(
      `transport=${d.transport}`,
      `method=${d.method}`,
      `host=${d.host}`,
      `path=${d.path}`,
      `body=${d.body}`,
      `chars=${d.chars.toString()}`,
      `found=${d.found}`,
      `field=${d.field}`,
    );
  }
  if (details.redefined !== undefined) {
    const r = details.redefined;
    parts.push(
      `property=${r.property}`,
      `by=${r.by}`,
      `reaches=${r.reaches ? 'yes' : 'no'}`,
    );
  }
  if (details.promptField !== undefined) {
    const p = details.promptField;
    parts.push(`path=${p.path}`, `by=${p.by}`);
  }
  const line = parts.join(' ');
  // Info level is visible with DevTools' default console levels.
  console.info(line);
  tap?.(line);
}

/** Receives every dev-log line too (assisted live checks); null: none. */
let tap: ((line: string) => void) | null = null;

/**
 * Development builds: also hands every dev-log line (fixed codes, never
 * values) to `listener`, for the assisted live checks; null stops it.
 */
export function setDevlogTap(listener: ((line: string) => void) | null): void {
  if (!import.meta.env.DEV) return;
  tap = listener;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
