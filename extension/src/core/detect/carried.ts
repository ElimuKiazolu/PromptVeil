/**
 * Carry-over (P7.4): values masked earlier in this page (in any of its
 * chats) are masked again wherever they appear, even where the detector
 * misses them. The request safety net remembers every value masked in the
 * page and blocks any request carrying one, so a value masked in one chat
 * and missed in the next would otherwise stop that send.
 *
 * Matching mirrors the net: the compact form (NFKC, lower case, letters and
 * digits of any script) over whole words, mapped back to exact offsets.
 * Scripts written without spaces (Han, kana) match anywhere.
 *
 * Single-word values (an organisation called "Union" or "Harvest") must not
 * mask ordinary words: they match only when written exactly as the value
 * was (or in capitals), when they have at least four letters, and when they
 * are not a common word of the languages in use. A value masked in the
 * chat shown now is held to that guard only (owner, P8.6: inside a chat its
 * values are masked wherever they appear). A value from another chat is
 * also kept out where it is an ordinary word ("Mark the date"), unless it
 * is a person and a person cue sits right next to it ("Call Mark tomorrow",
 * "Mark's notes"; names/person-cue.ts). Values of several words match in
 * any case and spacing.
 *
 * Single name parts are never carried over (the net does not check them).
 */
import type { CountryCode } from '../../shared/country.ts';
import type {
  Detection,
  EntitySubtype,
  EntityType,
} from '../../shared/entities.ts';
import { hasPersonCue } from './names/person-cue.ts';

/** A value masked earlier in the page. */
export interface CarriedValue {
  readonly type: EntityType;
  readonly subtype: EntitySubtype | null;
  readonly country: CountryCode | null;
  readonly real: string;
  /**
   * carriedKey(real), computed once when the value is held, so a send does
   * not compact every held value again (computed here when absent).
   */
  readonly key?: string;
  /** True when the value was masked in the chat shown now. */
  readonly here?: boolean;
}

export interface CarriedOptions {
  /** True for a common word (lower case) of the languages in use. */
  readonly isCommonWord: (word: string) => boolean;
  /**
   * True for an ordinary word (lower case), for values from other chats;
   * when absent, the common words decide for them too.
   */
  readonly isOrdinaryWord?: (word: string) => boolean;
}

/** Letters of a single-word value needed before it is carried over. */
export const MIN_SINGLE_WORD_LETTERS = 4;

const ALNUM = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/gu;
/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

interface Compact {
  readonly text: string;
  /** Per compact unit: the original start and end (exclusive). */
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

/** The text's letters and digits (NFKC, lower case) with their offsets. */
function compactOf(text: string): Compact {
  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  for (const char of text) {
    const next = index + char.length;
    const code = char.charCodeAt(0);
    if (code < 0x80) {
      // ASCII fast path: NFKC leaves it unchanged.
      if (ASCII_ALNUM.test(char)) {
        starts.push(index);
        ends.push(next);
        out += char.toLowerCase();
      }
      index = next;
      continue;
    }
    for (const unit of char.normalize('NFKC').toLowerCase()) {
      if (!ALNUM.test(unit)) continue;
      // One entry per UTF-16 unit of the compact text.
      starts.push(...Array<number>(unit.length).fill(index));
      ends.push(...Array<number>(unit.length).fill(next));
      out += unit;
    }
    index = next;
  }
  return { text: out, starts, ends };
}

const ASCII_ALNUM = /[A-Za-z0-9]/;

/** The compact form a held value is matched by (see CarriedValue.key). */
export function carriedKey(value: string): string {
  return compactOf(value).text;
}

const isWordChar = (char: string): boolean =>
  char !== '' && ALNUM.test(char) && !UNSPACED.test(char);

/** True when [start, end) of `text` does not cut through a word. */
function wholeWords(text: string, start: number, end: number): boolean {
  const before = text.charAt(start - 1);
  const first = text.charAt(start);
  const last = text.charAt(end - 1);
  const after = text.charAt(end);
  const startOk = !isWordChar(before) || UNSPACED.test(first);
  const endOk = !isWordChar(after) || UNSPACED.test(last);
  return startOk && endOk;
}

/** One word of a spaced script (single-word values have the case guard). */
export function isSingleWord(value: string): boolean {
  const trimmed = value.trim();
  return !/\s/u.test(trimmed) && !UNSPACED.test(trimmed);
}

/**
 * The single-word guard: written as masked, long enough, and not a common
 * word; a value from another chat not a common or ordinary word either,
 * unless it is a person and a person cue sits right next to it.
 */
function singleWordAllowed(
  text: string,
  start: number,
  end: number,
  value: CarriedValue,
  options: CarriedOptions,
): boolean {
  const found = text.slice(start, end);
  const real = value.real.trim();
  if (found !== real && found !== real.toUpperCase()) return false;
  if ((real.match(LETTER) ?? []).length < MIN_SINGLE_WORD_LETTERS) {
    return false;
  }
  const lower = real.toLowerCase();
  const common = options.isCommonWord(lower);
  if (value.here === true) return !common;
  if (!common && !(options.isOrdinaryWord?.(lower) ?? false)) return true;
  return value.type === 'PERSON' && hasPersonCue(text, start, end);
}

/**
 * Every occurrence of a carried value in `text`, as confirmed detections,
 * longest values first and never overlapping.
 */
export function findCarried(
  text: string,
  values: readonly CarriedValue[],
  options: CarriedOptions,
): Detection[] {
  if (values.length === 0) return [];
  const compact = compactOf(text);
  const ordered = [...values]
    .map((value) => ({ value, key: value.key ?? carriedKey(value.real) }))
    .filter((entry) => entry.key.length > 0 && compact.text.includes(entry.key))
    .sort((a, b) => b.key.length - a.key.length);
  const out: Detection[] = [];
  const overlaps = (start: number, end: number): boolean =>
    out.some((found) => start < found.end && found.start < end);
  for (const { value, key } of ordered) {
    const single = isSingleWord(value.real);
    for (
      let at = compact.text.indexOf(key);
      at !== -1;
      at = compact.text.indexOf(key, at + 1)
    ) {
      const start = compact.starts[at] ?? 0;
      const end = compact.ends[at + key.length - 1] ?? start;
      if (!wholeWords(text, start, end) || overlaps(start, end)) continue;
      const found = text.slice(start, end);
      if (single && !singleWordAllowed(text, start, end, value, options)) {
        continue;
      }
      out.push({
        type: value.type,
        subtype: value.subtype,
        country: value.country,
        start,
        end,
        value: found,
        confidence: 1,
        validated: false,
        source: 'carried',
        status: 'confirmed',
        alternatives: [],
      });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * The detections with carried values added: a carried value replaces the
 * model's spans and any "possible" or kept reading it overlaps; a rule
 * finding of the same text keeps its place (it knows the format exactly).
 */
export function mergeCarried(
  detections: readonly Detection[],
  carried: readonly Detection[],
): Detection[] {
  if (carried.length === 0) return [...detections];
  const kept = carried.filter(
    (value) =>
      !detections.some(
        (found) =>
          found.source === 'rule' &&
          found.status === 'confirmed' &&
          found.start < value.end &&
          value.start < found.end,
      ),
  );
  const rest = detections.filter(
    (found) =>
      !kept.some((value) => found.start < value.end && value.start < found.end),
  );
  return [...rest, ...kept].sort((a, b) => a.start - b.start || b.end - a.end);
}
