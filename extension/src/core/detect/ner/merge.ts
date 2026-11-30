/**
 * Rules and NER together (TR §3, TR-N5, TR-N6):
 * 1. rule findings come first: an NER span overlapping any of them is
 *    dropped (rules win for structured types);
 * 2. ADDRESS from street-level evidence plus the model's place names
 *    (address/assemble.ts); a name inside an address is part of it;
 * 3. PERSON and ORG from the model: confirmed at or above the threshold,
 *    "possible" below it (not masked until Review, P9);
 * 4. well-known public names are marked kept (public-names.ts).
 * A name or organisation that is only a label of a value the rules know
 * ("NI" in "NI number", "CPF", "IBAN") is dropped: the model reads such
 * capitals as an organisation, and masking the label would only garble the
 * prompt.
 * Place names (LOC) and MISC are hints only and never become detections.
 */
import type { Detection, EntityType } from '../../../shared/entities.ts';
import { assembleAddresses } from '../address/assemble.ts';
import { markPublicNames, type PublicNames } from '../public-names.ts';
import { entityTypeOf } from './labels.ts';
import type { NerSpan } from './run.ts';

export interface NerMergeOptions {
  /** TR-N6: spans scoring at least this are confirmed. */
  readonly threshold: number;
  /** The types detected (settings). */
  readonly entityTypes: ReadonlySet<EntityType>;
  /** The public-name list; null keeps no name as public. */
  readonly publicNames: PublicNames | null;
  /** The rules' context words (lower case): labels, never names. */
  readonly labels?: ReadonlySet<string>;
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
    if (taken.some((found) => overlaps(found, span.start, span.end))) continue;
    if (options.labels?.has(labelForm(text.slice(span.start, span.end)))) {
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
