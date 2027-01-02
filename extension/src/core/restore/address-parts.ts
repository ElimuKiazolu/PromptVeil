/**
 * Parts of an ADDRESS stand-in that restore on their own (P13 finding:
 * replies shorten and reformat addresses: "Broken boiler at 51 Wheatley
 * Lane" in a subject line, "96 Belgrave Way, Norwich, ME0 1PW" with a comma
 * the prompt did not have, a letter's address split over lines).
 *
 * An address stand-in keeps the real address's lines and separators and
 * replaces pieces in place (surrogate/address.ts), so its lines pair with
 * the real address's lines by position. For each pair that differs:
 * - the whole line ("51 Wheatley Lane" for "60 Kestrel Lane");
 * - the words that differ between the words both share at its start and
 *   end ("O05 9QE" for "S11 1AB" in "Sheffield O05 9QE", the city kept);
 * - the street without its house number ("Wheatley Lane").
 * A part counts only when it is specific enough to be the stand-in's own:
 * two words or more, or one holding a digit, and at least four letters or
 * digits; a single ordinary word ("Church") never restores by itself.
 */

/** Lines as the address engine splits them: at commas and line breaks. */
const SEPARATOR = /\s*(?:,|\r?\n)\s*/u;
const HOUSE_NUMBER = /^\d+[\p{L}]?$/u;
const MIN_COMPACT = 4;

export interface AddressPart {
  readonly standIn: string;
  readonly real: string;
}

const compactLength = (text: string): number =>
  text.replace(/[^\p{L}\p{N}]/gu, '').length;

function specific(text: string): boolean {
  if (compactLength(text) < MIN_COMPACT) return false;
  const words = text.split(/\s+/u).filter((word) => word !== '');
  return words.length >= 2 || /\p{N}/u.test(text);
}

const linesOf = (address: string): string[] =>
  address
    .split(SEPARATOR)
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** The stand-in's parts and the real parts they stand for, longest first. */
export function addressParts(standIn: string, real: string): AddressPart[] {
  const shown = linesOf(standIn);
  const actual = linesOf(real);
  if (shown.length !== actual.length) return [];
  const out = new Map<string, AddressPart>();
  const add = (part: string, realPart: string): void => {
    if (part === realPart || !specific(part)) return;
    if (part.toLowerCase() === standIn.trim().toLowerCase()) return;
    out.set(part.toLowerCase(), { standIn: part, real: realPart });
  };
  shown.forEach((line, i) => {
    const realLine = actual[i] ?? '';
    if (line === realLine) return;
    add(line, realLine);
    const words = line.split(/\s+/u);
    const realWords = realLine.split(/\s+/u);
    let start = 0;
    while (
      start < words.length &&
      start < realWords.length &&
      words[start] === realWords[start]
    ) {
      start += 1;
    }
    let end = 0;
    while (
      end < words.length - start &&
      end < realWords.length - start &&
      words[words.length - 1 - end] === realWords[realWords.length - 1 - end]
    ) {
      end += 1;
    }
    if (start > 0 || end > 0) {
      add(
        words.slice(start, words.length - end).join(' '),
        realWords.slice(start, realWords.length - end).join(' '),
      );
    }
    if (
      words.length > 1 &&
      realWords.length > 1 &&
      HOUSE_NUMBER.test(words[0] ?? '') &&
      HOUSE_NUMBER.test(realWords[0] ?? '')
    ) {
      add(words.slice(1).join(' '), realWords.slice(1).join(' '));
    }
  });
  return [...out.values()].sort((a, b) => b.standIn.length - a.standIn.length);
}
