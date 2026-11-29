/**
 * Sentence boundaries for NER windows. Windows are packed from whole
 * sentences so the model sees names with their own sentence around them and
 * the same sentence always lands in the same window text (later cached).
 *
 * A boundary is placed:
 * - after ., !, ? or … (with any closing quotes or brackets) followed by
 *   whitespace, unless the word before the full stop is a known abbreviation
 *   ("Dr.", "Ltd.", "e.g.") or a single capital initial ("J.");
 * - after 。！？ (no space needed);
 * - at every line break.
 * Boundaries are character offsets in the text, always at a position where
 * whitespace starts or after a CJK full stop, so a boundary never falls
 * inside a token.
 */

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'mx',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'mt',
  'ave',
  'rd',
  'co',
  'corp',
  'inc',
  'ltd',
  'plc',
  'llc',
  'no',
  'nos',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'cf',
  'approx',
  'dept',
  'univ',
  'gen',
  'col',
  'lt',
  'sgt',
  'capt',
  'rev',
  'hon',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
]);

const CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '»']);
const ENDERS = new Set(['.', '!', '?', '…']);
const CJK_ENDERS = new Set(['。', '！', '？']);

function isWhitespace(char: string): boolean {
  return /\s/u.test(char);
}

/** The word ending at `end` (exclusive), lower-cased, letters and inner dots. */
function wordBefore(text: string, end: number): string {
  let start = end;
  while (start > 0 && /[\p{L}.]/u.test(text.charAt(start - 1))) start -= 1;
  return text.slice(start, end).toLowerCase();
}

function isAbbreviation(text: string, dot: number): boolean {
  const word = wordBefore(text, dot);
  if (word === '') return false;
  if (ABBREVIATIONS.has(word)) return true;
  // A single initial: "J." (but not a lone lower-case word ending a sentence).
  const raw = text.slice(dot - word.length, dot);
  return /^\p{Lu}$/u.test(raw);
}

/**
 * Sorted boundary offsets strictly inside the text (0 and text.length are
 * implied).
 */
export function sentenceBoundaries(text: string): number[] {
  const out: number[] = [];
  const push = (at: number): void => {
    if (at > 0 && at < text.length && out[out.length - 1] !== at) out.push(at);
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (char === '\n') {
      push(i);
      continue;
    }
    if (CJK_ENDERS.has(char)) {
      push(i + 1);
      continue;
    }
    if (!ENDERS.has(char)) continue;
    let end = i + 1;
    while (
      end < text.length &&
      (ENDERS.has(text.charAt(end)) || CLOSERS.has(text.charAt(end)))
    ) {
      end += 1;
    }
    if (end < text.length && !isWhitespace(text.charAt(end))) continue;
    if (char === '.' && end === i + 1 && isAbbreviation(text, i)) continue;
    push(end);
    i = end - 1;
  }
  return out;
}
