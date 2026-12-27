import { detectEmails } from '../detect/rules/email.ts';
import { compactForm } from './compact.ts';
import { normaliseValue, type FormHasher } from './hash.ts';
import type { RollingHash } from './rolling.ts';
import { unescapeText } from './unescape.ts';
import { MAX_BLOCKED_FORMS } from '../../shared/net-protocol.ts';

export type NetTier = 1 | 2;

const EMPTY: ReadonlySet<string> = new Set<string>();

/**
 * A blocked request says what it carried, for the notice (never values):
 * tier 1 the number of emails that are not stand-ins and the keyed hashes
 * of their compact forms, tier 2 the keyed hashes of the masked-value forms
 * found (each at most MAX_BLOCKED_FORMS). The isolated side compares the
 * hashes with values the user typed, and maps tier-2 forms to their types.
 */
export type NetVerdict =
  | { block: false }
  | { block: true; tier: 1; emails: number; forms: readonly string[] }
  | { block: true; tier: 2; forms: readonly string[] };

const ALLOW: NetVerdict = { block: false };

/** Nesting deeper than this is not followed; such bodies are not normal. */
const MAX_JSON_DEPTH = 64;

/**
 * Every string value inside a parsed JSON value, in document order; object
 * keys are not included.
 */
export function collectJsonValues(value: unknown): string[] {
  const out: string[] = [];
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    const current = item.value;
    if (typeof current === 'string') {
      out.push(current);
    } else if (
      typeof current === 'object' &&
      current !== null &&
      item.depth < MAX_JSON_DEPTH
    ) {
      const children = Array.isArray(current)
        ? (current as unknown[])
        : Object.values(current);
      // Pushed last to first, so they come off the stack in order.
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ value: children[i], depth: item.depth + 1 });
      }
    }
  }
  return out;
}

/** Every string value (and object key) inside a parsed JSON value. */
export function collectJsonStrings(value: unknown): string[] {
  const out: string[] = [];
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    const current = item.value;
    if (typeof current === 'string') {
      out.push(current);
    } else if (
      typeof current === 'object' &&
      current !== null &&
      item.depth < MAX_JSON_DEPTH
    ) {
      const entries = Array.isArray(current)
        ? current.map((v: unknown) => ['', v] as const)
        : Object.entries(current);
      for (const [key, child] of entries) {
        if (key !== '') out.push(key);
        stack.push({ value: child, depth: item.depth + 1 });
      }
    }
  }
  return out;
}

