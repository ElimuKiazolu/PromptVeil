import type {
  BoundaryRule,
  LeakNote,
  Replacement,
  RestoreMatcher,
  StandInMapping,
} from './types.ts';
import { createVariantFinder, originOf } from './variants.ts';

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const EMAIL_BEFORE = /[\p{L}\p{N}._%+-]/u;
const EMAIL_AFTER = /[\p{L}\p{N}_@-]/u;
const ALNUM = /[\p{L}\p{N}]/u;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Offsets where one element's text ends and another's begins (see
 * RestoreMatcher.find): a boundary between words even when letters touch.
 */
type Edges = ReadonlySet<number> | undefined;

function isDelimited(
  text: string,
  start: number,
  end: number,
  rule: BoundaryRule,
  edges?: Edges,
): boolean {
  const before = edges?.has(start) === true ? '' : text.charAt(start - 1);
  const after = edges?.has(end) === true ? '' : text.charAt(end);
  // A joined name sits between other parts of a file name or ID
  // ("shania_heller_notes"): only letters and digits glue onto it.
  if (rule === 'joined') {
    return !ALNUM.test(before) && !ALNUM.test(after);
  }
  if (rule !== 'email') {
    return !WORD_CHAR.test(before) && !WORD_CHAR.test(after);
  }
  if (EMAIL_BEFORE.test(before) || EMAIL_AFTER.test(after)) return false;
  // A dot followed by more domain characters continues the address.
  return !(
    after === '.' &&
    edges?.has(end + 1) !== true &&
    ALNUM.test(text.charAt(end + 1))
  );
}

const isCapitals = (text: string): boolean =>
  text === text.toUpperCase() && text !== text.toLowerCase();

/**
 * A name part counts only as written or in capitals; an exact-case value
 * only as written.
 */
function caseFits(shown: string, mapping: StandInMapping): boolean {
  if (mapping.boundary === 'exact') return shown === mapping.standIn;
  // A derived name is capitalised or in capitals, as names are in prose;
  // in lower case it is an ordinary word (hale, park).
  if (mapping.boundary === 'derived') {
    const shape = caseShape(shown);
    return shape === 'capital' || shape === 'upper';
  }
  if (mapping.boundary === 'joined') {
    return joinedCases(shown, mapping) !== null;
  }
  return (
    mapping.boundary !== 'name' ||
    shown === mapping.standIn ||
    (isCapitals(shown) && shown === mapping.standIn.toUpperCase())
  );
}

/**
 * How each part of a joined name is written ('lower', 'upper' or 'as' the
 * stand-in's part), or null when a part is written otherwise.
 */
function joinedCases(
  shown: string,
  mapping: StandInMapping,
): ('lower' | 'upper' | 'as')[] | null {
  const name = mapping.joined;
  if (name === undefined) return null;
  const out: ('lower' | 'upper' | 'as')[] = [];
  let at = 0;
  for (const [index, part] of name.standIn.entries()) {
    if (index > 0) at += name.joiner.length;
    const piece = shown.slice(at, at + part.length);
    at += part.length;
    if (piece === part) out.push('as');
    else if (piece === part.toLowerCase()) out.push('lower');
    else if (piece === part.toUpperCase()) out.push('upper');
    else return null;
  }
  return out;
}

/** How a derived name is written: lower case, capitalised or capitals. */
function caseShape(shown: string): 'lower' | 'capital' | 'upper' | null {
  if (shown === shown.toLowerCase()) return 'lower';
  if (isCapitals(shown)) return 'upper';
  const first = shown.charAt(0);
  const rest = shown.slice(1);
  return first !== first.toLowerCase() && rest === rest.toLowerCase()
    ? 'capital'
    : null;
}

/**
 * An address or a name part shown in capitals comes back in capitals; a
 * whole name (or a joined one) in lower case or capitals in the same case.
 */
function realAsShown(shown: string, mapping: StandInMapping): string {
  if (mapping.boundary === 'joined' && mapping.joined !== undefined) {
    const cases = joinedCases(shown, mapping) ?? [];
    const { joiner } = mapping.joined;
    return mapping.joined.real
      .map((part, index) => {
        switch (cases[index]) {
          case 'lower':
            return part.toLowerCase();
          case 'upper':
            return part.toUpperCase();
          default:
            return part;
        }
      })
      .join(joiner);
  }
  if (mapping.boundary === 'word' && mapping.entity === 'PERSON') {
    if (isCapitals(shown)) return mapping.real.toUpperCase();
    if (shown === shown.toLowerCase() && shown !== shown.toUpperCase()) {
      return mapping.real.toLowerCase();
    }
    return mapping.real;
  }
  if (mapping.boundary === 'word' || mapping.boundary === 'exact') {
    return mapping.real;
  }
  if (mapping.boundary === 'derived') {
    const real = mapping.real.toLowerCase();
    switch (caseShape(shown)) {
      case 'upper':
        return real.toUpperCase();
      case 'capital':
        return real.charAt(0).toUpperCase() + real.slice(1);
      default:
        return real;
    }
  }
  return isCapitals(shown) ? mapping.real.toUpperCase() : mapping.real;
}

const EMPTY_MATCHER: RestoreMatcher = {
  find: () => [],
  countOccurrences: () => 0,
  explainLeaks: () => [],
};

/**
 * Builds a case-insensitive matcher for stand-ins as they were shown.
 * Matching is a single regular-expression scan, so its cost grows with the
 * text length, not with the number of stand-ins checked one by one.
 */
