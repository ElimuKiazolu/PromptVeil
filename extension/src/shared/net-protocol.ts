/**
 * Messages between the isolated content script and the MAIN-world request
 * safety net. Both share only the page's DOM, so every message travels as a
 * DOM event the page could in principle see.
 *
 * Handshake: at document_start, before the page has any element a script
 * could run from, the isolated side sends a random key and the MAIN side
 * confirms. Both sides accept handshake messages only during that window, so
 * the key is never visible to page scripts and cannot be replaced later.
 * After the handshake every message uses event names that contain the key,
 * which the page can neither listen to nor forge.
 *
 * Operations are additive only: nothing can remove what it blocks. The
 * user's own decisions, made in extension UI and sent over the keyed
 * channel, are the exceptions: values they never mask (while the rule
 * stands; a removed rule is checked again at once), values they let go as written in one prompt (that prompt only),
 * and a pause of the site in settings.
 *
 * First-party writes sent with fetch are also verified by the isolated side:
 * the net sends the user's text ('verify') and waits for a verdict
 * ('verdict'); while the check runs the isolated side sends a heartbeat
 * ('progress'). No heartbeat for a while, or no verdict within a hard cap,
 * blocks the request.
 */
import { HASH_KEY_PATTERN } from '@/src/core/net/hash.ts';

export const NET_MAIN_HELLO = 'promptveil:net-main-hello';
export const NET_KEY_OFFER = 'promptveil:net-key-offer';

export type NetChannelMessage =
  | 'ready'
  | 'add'
  | 'draft'
  /** The active profile's always-mask custom terms (replaces the set). */
  | 'terms'
  | 'report'
  | 'verify'
  /**
   * An upload (upload guard, 1.0.2): the net asks whether the files it
   * carries may go, by size and keyed hash; answered like 'verify'.
   */
  | 'upload'
  | 'verdict'
  | 'progress'
  /** The user paused PromptVeil for the site (settings), or resumed it. */
  | 'pause'
  /** The user's email policy (FB-1), replacing the previous one. */
  | 'policy'
  /**
   * The page wrote text to the clipboard (its Copy buttons): the isolated
   * side restores this chat's stand-ins and writes the clipboard itself
   * ('copied' answers whether it did; the restored text never comes back).
   */
  | 'copy'
  | 'copied'
  /** Development builds: the assisted live checks' audit set. */
  | 'audit';

export function netChannelEvent(
  key: string,
  message: NetChannelMessage,
): string {
  return `promptveil:${key}:${message}`;
}

/**
 * True only during the content-script phase of document_start: the parser
 * has not yet created any element, so no page script can have run.
 */
export function isHandshakeWindowOpen(doc: Document): boolean {
  // Open while there is no root element yet, or the root has no children.
  return !doc.firstElementChild?.firstElementChild;
}

export function isValidKey(value: unknown): value is string {
  return typeof value === 'string' && HASH_KEY_PATTERN.test(value);
}

/** One form of a masked value (see src/core/net/forms.ts), keyed. */
export interface NetForm {
  /** Length of the compact form. */
  length: number;
  /** Keyed rolling value (pre-check). */
  roll: number;
  /** Keyed HMAC-SHA-256 of the compact form. */
  hash: string;
}

/** Values to add to the net's block lists. */
export interface NetAddition {
  forms: NetForm[];
  /** Email stand-ins issued in this tab (not secret: they are what is sent). */
  standIns: string[];
  /**
   * Keyed hashes of forms tier 2 does not check on message requests: public
   * names masked in one chat because of their context, decided per chat (the
   * isolated side's message check covers them, knowing the conversation).
   * Every other request still checks them. Only ever grows.
   */
  messageExempt: string[];
  /**
   * Keyed hashes of texts this tab sent (src/core/net/prompt-field.ts), so
   * a message request's prompt field identifies itself. Only ever grows.
   */
  prompts: string[];
  /**
   * Keyed form hashes of the user's never-mask values (their rule, set in
   * extension UI): no check stops a request for them.
   */
  exempt: string[];
  /**
   * Keyed form hashes no longer exempt: the user removed their never-mask
   * rule (adds protection, so it is always allowed).
   */
  revoked: string[];
  /**
   * Values the user let go as written in one prompt (the Review panel's
   * "send as written"): their keyed form hashes, honoured only on a message
   * request whose prompt field is that text (keyed prompt hash), for
   * RELEASE_MS.
   */
  releases: NetRelease[];
}

export interface NetRelease {
  prompt: string;
  forms: string[];
}

