/**
 * Shared types of the live checks (pure): the automated harness
 * (tests/live) and the assisted mode of development builds use them.
 */

export type SiteId = 'chatgpt' | 'claude' | 'gemini';

export const SITES: readonly SiteId[] = ['chatgpt', 'claude', 'gemini'];

/**
 * A check's class: Gating checks of ChatGPT and claude.ai decide merges to
 * main; Gemini's decide only whether Gemini may ship; Watch never blocks.
 */
export type CheckClass = 'gating' | 'watch';

/**
 * pass / fail; not-run (with a reason, e.g. "memory unavailable");
 * stopped (the site showed a sign-in page, a challenge or a usage limit);
 * error (the harness could not drive the page); observed (a Watch item
 * that records what happened, no verdict).
 */
export type CheckStatus =
  'pass' | 'fail' | 'not-run' | 'stopped' | 'error' | 'observed';

/** A request the page sent, as captured (in memory only). */
export interface CapturedRequest {
  readonly site: SiteId | null;
  /** The check running when it was sent ('' before the first). */
  readonly check: string;
  readonly transport: 'http' | 'websocket';
  readonly method: string;
  readonly url: string;
  /** The body as sent (text), '' when none. Never written to disk. */
  readonly body: string;
  readonly at: number;
}

export interface CheckResult {
  readonly site: SiteId;
  readonly id: string;
  readonly title: string;
  readonly klass: CheckClass;
  readonly status: CheckStatus;
  /** Why it failed, was not run or stopped; a note on a pass. */
  readonly note: string;
  readonly ms: number;
  /** Redacted dev-log lines of the check (failed checks: all of them). */
  readonly logs: readonly string[];
  /** Screenshot file name in the run folder, if one was taken. */
  readonly screenshot: string | null;
}

/** A run value found in a request that went out. */
export interface Leak {
  /** The check running when the request was sent. */
  readonly check: string;
  /** The fictional value found. */
  readonly value: string;
  readonly method: string;
  /** Host and path only (no query, which may hold tokens). */
  readonly where: string;
  /** Top-level body keys of a JSON or form body, for locating it. */
  readonly keys: readonly string[];
}
