/**
 * Finding the user's concepts in a prompt (FB-1.4), one sentence at a time
 * (the NER units: core/detect/ner/units.ts):
 * 1. keywords: a sentence with one of a concept's keywords (or a variant,
 *    keywords.ts) is about it;
 * 2. meaning: a sentence whose embedding is close enough to one of the
 *    concept's anchors (its description and example sentences, embedded by
 *    the same model) is about it. Closeness is the cosine of the two
 *    L2-normalised embeddings; the threshold is calibrated on a labelled
 *    validation set (scripts/calibrate-concepts.ts).
 *
 * A sentence about several concepts takes the strongest action (block over
 * mask over warn), then the closest concept. Sentences of fewer than
 * MIN_MEANING_WORDS words are matched by keywords only: a greeting or a
 * one-word reply says too little for its embedding to mean much.
 */
import type { Detection } from '../../shared/entities.ts';
import type { NerUnit } from '../detect/ner/units.ts';
import { createKeywordMatcher, type KeywordMatcher } from './keywords.ts';
import { strongerAction, type Concept, type ConceptAction } from './types.ts';

export const MIN_MEANING_WORDS = 3;
/** Sentences longer than this are matched by keywords only. */
export const MAX_UNIT_CHARS = 2000;

/** A concept ready to match: its keyword matcher and anchor embeddings. */
export interface ConceptIndex {
  readonly concept: Concept;
  readonly keywords: KeywordMatcher;
  readonly anchors: readonly Float32Array[];
}

/** The texts a concept is compared with by meaning. */
export function anchorTexts(concept: Concept): string[] {
  return [
    ...(concept.description === '' ? [] : [concept.description]),
    ...concept.examples,
  ];
}

export function indexConcept(
  concept: Concept,
  anchors: readonly Float32Array[],
): ConceptIndex {
  return {
    concept,
    keywords: createKeywordMatcher(concept.keywords),
    anchors,
  };
}

export interface ConceptHit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly concept: Concept;
  readonly action: ConceptAction;
  readonly by: 'keyword' | 'meaning';
  /** 1 for a keyword; the cosine for a match by meaning. */
  readonly score: number;
}

/** Dot product: the cosine of two L2-normalised vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new RangeError('vector sizes differ');
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

/** The closest anchor's cosine (−1 without anchors). */
export function meaningScore(
  vector: Float32Array,
  anchors: readonly Float32Array[],
): number {
  let best = -1;
  for (const anchor of anchors) best = Math.max(best, cosine(vector, anchor));
  return best;
}

export function wordCount(text: string): number {
  return text.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** True when a unit is compared by meaning (embedded at all). */
export function isMeaningUnit(text: string): boolean {
  return text.length <= MAX_UNIT_CHARS && wordCount(text) >= MIN_MEANING_WORDS;
}

/**
 * One hit per unit about a concept. `vectors[i]` is unit i's embedding, or
 * null when it was not embedded (isMeaningUnit false).
 */
export function matchUnits(
  units: readonly NerUnit[],
  vectors: readonly (Float32Array | null)[],
  concepts: readonly ConceptIndex[],
  threshold: number,
): ConceptHit[] {
  if (vectors.length !== units.length)
    throw new RangeError('one vector per unit expected');
  const hits: ConceptHit[] = [];
  for (const [i, unit] of units.entries()) {
    const vector = vectors[i] ?? null;
    let best: ConceptHit | null = null;
    for (const index of concepts) {
      let by: ConceptHit['by'] | null = null;
      let score = 0;
      if (index.keywords.find(unit.text) !== null) {
        by = 'keyword';
        score = 1;
      } else if (vector !== null && index.anchors.length > 0) {
        const meaning = meaningScore(vector, index.anchors);
        if (meaning >= threshold) {
          by = 'meaning';
          score = meaning;
        }
      }
      if (by === null) continue;
      const hit: ConceptHit = {
        start: unit.start,
        end: unit.end,
        text: unit.text,
        concept: index.concept,
        action: index.concept.action,
        by,
        score,
      };
      if (
        best === null ||
        (strongerAction(hit.action, best.action) === hit.action &&
          (hit.action !== best.action || hit.score > best.score))
      ) {
        best = hit;
      }
    }
    if (best !== null) hits.push(best);
  }
  return hits;
}

/**
 * The hits that become detections: mask hits confirmed, warn hits
 * "possible" (the Review panel opens for them). Block hits stop the send
 * and are not detections.
 */
export function conceptDetections(hits: readonly ConceptHit[]): Detection[] {
  return hits
    .filter((hit) => hit.action !== 'block')
    .map((hit) => ({
      type: 'CONCEPT',
      subtype: null,
      country: null,
      start: hit.start,
      end: hit.end,
      value: hit.text,
      confidence: Math.max(0, Math.min(1, hit.score)),
      validated: false,
      source: 'concept',
      status: hit.action === 'mask' ? 'confirmed' : 'possible',
      alternatives: [],
      concept: hit.concept.id,
    }));
}

/** The next stand-in of a concept's phrase: attempt 0 is the phrase itself. */
export function conceptStandIn(phrase: string, attempt: number): string {
  if (attempt === 0) return phrase;
  const number = (attempt + 1).toString();
  return phrase.endsWith(']')
    ? `${phrase.slice(0, -1)} ${number}]`
    : `${phrase} ${number}`;
}