/** How long a release holds for its prompt (a resend of it included). */
export const RELEASE_MS = 120_000;

/** The user's pause of the site (settings), on or off. */
export interface NetPause {
  paused: boolean;
}

/**
 * The values detected in the tab's drafts (composers, while typing; not
 * masked or sent yet), keyed like masked values. Each message replaces the
 * previous set: the net checks them only on the site's background writes
 * (telemetry), which get no full check (P8.4). It never touches the masked
 * values, which only ever grow.
 */
export interface NetDraft {
  forms: NetForm[];
}

/** User text the net asks the isolated side to verify. */
export interface NetVerifyRequest {
  id: number;
  texts: string[];
  /** The write's surface, so a blocked write can be explained. */
  category: NetCategory;
  /**
   * A chat rename (src/net/rename.ts): the renamed conversation's ID as
   * the site writes it. The text is the new title; the isolated side may
   * answer with it masked (NetVerdict.title).
   */
  rename?: string;
}

/** Files an upload request carries (size and keyed hash of the bytes). */
export interface NetUploadRequest {
  id: number;
  files: { size: number; hash: string }[];
}

/** Most files one upload request may carry. */
export const MAX_UPLOAD_FILES = 20;

export function parseUploadRequest(detail: unknown): NetUploadRequest | null {
  const record = parseObject(detail);
  if (
    record === null ||
    !isWholeNumber(record.id, 0, Number.MAX_SAFE_INTEGER) ||
    !Array.isArray(record.files) ||
    record.files.length === 0 ||
    record.files.length > MAX_UPLOAD_FILES
  ) {
    return null;
  }
  const files: NetUploadRequest['files'] = [];
  for (const file of record.files as unknown[]) {
    if (typeof file !== 'object' || file === null) return null;
    const { size, hash } = file as Record<string, unknown>;
    if (
      !isWholeNumber(size, 0, Number.MAX_SAFE_INTEGER) ||
      typeof hash !== 'string' ||
      !HASH_KEY_PATTERN.test(hash)
    ) {
      return null;
    }
    files.push({ size: size as number, hash });
  }
  return { id: record.id as number, files };
}

/** The isolated side is still checking request `id`. */
export interface NetProgress {
  id: number;
}

export interface NetVerdict {
  id: number;
  /** True when the text holds a value that should have been masked. */
  block: boolean;
  /** "possible" values found (logged only, never blocked). */
  possible: number;
  /**
   * For a rename: the title with its values masked (stand-ins only), to
   * send in place of the one typed. Absent: the title goes as typed.
   */
  title?: string;
}

/** Longest renamed title (src/net/rename.ts MAX_RENAME_LENGTH, masked). */
const MAX_TITLE_LENGTH = 4_000;
const RENAME_ID = /^[A-Za-z0-9-]{1,128}$/;

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const MAX_ITEMS = 10_000;
/** Longest compact form accepted (a PEM block fits). */
const MAX_FORM_LENGTH = 16_384;
const MAX_ROLL = 2_147_483_647;

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    out.push(item);
  }
  return out;
}

