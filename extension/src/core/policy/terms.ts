/**
 * Custom terms (F6) found in text: the user's always- and never-mask terms
 * (project code names, client names, internal domains, product names),
 * matched as whole words: no letter or digit right before or after, with
 * the case ignored ('word') or exactly as written ('case'). Longest terms
 * first; occurrences never overlap.
 */
import type { Detection } from '../../shared/entities.ts';
import type { ValuePolicy } from './types.ts';

export interface TermHit {
  readonly start: number;
  readonly end: number;
  readonly term: ValuePolicy;
}

const isWordChar = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/** Every occurrence of the terms in `text`, left to right. */
export function findTerms(
  text: string,
  terms: readonly ValuePolicy[],
): TermHit[] {
  const sorted = [...terms]
    .filter((term) => term.value.trim() !== '')
    .sort((a, b) => b.value.length - a.value.length);
  const lower = text.toLowerCase();
  const hits: TermHit[] = [];
  const taken = (start: number, end: number): boolean =>
    hits.some((hit) => hit.start < end && start < hit.end);
  for (const term of sorted) {
    const needle =
      term.match === 'case' ? term.value : term.value.toLowerCase();
    const haystack = term.match === 'case' ? text : lower;
    // Lower-casing keeps lengths for the scripts the terms use; a term
    // whose lower case changes its length is matched as written only.
    if (haystack.length !== text.length) continue;
    let from = 0;
    for (;;) {
      const start = haystack.indexOf(needle, from);
      if (start === -1) break;
      const end = start + needle.length;
      from = start + 1;
      if (isWordChar(text[start - 1]) || isWordChar(text[end])) continue;
      if (taken(start, end)) continue;
      hits.push({ start, end, term });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

/**
 * `detections` with the always terms found in `text` added (confirmed,
 * source 'custom'; a term wins over any detection it overlaps) and every
 * detection inside a never term's occurrence removed.
 */
export function withTerms(
  text: string,
  detections: readonly Detection[],
  always: readonly ValuePolicy[],
  never: readonly ValuePolicy[],
): Detection[] {
  const neverHits = findTerms(text, never);
  const alwaysHits = findTerms(text, always).filter(
    (hit) => !neverHits.some((n) => n.start < hit.end && hit.start < n.end),
  );
  const kept = detections.filter(
    (d) =>
      !neverHits.some((n) => n.start <= d.start && d.end <= n.end) &&
      !alwaysHits.some((a) => a.start < d.end && d.start < a.end),
  );
  const added: Detection[] = alwaysHits.map((hit) => ({
    type: hit.term.type,
    subtype: hit.term.subtype,
    country: null,
    start: hit.start,
    end: hit.end,
    value: text.slice(hit.start, hit.end),
    confidence: 1,
    validated: false,
    source: 'custom',
    status: 'confirmed',
    alternatives: [],
  }));
  return [...kept, ...added].sort((a, b) => a.start - b.start);
}