function createExactMatcher(
  mappings: Iterable<StandInMapping>,
): RestoreMatcher {
  const byKey = new Map<string, StandInMapping>();
  for (const mapping of mappings) {
    if (mapping.standIn === '') continue;
    byKey.set(mapping.standIn.toLowerCase(), mapping);
  }
  if (byKey.size === 0) return EMPTY_MATCHER;

  // Longest first, so a stand-in that extends another wins at the same start.
  const ordered = [...byKey.values()].sort(
    (a, b) => b.standIn.length - a.standIn.length,
  );
  const source = ordered.map((m) => escapeRegExp(m.standIn)).join('|');

  /** A mapping that matches at `index` and is properly delimited. */
  const matchAt = (
    text: string,
    index: number,
    found: string,
    edges: Edges,
  ): StandInMapping | undefined => {
    const first = byKey.get(found.toLowerCase());
    if (
      first &&
      isDelimited(text, index, index + found.length, first.boundary, edges) &&
      caseFits(found, first)
    ) {
      return first;
    }
    // The longest candidate was not delimited; try shorter ones here.
    for (const mapping of ordered) {
      const length = mapping.standIn.length;
      if (length >= found.length) continue;
      const slice = text.slice(index, index + length);
      if (
        slice.toLowerCase() === mapping.standIn.toLowerCase() &&
        isDelimited(text, index, index + length, mapping.boundary, edges) &&
        caseFits(slice, mapping)
      ) {
        return mapping;
      }
    }
    return undefined;
  };

  return {
    find(text, edges) {
      const pattern = new RegExp(source, 'giu');
      const out: Replacement[] = [];
      for (
        let match = pattern.exec(text);
        match !== null;
        match = pattern.exec(text)
      ) {
        const mapping = matchAt(text, match.index, match[0], edges);
        if (mapping) {
          const end = match.index + mapping.standIn.length;
          const shown = text.slice(match.index, end);
          out.push({
            start: match.index,
            end,
            standIn: shown,
            real: realAsShown(shown, mapping),
            ...originOf(mapping),
          });
          pattern.lastIndex = end;
        } else {
          pattern.lastIndex = match.index + 1;
        }
      }
      return out;
    },

    countOccurrences(text) {
      const pattern = new RegExp(source, 'giu');
      let count = 0;
      for (
        let match = pattern.exec(text);
        match !== null;
        match = pattern.exec(text)
      ) {
        count += 1;
      }
      return count;
    },

    explainLeaks(text, edges) {
      const pattern = new RegExp(source, 'giu');
      const out: LeakNote[] = [];
      for (
        let match = pattern.exec(text);
        match !== null;
        match = pattern.exec(text)
      ) {
        const mapping = byKey.get(match[0].toLowerCase());
        if (mapping === undefined) continue;
        const start = match.index;
        const end = start + match[0].length;
        const why = !isDelimited(text, start, end, mapping.boundary, edges)
          ? 'glued'
          : !caseFits(match[0], mapping)
            ? 'case'
            : 'overlap';
        out.push({
          start,
          end,
          boundary: mapping.boundary,
          entity: mapping.entity ?? null,
          why,
        });
      }
      return out;
    },
  };
}

/**
 * Builds the matcher for a conversation's stand-ins: as shown (any case),
 * and for stand-ins with variants (see variants.ts) in their other forms.
 * Where matches overlap, the earliest wins, then the longest; a match of a
 * stand-in's variants wins over the same span as shown, since it carries
 * the reply's layout.
 */
export function createRestoreMatcher(
  mappings: Iterable<StandInMapping>,
): RestoreMatcher {
  const all = [...mappings].filter((mapping) => mapping.standIn !== '');
  const exact = createExactMatcher(all);
  // Name parts are often ordinary words too; the whole names they come
  // from are counted.
  const plain = createExactMatcher(
    all.filter(
      (mapping) =>
        mapping.variants === undefined &&
        mapping.boundary !== 'name' &&
        mapping.boundary !== 'derived',
    ),
  );
  const variants = createVariantFinder(all);
  if (all.length === 0) return EMPTY_MATCHER;

  const matcher: RestoreMatcher = {
    find(text, edges) {
      const shown = variants.find(text).map((match): Replacement => ({
        ...match,
        standIn: text.slice(match.start, match.end),
      }));
      // Stable sort: variant matches stay ahead of equal exact ones.
      const candidates = [...shown, ...exact.find(text, edges)].sort(
        (a, b) => a.start - b.start || b.end - a.end,
      );
      const chosen: Replacement[] = [];
      let end = 0;
      for (const candidate of candidates) {
        if (candidate.start < end) continue;
        chosen.push(candidate);
        end = candidate.end;
      }
      const lastFour = variants
        .findLastFour(text, chosen)
        .map((match): Replacement => ({
          ...match,
          standIn: text.slice(match.start, match.end),
        }));
      if (lastFour.length === 0) return chosen;
      return [...chosen, ...lastFour].sort((a, b) => a.start - b.start);
    },

    countOccurrences(text) {
      return plain.countOccurrences(text) + variants.count(text);
    },

    explainLeaks(text, edges) {
      const restored = matcher.find(text, edges);
      return plain
        .explainLeaks(text, edges)
        .filter(
          (note) =>
            !restored.some((r) => r.start === note.start && r.end === note.end),
        );
    },
  };
  return matcher;
}