function parseObject(detail: unknown): Record<string, unknown> | null {
  if (typeof detail !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

function isWholeNumber(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function isNetForm(value: unknown): value is NetForm {
  if (typeof value !== 'object' || value === null) return false;
  const form = value as Record<string, unknown>;
  return (
    isWholeNumber(form.length, 1, MAX_FORM_LENGTH) &&
    isWholeNumber(form.roll, 0, MAX_ROLL - 1) &&
    typeof form.hash === 'string' &&
    HASH_PATTERN.test(form.hash)
  );
}

export function parseAddition(detail: unknown): NetAddition | null {
  const record = parseObject(detail);
  if (record === null) return null;
  const { forms } = record;
  const standIns = stringArray(record.standIns);
  if (!Array.isArray(forms) || forms.length > MAX_ITEMS || !standIns) {
    return null;
  }
  if (!forms.every(isNetForm)) return null;
  const exempt =
    record.messageExempt === undefined ? [] : stringArray(record.messageExempt);
  if (
    exempt === null ||
    exempt.length > MAX_ITEMS ||
    !exempt.every((hash) => HASH_PATTERN.test(hash))
  ) {
    return null;
  }
  const prompts =
    record.prompts === undefined ? [] : stringArray(record.prompts);
  if (!prompts?.every((hash) => HASH_PATTERN.test(hash))) {
    return null;
  }
  const never = record.exempt === undefined ? [] : stringArray(record.exempt);
  if (!never?.every((hash) => HASH_PATTERN.test(hash))) return null;
  const revoked =
    record.revoked === undefined ? [] : stringArray(record.revoked);
  if (!revoked?.every((hash) => HASH_PATTERN.test(hash))) return null;
  const releases: NetRelease[] = [];
  if (record.releases !== undefined) {
    if (!Array.isArray(record.releases) || record.releases.length > 100) {
      return null;
    }
    for (const entry of record.releases as unknown[]) {
      if (typeof entry !== 'object' || entry === null) return null;
      const release = entry as Record<string, unknown>;
      const hashes = stringArray(release.forms);
      if (
        typeof release.prompt !== 'string' ||
        !HASH_PATTERN.test(release.prompt) ||
        !hashes?.every((hash) => HASH_PATTERN.test(hash))
      ) {
        return null;
      }
      releases.push({ prompt: release.prompt, forms: hashes });
    }
  }
  return {
    forms,
    standIns,
    messageExempt: exempt,
    prompts,
    exempt: never,
    revoked,
    releases,
  };
}

export function parseVerifyRequest(detail: unknown): NetVerifyRequest | null {
  const record = parseObject(detail);
  if (
    record === null ||
    !isWholeNumber(record.id, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  const texts = stringArray(record.texts);
  const { category, rename } = record;
  if (texts === null || !isCategory(category)) return null;
  if (rename === undefined) return { id: record.id as number, texts, category };
  if (typeof rename !== 'string' || !RENAME_ID.test(rename)) return null;
  return { id: record.id as number, texts, category, rename };
}

/** Text the page is about to put on the clipboard. */
export interface NetCopy {
  id: number;
  plain: string | null;
  html: string | null;
}

/** Whether the isolated side wrote the clipboard (with real values). */
export interface NetCopied {
  id: number;
  done: boolean;
}

/** Longest clipboard text handed over (larger copies go as the page wrote them). */
export const MAX_COPY_LENGTH = 1_000_000;

export function parseCopy(detail: unknown): NetCopy | null {
  const record = parseObject(detail);
  if (
    record === null ||
    !isWholeNumber(record.id, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  const text = (value: unknown): string | null | undefined =>
    value === null
      ? null
      : typeof value === 'string' && value.length <= MAX_COPY_LENGTH
        ? value
        : undefined;
  const plain = text(record.plain);
  const html = text(record.html);
  if (plain === undefined || html === undefined) return null;
  return { id: record.id as number, plain, html };
}

export function parseCopied(detail: unknown): NetCopied | null {
  const record = parseObject(detail);
  if (
    record === null ||
    !isWholeNumber(record.id, 0, Number.MAX_SAFE_INTEGER) ||
    typeof record.done !== 'boolean'
  ) {
    return null;
  }
  return { id: record.id as number, done: record.done };
}

/**
 * The email policy for tier 1 (FB-1): every email that is not a stand-in
 * stops a write ('all'), only the user's listed emails do ('only', keyed
 * hashes of their compact forms), or none ('off'). Set from extension
 * settings only; the page cannot send it.
 */
export interface NetPolicy {
  email: 'all' | 'only' | 'off';
  only: string[];
}

export function parsePolicy(detail: unknown): NetPolicy | null {
  const record = parseObject(detail);
  if (record === null) return null;
  const { email } = record;
  const only = stringArray(record.only);
  if (
    (email !== 'all' && email !== 'only' && email !== 'off') ||
    !only?.every((hash) => HASH_PATTERN.test(hash))
  ) {
    return null;
  }
  return { email, only };
}

export function parsePause(detail: unknown): NetPause | null {
  const record = parseObject(detail);
  if (record === null || typeof record.paused !== 'boolean') return null;
  return { paused: record.paused };
}

export function parseDraft(detail: unknown): NetDraft | null {
  const record = parseObject(detail);
  if (record === null) return null;
  const { forms } = record;
  if (!Array.isArray(forms) || forms.length > MAX_ITEMS) return null;
  if (!forms.every(isNetForm)) return null;
  return { forms };
}

export function parseProgress(detail: unknown): NetProgress | null {
  const record = parseObject(detail);
  if (
    record === null ||
    !isWholeNumber(record.id, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  return { id: record.id as number };
}

export function parseVerdict(detail: unknown): NetVerdict | null {
  const record = parseObject(detail);
  if (
    record === null ||
    !isWholeNumber(record.id, 0, Number.MAX_SAFE_INTEGER) ||
    typeof record.block !== 'boolean' ||
    !isWholeNumber(record.possible, 0, MAX_ITEMS)
  ) {
    return null;
  }
  const { title } = record;
  if (
    title !== undefined &&
    (typeof title !== 'string' || title.length > MAX_TITLE_LENGTH)
  ) {
    return null;
  }
  return {
    id: record.id as number,
    block: record.block,
    possible: record.possible as number,
    ...(title === undefined ? {} : { title }),
  };
}

export type NetTransport = 'fetch' | 'xhr' | 'websocket' | 'beacon';
/**
 * Known first-party surfaces ('message', 'writing-block'), the site's own
 * background writes ('background': analytics, telemetry, anti-abuse; known
 * by evidence, checked and blocked like any write but never shown), any
 * other first-party write ('write'), or a request that is not one ('other').
 */
export type NetCategory =
  | 'message'
  | 'writing-block'
  | 'background'
  | 'write'
  /** A read (GET, HEAD) from the site's own hosts: URL checked silently. */
  | 'read'
  | 'other';

/** Why a request body (or part of it) was not read (src/net/body.ts). */
export type NetSkipReason =
  | 'binary'
  | 'compressed'
  | 'corrupt'
  | 'too-large'
  | 'blob'
  | 'stream'
  | 'file';

/** How much of a first-party write's user text was checked. */
export type NetWriteCheck = 'full' | 'sync' | 'skipped';
/** 'masked': a rename sent with its title masked (P8.4). */
export type NetWriteResult = 'pass' | 'block' | 'possible' | 'masked';

/**
 * A first-party write for the dev log: no values, only the method, the
 * path with IDs replaced, key names and what the net did.
 */
export interface NetWriteReport {
  event: 'net.write';
  method: string;
  path: string;
  transport: NetTransport;
  category: NetCategory;
  /** Key names of the body ("writing_block.metadata.subject"). */
  fields: string[];
  /** The body as read: json, text, form, gzip-json, binary, none, … */
  body: string;
  checked: NetWriteCheck;
  result: NetWriteResult;
}

/**
 * Why the net blocked a request:
 * - email: tier 1 found emails that are not stand-ins (`emails` counts them);
 * - masked: tier 2 found values masked earlier (`forms`: their keyed hashes);
 * - verified: the isolated side's full check said block (it knows why);
 * - unreadable: a first-party write whose text could not be read.
 */
/** 'upload': an upload whose files the user did not confirm (1.0.2). */
export type NetBlockCause =
  'email' | 'masked' | 'verified' | 'unreadable' | 'upload';

/** A blocked request; never its content. */
export interface NetBlockedReport {
  event: 'net.blocked';
  tier: 1 | 2;
  category: NetCategory;
  transport: NetTransport;
  cause: NetBlockCause;
  emails: number;
  forms: string[];
}

/** Most form hashes a blocked report carries. */
export const MAX_BLOCKED_FORMS = 20;

/**
 * The properties the net guards (src/net/wrappers.ts): window.fetch,
 * XMLHttpRequest.prototype.open and .send, WebSocket.prototype.send,
 * Navigator.prototype.sendBeacon and the navigator object's own sendBeacon.
 */
export const GUARDED_NAMES = [
  'fetch',
  'xhr-open',
  'xhr-send',
  'websocket-send',
  'beacon',
  'navigator-beacon',
] as const;
export type GuardedName = (typeof GUARDED_NAMES)[number];

/**
 * How a guarded property changed (development diagnostic):
 * - defineProperty: the page put another property in its place;
 * - assignment: the page assigned a function, which our setter put behind
 *   the guard (the property is still ours);
 * - unknown: the property is gone or cannot be read.
 */
export type RedefinedBy = 'defineProperty' | 'assignment' | 'unknown';
const REDEFINED_BY: readonly string[] = [
  'defineProperty',
  'assignment',
  'unknown',
];

/** A guarded property the page changed, and whether calls still reach us. */
export interface RedefinedReport {
  property: GuardedName;
  by: RedefinedBy;
  /** A test call through the property's current value reached the guard. */
  reaches: boolean;
}

/** A redefinition report (a JSON string or a parsed object); null if not. */
export function parseRedefined(detail: unknown): RedefinedReport | null {
  const r =
    typeof detail === 'string'
      ? parseObject(detail)
      : typeof detail === 'object' && detail !== null
        ? (detail as Record<string, unknown>)
        : null;
  if (r === null) return null;
  const { property, by, reaches } = r;
  if (
    !GUARDED_NAMES.some((name) => name === property) ||
    typeof by !== 'string' ||
    !REDEFINED_BY.includes(by) ||
    typeof reaches !== 'boolean'
  ) {
    return null;
  }
  return {
    property: property as GuardedName,
    by: by as RedefinedBy,
    reaches,
  };
}

/** How a message request's prompt field was found (prompt-field.ts). */
export type NetPromptFieldBy =
  'match' | 'learned' | 'configured' | 'longest' | 'none';
const PROMPT_FIELD_BY: readonly string[] = [
  'match',
  'learned',
  'configured',
  'longest',
  'none',
];
/**
 * A decoded-field path: a key, then a protobuf field-number path
 * (f.req:1.1) or a JSON path (req0___data__:j.0.2.text).
 */
const LOGGED_FIELD_PATH =
  /^(?:-|[\w.$%*~-]{1,60}(?::(?:\d{1,10}|j)(?:\.[\w?]{1,32}){0,24})?)$/;

/** What the net reports back; fixed codes only, never request content. */
export type NetReport =
  /** Development builds: where a message request's prompt was found. */
  | { event: 'net.prompt-field'; path: string; by: NetPromptFieldBy }
  /** Development builds: a guarded property the page changed. */
  | ({ event: 'net.redefined' } & RedefinedReport)
  | NetBlockedReport
  | {
      event: 'net.skipped-binary';
      category: NetCategory;
      transport: NetTransport;
      reason: NetSkipReason;
    }
  | { event: 'net.checked'; category: NetCategory; transport: NetTransport }
  | { event: 'net.failed'; category: NetCategory; transport: NetTransport }
  /** How many masked-value forms the net now holds (diagnostic). */
  | { event: 'net.added'; count: number }
  /** A write verified by the isolated side: added time, outcome. */
  | { event: 'net.verified'; ms: number; block: boolean }
  /**
   * An upload the upload guard decided (1.0.2): how many files, the time
   * it waited for the user, and whether it went.
   */
  | { event: 'net.upload'; files: number; ms: number; allowed: boolean }
  | NetWriteReport
  /**
   * Development builds, assisted live checks: a request that went out
   * carrying a form of the run's audit set (keyed hashes, the host and
   * the logged path only; never content). Observation only.
   */
  | NetAuditReport;

/** See NetReport: an audited request that carried an audit form. */
export interface NetAuditReport {
  event: 'net.audit';
  forms: string[];
  transport: NetTransport;
  method: string;
  host: string;
  path: string;
}

const LOGGED_HOST = /^[a-z0-9.-]{1,253}$/;

const TRANSPORTS: readonly string[] = ['fetch', 'xhr', 'websocket', 'beacon'];
const CATEGORIES: readonly string[] = [
  'message',
  'writing-block',
  'background',
  'read',
  'write',
  'other',
];
const SKIP_REASONS: readonly string[] = [
  'binary',
  'compressed',
  'corrupt',
  'too-large',
  'blob',
  'stream',
  'file',
];
const BLOCK_CAUSES: readonly string[] = [
  'email',
  'masked',
  'verified',
  'unreadable',
  'upload',
];

function isCategory(value: unknown): value is NetCategory {
  return typeof value === 'string' && CATEGORIES.includes(value);
}

function parseBlocked(
  r: Record<string, unknown>,
  base: { transport: NetTransport; category: NetCategory },
): NetBlockedReport | null {
  const { tier, cause, emails } = r;
  const forms = stringArray(r.forms);
  if (
    (tier !== 1 && tier !== 2) ||
    typeof cause !== 'string' ||
    !BLOCK_CAUSES.includes(cause) ||
    !isWholeNumber(emails, 0, MAX_ITEMS) ||
    forms === null ||
    forms.length > MAX_BLOCKED_FORMS ||
    !forms.every((form) => HASH_PATTERN.test(form))
  ) {
    return null;
  }
  return {
    event: 'net.blocked',
    tier,
    ...base,
    cause: cause as NetBlockCause,
    emails: emails as number,
    forms,
  };
}

const WRITE_CHECKS: readonly string[] = ['full', 'sync', 'skipped'];
const WRITE_RESULTS: readonly string[] = [
  'pass',
  'block',
  'possible',
  'masked',
];

/** What may appear in a net.write report (never values). */
const LOGGED_METHOD = /^[A-Z]{1,10}$/;
const LOGGED_PATH = /^[A-Za-z0-9/:_.-]{0,512}$/;
const LOGGED_FIELD = /^[A-Za-z0-9_.?-]{1,120}$/;
const LOGGED_BODY = /^[a-z-]{1,40}$/;
const MAX_FIELDS = 40;

function parseWriteReport(
  r: Record<string, unknown>,
  base: { transport: NetTransport; category: NetCategory },
): NetWriteReport | null {
  const { method, path, body, checked, result } = r;
  const fields = stringArray(r.fields);
  if (
    typeof method !== 'string' ||
    !LOGGED_METHOD.test(method) ||
    typeof path !== 'string' ||
    !LOGGED_PATH.test(path) ||
    typeof body !== 'string' ||
    !LOGGED_BODY.test(body) ||
    typeof checked !== 'string' ||
    !WRITE_CHECKS.includes(checked) ||
    typeof result !== 'string' ||
    !WRITE_RESULTS.includes(result) ||
    fields === null ||
    fields.length > MAX_FIELDS ||
    !fields.every((field) => LOGGED_FIELD.test(field))
  ) {
    return null;
  }
  return {
    event: 'net.write',
    method,
    path,
    ...base,
    fields,
    body,
    checked: checked as NetWriteCheck,
    result: result as NetWriteResult,
  };
}

export function parseReport(detail: unknown): NetReport | null {
  const r = parseObject(detail);
  if (r === null) return null;
  if (r.event === 'net.verified') {
    const { ms, block } = r;
    return typeof ms === 'number' &&
      Number.isFinite(ms) &&
      ms >= 0 &&
      typeof block === 'boolean'
      ? { event: 'net.verified', ms, block }
      : null;
  }
  if (r.event === 'net.upload') {
    const { files, ms, allowed } = r;
    return isWholeNumber(files, 0, MAX_UPLOAD_FILES) &&
      typeof ms === 'number' &&
      Number.isFinite(ms) &&
      ms >= 0 &&
      typeof allowed === 'boolean'
      ? { event: 'net.upload', files: files as number, ms, allowed }
      : null;
  }
  // Development builds only: production nets never send it.
  if (import.meta.env.DEV && r.event === 'net.redefined') {
    const redefined = parseRedefined(r);
    return redefined === null ? null : { event: 'net.redefined', ...redefined };
  }
  if (import.meta.env.DEV && r.event === 'net.prompt-field') {
    const { path, by } = r;
    return typeof path === 'string' &&
      LOGGED_FIELD_PATH.test(path) &&
      typeof by === 'string' &&
      PROMPT_FIELD_BY.includes(by)
      ? { event: 'net.prompt-field', path, by: by as NetPromptFieldBy }
      : null;
  }
  if (import.meta.env.DEV && r.event === 'net.audit') {
    const forms = stringArray(r.forms);
    const { transport, method, host, path } = r;
    return forms !== null &&
      forms.length <= MAX_ITEMS &&
      forms.every((form) => HASH_PATTERN.test(form)) &&
      typeof transport === 'string' &&
      TRANSPORTS.includes(transport) &&
      typeof method === 'string' &&
      LOGGED_METHOD.test(method) &&
      typeof host === 'string' &&
      LOGGED_HOST.test(host) &&
      typeof path === 'string' &&
      LOGGED_PATH.test(path)
      ? {
          event: 'net.audit',
          forms,
          transport: transport as NetTransport,
          method,
          host,
          path,
        }
      : null;
  }
  if (r.event === 'net.added') {
    const { count } = r;
    return typeof count === 'number' && Number.isInteger(count) && count >= 0
      ? { event: 'net.added', count }
      : null;
  }
  const transport = r.transport;
  const category = r.category;
  if (typeof transport !== 'string' || !TRANSPORTS.includes(transport))
    return null;
  if (typeof category !== 'string' || !CATEGORIES.includes(category))
    return null;
  const base = {
    transport: transport as NetTransport,
    category: category as NetCategory,
  };
  if (r.event === 'net.blocked') return parseBlocked(r, base);
  if (r.event === 'net.skipped-binary') {
    const { reason } = r;
    return typeof reason === 'string' && SKIP_REASONS.includes(reason)
      ? {
          event: 'net.skipped-binary',
          ...base,
          reason: reason as NetSkipReason,
        }
      : null;
  }
  if (r.event === 'net.write') return parseWriteReport(r, base);
  if (r.event === 'net.checked') return { event: 'net.checked', ...base };
  if (r.event === 'net.failed') return { event: 'net.failed', ...base };
  return null;
}