/** Parses text that looks like JSON; undefined if it is not JSON. */
export function parseJsonText(text: string): unknown {
  const first = text.trimStart().charAt(0);
  if (first !== '{' && first !== '[') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** How the net recognises the forms of masked values (needs the channel key). */
export interface FormMatcher {
  readonly rolling: RollingHash;
  readonly hash: FormHasher;
}

/** Keyed forms the net looks for: rolling values per length and hashes. */
export interface FormSet {
  readonly rollingByLength: ReadonlyMap<number, ReadonlySet<number>>;
  readonly formHashes: ReadonlySet<string>;
}

export interface NetKnowledge {
  /** Email stand-ins issued in this tab, normalised. */
  readonly standIns: ReadonlySet<string>;
  /** Accepts stand-ins issued before this page load (e.g. a known format). */
  readonly isStandIn: (normalisedEmail: string) => boolean;
  /**
   * Forms of the values the user masked in this tab: the rolling values of
   * each form length (pre-check) and the keyed hashes (confirmation).
   */
  readonly rollingByLength: ReadonlyMap<number, ReadonlySet<number>>;
  readonly formHashes: ReadonlySet<string>;
  /** Form hashes not checked on message requests (see NetAddition). */
  readonly messageExempt: ReadonlySet<string>;
  /**
   * Form hashes of the user's never-mask values (see NetAddition.exempt):
   * no check stops a request for them.
   */
  readonly exempt: ReadonlySet<string>;
  /**
   * The user's email policy (FB-1) for tier 1: 'all' (default), 'only' the
   * emails whose compact-form hash is listed, or 'off'.
   */
  readonly emailPolicy?: {
    readonly mode: 'all' | 'only' | 'off';
    readonly only: ReadonlySet<string>;
  };
  /**
   * Forms of the values detected in the tab's drafts (typed, not masked or
   * sent yet; see NetDraft), checked on the site's background writes only.
   */
  readonly draft: FormSet;
  /**
   * Forms of the active profile's always-mask custom terms (F6), checked
   * on every request like masked values, replaced when the rules change.
   */
  readonly terms?: FormSet;
  readonly matcher: FormMatcher | null;
}

/**
 * Tier 1, the user's text in first-party writes (escaping already undone):
 * any email that is not a stand-in means personal data is about to be sent.
 * Synchronous, so it covers every transport.
 */
export function violatesTier1(
  messageTexts: readonly string[],
  knowledge: NetKnowledge,
  allowed: ReadonlySet<string> = EMPTY,
): boolean {
  return tier1Emails(messageTexts, knowledge, true, allowed).size > 0;
}

/**
 * Distinct emails in the texts that are not stand-ins (normalised), nor
 * let through by the user (`allowed`: keyed hashes of compact forms).
 */
function tier1Emails(
  messageTexts: readonly string[],
  knowledge: NetKnowledge,
  firstOnly: boolean,
  allowed: ReadonlySet<string>,
): Set<string> {
  const found = new Set<string>();
  const { matcher } = knowledge;
  const policy = knowledge.emailPolicy;
  if (policy?.mode === 'off') return found;
  for (const text of messageTexts) {
    for (const span of detectEmails(text)) {
      const email = normaliseValue('email', span.value);
      if (knowledge.standIns.has(email) || knowledge.isStandIn(email)) {
        continue;
      }
      const hash = matcher === null ? null : matcher.hash(compactForm(email));
      if (hash !== null && allowed.has(hash)) continue;
      // 'only': just the listed emails stop a write (no key yet: all).
      if (policy?.mode === 'only' && hash !== null && !policy.only.has(hash)) {
        continue;
      }
      found.add(email);
      if (firstOnly) return found;
    }
  }
  return found;
}

/**
 * The compact forms of a request text that tier 2 compares: as written and,
 * when they differ, with the site's escaping undone. An HTML reference in a
 * value (`07400&#x20;123456`) leaves letters and digits in the first
 * ("x20") and is gone from the second; checking both can only find more.
 */
export function compactForms(text: string): string[] {
  const raw = compactForm(text);
  if (!text.includes('&')) return [raw];
  const unescaped = compactForm(unescapeText(text).text);
  return unescaped === raw ? [raw] : [raw, unescaped];
}

/**
 * Tier 2, every request: a value the user has already masked in this tab
 * must never leave, whatever the destination or the way it is written. Each
 * text is reduced to its compact forms; every window as long as a masked
 * form whose rolling value matches is confirmed with the keyed hash.
 */
export function violatesTier2(
  texts: readonly string[],
  knowledge: NetKnowledge,
  ignore: ReadonlySet<string> = EMPTY,
  /** A background write: the draft values count too. */
  background = false,
  /** The custom terms count too (requests without the full check). */
  terms = false,
): boolean {
  const { matcher } = knowledge;
  const sets = formSets(knowledge, background, terms);
  if (!matcher || sets.length === 0) return false;
  for (const text of texts) {
    for (const compact of compactForms(text)) {
      if (scanCompact(compact, sets, matcher, null, ignore)) return true;
    }
  }
  return false;
}

/** The form sets a request is checked against, empty ones left out. */
function formSets(
  knowledge: NetKnowledge,
  background: boolean,
  terms: boolean,
): FormSet[] {
  const sets: FormSet[] = [];
  if (knowledge.formHashes.size > 0) sets.push(knowledge);
  if (
    terms &&
    knowledge.terms !== undefined &&
    knowledge.terms.formHashes.size > 0
  ) {
    sets.push(knowledge.terms);
  }
  if (background && knowledge.draft.formHashes.size > 0) {
    sets.push(knowledge.draft);
  }
  return sets;
}

/**
 * The keyed hashes of every masked-value form in the texts (at most
 * MAX_BLOCKED_FORMS). Runs only once a request is blocked.
 */
function tier2Forms(
  texts: readonly string[],
  knowledge: NetKnowledge,
  ignore: ReadonlySet<string>,
  background: boolean,
  terms: boolean,
): string[] {
  const { matcher } = knowledge;
  const found = new Set<string>();
  if (!matcher) return [];
  const sets = formSets(knowledge, background, terms);
  for (const text of texts) {
    for (const compact of compactForms(text)) {
      if (scanCompact(compact, sets, matcher, found, ignore)) {
        return [...found];
      }
    }
  }
  return [...found];
}

/**
 * Looks for masked forms in one compact text. Without `collect`, stops at
 * the first; with it, gathers their hashes and stops when it is full.
 */
function scanCompact(
  compact: string,
  sets: readonly FormSet[],
  matcher: FormMatcher,
  collect: Set<string> | null,
  ignore: ReadonlySet<string>,
): boolean {
  for (const set of sets) {
    for (const [length, values] of set.rollingByLength) {
      const found = matcher.rolling.scan(compact, length, values, (start) => {
        const hash = matcher.hash(compact.slice(start, start + length));
        if (!set.formHashes.has(hash) || ignore.has(hash)) return false;
        if (collect === null) return true;
        collect.add(hash);
        return collect.size >= MAX_BLOCKED_FORMS;
      });
      if (found) return true;
    }
  }
  return false;
}

/**
 * The keyed hashes of the forms of `set` the texts carry (at most
 * MAX_BLOCKED_FORMS): the assisted live checks' leak audit, which observes
 * and never blocks (development builds).
 */
export function formsIn(
  texts: readonly string[],
  set: FormSet,
  matcher: FormMatcher,
): string[] {
  const found = new Set<string>();
  if (set.formHashes.size === 0) return [];
  for (const text of texts) {
    for (const compact of compactForms(text)) {
      if (scanCompact(compact, [set], matcher, found, EMPTY)) {
        return [...found];
      }
    }
  }
  return [...found];
}

export interface CheckedTexts {
  /** All text the request carries: URL parts, body text and JSON strings. */
  readonly all: readonly string[];
  /** The user's text of a first-party write; null for other requests. */
  readonly user: readonly string[] | null;
}

/**
 * The synchronous checks: tier 1 on the user's text, tier 2 on everything.
 * The full detector (fetch only) runs after these, in the isolated world.
 */
export function decideRequest(
  texts: CheckedTexts,
  knowledge: NetKnowledge,
  /** True for the site's message requests (sends, edits, regenerations). */
  message = false,
  /**
   * True for the site's background writes (telemetry): they are also
   * checked against the values detected in the tab's drafts, since most
   * get no full check.
   */
  background = false,
  /**
   * Form hashes the user let go as written in this request's prompt (the
   * Review panel's "send as written"), on top of the never-mask values.
   */
  released: ReadonlySet<string> = EMPTY,
  /**
   * The always-mask custom terms count (F6). Off for requests the full
   * check reads, which applies the terms on word boundaries ("Falcon" is
   * not in "Falconry"); this compact-form scan would not.
   */
  terms = true,
): NetVerdict {
  const allowed =
    released.size === 0
      ? knowledge.exempt
      : new Set([...knowledge.exempt, ...released]);
  if (texts.user && violatesTier1(texts.user, knowledge, allowed)) {
    const emails = tier1Emails(texts.user, knowledge, false, allowed);
    const { matcher } = knowledge;
    const forms = new Set<string>();
    for (const email of emails) {
      if (matcher === null || forms.size >= MAX_BLOCKED_FORMS) break;
      forms.add(matcher.hash(compactForm(email)));
    }
    return { block: true, tier: 1, emails: emails.size, forms: [...forms] };
  }
  const ignore =
    message && knowledge.messageExempt.size > 0
      ? allowed.size === 0
        ? knowledge.messageExempt
        : new Set([...knowledge.messageExempt, ...allowed])
      : allowed;
  if (violatesTier2(texts.all, knowledge, ignore, background, terms)) {
    return {
      block: true,
      tier: 2,
      forms: tier2Forms(texts.all, knowledge, ignore, background, terms),
    };
  }
  return ALLOW;
}
