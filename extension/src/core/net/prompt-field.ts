/**
 * The self-identifying prompt field of a message request (owner, P8.3).
 *
 * A message request may carry many strings beside the prompt (Gemini's
 * executeGraphqlStream: botguard tokens, IDs, settings; claude.ai's tool
 * definitions). Only the prompt gets
 * the full check (the detector with NER) and tier 1; the other strings get
 * tier 2 only, so machine strings are never read by NER or the generic
 * detectors.
 *
 * The prompt identifies itself: its keyed hash equals the hash of a text
 * this tab sent (the main composer, an edit box, a send passed through
 * unchanged). The field holding the text sent last teaches the page the
 * prompt's path ("learned"). Every request then has checked:
 * - every string matching a text the tab sent (also earlier ones, e.g. a
 *   regenerate, or the tab's own turns in the history);
 * - every string at the learned path, matched or not, so a new prompt the
 *   tab did not handle is never hidden behind an earlier one that matches;
 * - every string under the configured paths (confirmed live).
 * If none of these exists (a send the tab did not handle before any match,
 * e.g. right after a refresh), the longest string with a space and a
 * letter is checked.
 */
import { isSamePath, isUnderPath } from './form-body.ts';
import { unescapeText } from './unescape.ts';

/**
 * Prefix of a prompt's key, so it can never equal the compact form of a
 * masked value (letters and digits only) under the same keyed hash.
 */
const PROMPT_KEY_PREFIX = '\u0001prompt\u0001';

/** The text a prompt's keyed hash is computed from. */
export function promptKey(text: string): string {
  const plain = unescapeText(text).text.replace(/\s+/gu, ' ').trim();
  return `${PROMPT_KEY_PREFIX}${plain}`;
}

/** A string of the request and where it is (e.g. "f.req:1.1"). */
export interface PromptCandidate {
  readonly path: string;
  readonly text: string;
}

/**
 * How the prompt field was found: a text the tab sent, the learned path,
 * the configured paths, the longest text, or nothing to check.
 */
export type PromptFieldBy =
  'match' | 'learned' | 'configured' | 'longest' | 'none';

export interface PromptSelection {
  readonly fields: readonly PromptCandidate[];
  readonly by: PromptFieldBy;
  /**
   * The path reported for the request: the field holding the text sent
   * last, else the first chosen field; null with none.
   */
  readonly path: string | null;
  /** The field holding the text the tab sent last (teaches the path). */
  readonly latest: string | null;
}

export interface PromptHints {
  /** True for a text this tab sent (compared by keyed hash). */
  readonly isPrompt: (text: string) => boolean;
  /** True for the text this tab sent last. */
  readonly isLatest: (text: string) => boolean;
  /** The path learned from the text sent last, if any. */
  readonly learned: string | null;
  /** Paths confirmed for the site (e.g. GEMINI_PROMPT_FIELDS). */
  readonly configured: readonly string[] | null;
}

/**
 * Every string of a JSON value with its dotted path ("prompt",
 * "attachments.0.extracted_content"); object keys are not strings of it.
 */
export function jsonStringFields(value: unknown): PromptCandidate[] {
  const out: PromptCandidate[] = [];
  const stack: { readonly path: string; readonly value: unknown }[] = [
    { path: '', value },
  ];
  const join = (path: string, key: string): string =>
    path === '' ? key : `${path}.${key}`;
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const current = item.value;
    const at = item.path;
    if (typeof current === 'string') {
      out.push({ path: at, text: current });
    } else if (Array.isArray(current)) {
      const children = current as unknown[];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        stack.push({
          path: join(at, index.toString()),
          value: children[index],
        });
      }
    } else if (typeof current === 'object' && current !== null) {
      const entries = Object.entries(current as Record<string, unknown>);
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry !== undefined) {
          stack.push({ path: join(at, entry[0]), value: entry[1] });
        }
      }
    }
  }
  return out;
}

const NATURAL = /\s/u;
const LETTER = /\p{L}/u;

/** The candidates the full check reads, and how they were found. */
export function selectPromptFields(
  candidates: readonly PromptCandidate[],
  hints: PromptHints,
): PromptSelection {
  const texts = candidates.filter((field) => field.text.trim().length > 0);
  const { learned, configured } = hints;
  const matched = texts.filter((field) => hints.isPrompt(field.text));
  const atLearned =
    learned === null
      ? []
      : texts.filter((field) => isSamePath(field.path, learned));
  const underConfigured =
    configured === null
      ? []
      : texts.filter((field) =>
          configured.some((path) => isUnderPath(field.path, path)),
        );
  const fields = texts.filter(
    (field) =>
      matched.includes(field) ||
      atLearned.includes(field) ||
      underConfigured.includes(field),
  );
  const latest =
    matched.find((field) => hints.isLatest(field.text))?.path ?? null;
  if (fields.length > 0) {
    const by: PromptFieldBy =
      matched.length > 0
        ? 'match'
        : atLearned.length > 0
          ? 'learned'
          : 'configured';
    return { fields, by, path: latest ?? fields[0]?.path ?? null, latest };
  }
  let longest: PromptCandidate | null = null;
  for (const field of texts) {
    if (!NATURAL.test(field.text) || !LETTER.test(field.text)) continue;
    if (longest === null || field.text.length > longest.text.length) {
      longest = field;
    }
  }
  return longest === null
    ? { fields: [], by: 'none', path: null, latest: null }
    : { fields: [longest], by: 'longest', path: longest.path, latest: null };
}
