/**
 * The NER model's labels and what PromptVeil makes of them.
 *
 * The interim model (dslim/distilbert-NER) is trained on CoNLL-2003 and tags
 * each token B-/I- with one of four classes. PromptVeil masks only two of
 * them by type:
 * - PER → PERSON, ORG → ORG;
 * - LOC is a place name. A place on its own (a city, a region, a country) is
 *   not an address, and `keepCity` keeps cities anyway, so LOC is never masked
 *   by itself; it is returned as a location hint, and ADDRESS spans are built
 *   later from street-level evidence (a house number with a street word, or a
 *   postcode) together with the place names next to it;
 * - MISC (nationalities, events, works) is a quasi-identifier hint only.
 */
import { NER_MODEL } from '../../../shared/ner-model.ts';
import type { EntityType } from '../../../shared/entities.ts';
import type { NerKind } from '../../../shared/ner-constants.ts';
import { limitsFor } from './scripts.ts';

export type { NerKind };

const TAG_KINDS: Readonly<Record<string, NerKind>> = {
  PER: 'person',
  ORG: 'organisation',
  LOC: 'location',
  MISC: 'misc',
};

/** One model label: outside, or the beginning or inside of a span of a kind. */
export type ParsedLabel =
  | { readonly position: 'O' }
  | { readonly position: 'B' | 'I'; readonly kind: NerKind };

export class NerLabelError extends Error {
  override readonly name = 'NerLabelError';
}

/** Reads one label ("O", "B-PER", "I-LOC", …); anything else is an error. */
export function parseLabel(label: string): ParsedLabel {
  if (label === 'O') return { position: 'O' };
  const match = /^([BI])-([A-Z]+)$/.exec(label);
  const kind = match?.[2] === undefined ? undefined : TAG_KINDS[match[2]];
  if (!match || kind === undefined) {
    throw new NerLabelError('unknown NER label');
  }
  return { position: match[1] === 'B' ? 'B' : 'I', kind };
}

/**
 * The model's label list (index = output column), checked once at load: a
 * model with other labels must not be used, since its spans would be read
 * wrongly.
 */
export function parseLabels(labels: readonly string[]): ParsedLabel[] {
  if (labels.length === 0) throw new NerLabelError('no NER labels');
  const parsed = labels.map(parseLabel);
  if (!parsed.some((label) => label.position === 'O')) {
    throw new NerLabelError('NER labels have no outside label');
  }
  return parsed;
}

/** The entity type a kind is masked as; null for hints that are never masked. */
export function entityTypeOf(kind: NerKind): EntityType | null {
  switch (kind) {
    case 'person':
      return 'PERSON';
    case 'organisation':
      return 'ORG';
    case 'location':
    case 'misc':
      return null;
  }
}

/**
 * TR-N6: spans scoring at least this are masked; below, down to
 * NER_POSSIBLE_FROM, they are "possible" (Review, P9). Each shipped model's
 * own values, calibrated on the validation sets by scripts/calibrate-ner.ts
 * (ml/calibration/results.md; src/shared/ner-model.ts).
 */
export const NER_CONFIDENCE_THRESHOLD = NER_MODEL.threshold;

/** Spans scoring below this are dropped (not even "possible"). */
export const NER_POSSIBLE_FROM = NER_MODEL.possibleFrom;

/**
 * What the shipped model's calibrated limits make of a span scoring `score`
 * with text `value` (its script's own limits, when the model has them).
 */
export function nerStatus(
  score: number,
  value = '',
): 'confirmed' | 'possible' | null {
  const limits = limitsFor(NER_MODEL, value, NER_CONFIDENCE_THRESHOLD);
  if (score >= limits.threshold) return 'confirmed';
  return score >= limits.possibleFrom ? 'possible' : null;
}
