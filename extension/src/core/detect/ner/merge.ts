/**
 * Rules and NER together (TR §3, TR-N5, TR-N6):
 * 1. rule findings come first: an NER span overlapping any of them is
 *    dropped (rules win for structured types);
 * 2. ADDRESS from street-level evidence plus the model's place names
 *    (address/assemble.ts); a name inside an address is part of it;
 * 3. PERSON and ORG from the model: confirmed at or above the threshold,
 *    "possible" below it down to NER_POSSIBLE_FROM (not masked until Review,
 *    P9), dropped below that;
 * 4. well-known public names are marked kept (public-names.ts).
 * A name or organisation that is only a label word of the rules ("NI",
 * "CPF", "IBAN", "Union") is dropped when it is used as a label: next to a
 * value the rules found (within the widest rule context window) or inside a
 * longer context phrase ("NI number"). The model reads such capitals as an
 * organisation there, and masking the label would only garble the prompt.
 * Elsewhere ("I work at Union, a charity") it is a name like any other.
 * Place names (LOC) and MISC are hints only and never become detections.
 */
import type { Detection, EntityType } from '../../../shared/entities.ts';
import { assembleAddresses } from '../address/assemble.ts';
import { markPublicNames, type PublicNames } from '../public-names.ts';
import { entityTypeOf, NER_POSSIBLE_FROM } from './labels.ts';
import type { NerSpan } from './run.ts';

export interface NerMergeOptions {
  /** TR-N6: spans scoring at least this are confirmed. */
  readonly threshold: number;
  /** The types detected (settings). */
  readonly entityTypes: ReadonlySet<EntityType>;
  /** The public-name list; null keeps no name as public. */
  readonly publicNames: PublicNames | null;
  /** The rules' context words (lower case): labels where used as labels. */
  readonly labels?: RuleLabels;
}

/** The rules' context words: whole phrases and their single words. */
export interface RuleLabels {
  /** Every phrase and every word of a phrase, lower case. */
  readonly words: ReadonlySet<string>;
  /** Phrases of two words or more, lower case, single spaces. */
  readonly phrases: readonly string[];
}

/** Characters around a label within which a rule value makes it a label. */
const LABEL_BEFORE = 48;
const LABEL_AFTER = 24;

const normalised = (value: string): string =>
  value.toLowerCase().replace(/[\s_-]+/gu, ' ');

/**
 * True when the label word at [start, end) is used as a label: a rule value
 * close after it (or close before it), or a longer phrase around it.
 */
function usedAsLabel(
  text: string,
  start: number,
  end: number,
  form: string,
  rules: readonly Detection[],
  labels: RuleLabels,
): boolean {
  if (
    rules.some(
      (rule) =>
        (rule.start >= end && rule.start - end <= LABEL_BEFORE) ||
        (start >= rule.end && start - rule.end <= LABEL_AFTER),
    )
  ) {
    return true;
  }
  const before = normalised(text.slice(Math.max(0, start - 40), start));
  const after = normalised(text.slice(end, end + 40));
  return labels.phrases.some((phrase) => {
    const words = phrase.split(' ');
    return words.some((word, k) => {
      if (word !== form) return false;
      const head = words.slice(0, k).join(' ');
      const tail = words.slice(k + 1).join(' ');
      const headOk =
        head === '' ||
        new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(head)} ?$`, 'u').test(
          before,
        );
      const tailOk =
        tail === '' ||
        new RegExp(`^ ?${escapeRegExp(tail)}(?:$|[^\\p{L}\\p{N}])`, 'u').test(
          after,
        );
      return headOk && tailOk;
    });
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

const labelForm = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[\s_-]+/gu, ' ')
    .replace(/[.:]+$/u, '')
    .trim();

const overlaps = (a: Detection, start: number, end: number): boolean =>
  a.start < end && start < a.end;

export function mergeNer(
  text: string,
  rules: readonly Detection[],
  spans: readonly NerSpan[],
  options: NerMergeOptions,
): Detection[] {
  const addresses = options.entityTypes.has('ADDRESS')
    ? assembleAddresses(text, {
        places: spans.filter((span) => span.kind === 'location'),
        rules,
      })
    : [];
  const taken = [...rules, ...addresses];
  const names: Detection[] = [];
  for (const span of spans) {
    const type = entityTypeOf(span.kind);
    if (type === null || !options.entityTypes.has(type)) continue;
    // Too unsure to show even as "possible".
    if (span.score < Math.min(NER_POSSIBLE_FROM, options.threshold)) continue;
    if (taken.some((found) => overlaps(found, span.start, span.end))) continue;
    const form = labelForm(text.slice(span.start, span.end));
    if (
      options.labels?.words.has(form) === true &&
      usedAsLabel(text, span.start, span.end, form, rules, options.labels)
    ) {
      continue;
    }
    names.push({
      type,
      subtype: null,
      country: null,
      start: span.start,
      end: span.end,
      value: text.slice(span.start, span.end),
      confidence: span.score,
      validated: false,
      source: 'ner',
      status: span.score >= options.threshold ? 'confirmed' : 'possible',
      alternatives: [],
    });
  }
  const marked =
    options.publicNames === null
      ? names
      : markPublicNames(text, names, rules, options.publicNames);
  return [...rules, ...addresses, ...marked].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );
}
