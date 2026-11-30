/**
 * The units NER runs on and caches by: the sentences of a text (see
 * sentences.ts), without surrounding whitespace. The model was trained on
 * single sentences (CoNLL-2003), so a sentence on its own is what it reads
 * best, and an edit changes only the sentences it touches.
 *
 * A unit without a letter cannot hold a name and is left out.
 */
import { sentenceBoundaries } from './sentences.ts';

export interface NerUnit {
  /** Offsets of the unit in the text. */
  readonly start: number;
  readonly end: number;
  /** The text between them (the cache key). */
  readonly text: string;
}

const LETTER = /\p{L}/u;

export function nerUnits(text: string): NerUnit[] {
  const cuts = [0, ...sentenceBoundaries(text), text.length];
  const units: NerUnit[] = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    let start = cuts[i] ?? 0;
    let end = cuts[i + 1] ?? text.length;
    while (start < end && /\s/u.test(text.charAt(start))) start += 1;
    while (end > start && /\s/u.test(text.charAt(end - 1))) end -= 1;
    if (end === start) continue;
    const unit = text.slice(start, end);
    if (LETTER.test(unit)) units.push({ start, end, text: unit });
  }
  return units;
}
