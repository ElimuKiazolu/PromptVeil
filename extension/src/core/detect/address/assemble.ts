/**
 * ADDRESS detection (P7.2): an address needs street-level evidence; a place
 * name on its own is never an address (a city is kept anyway, keepCity).
 *
 * Evidence, on one line:
 * - a house number next to a street: "12 Baker Street", "221B Baker St",
 *   "12 rue de la Paix" (number, then a street type written before the
 *   name), "Via Roma 10", "Calle Mayor, 5", "Rua Augusta, 123" (street type
 *   and name, then the number), "Musterstraße 12", "Kerkstraat 12" (street
 *   type written onto the name); a unit before it ("Flat 3, …") is part of
 *   the address;
 * - or a postcode in a distinctive format (GB, CA, NL, PL, BR with its
 *   hyphen) right after a place name the model tagged ("London NW1 6XE").
 *
 * From the street the address extends to the right over place names (NER
 * LOC spans), postcodes, country names and state codes separated by commas
 * or spaces, through capitalised words between them ("Marylebone"), and on
 * to following lines made only of such parts ("12 Baker Street↵London NW1
 * 6XE"). It stops at anything else, at a sentence end, and before any value
 * the rules found (a phone number after the address stays a phone number).
 *
 * Confirmed: a street type from the core list below, or a street followed
 * by a place name, postcode or country. A street type found only in the
 * longer word lists (some are ordinary words: Course, Common, Club) without
 * such support is "possible" (not masked until Review, P9).
 */
import type { CountryCode } from '../../../shared/country.ts';
import type { Detection } from '../../../shared/entities.ts';
import {
  COUNTRY_NAMES,
  FORMATS,
  STREET_TYPES,
  UNIT_WORDS,
} from '../../addresses/vocabulary.ts';
import {
  STREET_TYPES_AFTER,
  STREET_TYPES_BEFORE,
  STREET_TYPES_GLUED,
} from '../../addresses/street-words.generated.ts';

/** A span of a place name the model found (offsets in the text). */
export interface PlaceSpan {
  readonly start: number;
  readonly end: number;
}

/** Street types after the name that are evidence on their own. */
const CORE_AFTER = new Set([
  'street',
  'st',
  'st.',
  'road',
  'rd',
  'rd.',
  'avenue',
  'ave',
  'ave.',
  'lane',
  'ln',
  'ln.',
  'drive',
  'dr',
  'dr.',
  'boulevard',
  'blvd',
  'blvd.',
  'way',
  'close',
  'court',
  'ct',
  'crescent',
  'place',
  'pl',
  'square',
  'sq',
  'terrace',
  'gardens',
  'grove',
  'parade',
  'highway',
  'hwy',
  'parkway',
  'pkwy',
  'mews',
  'row',
  'marg',
  'nagar',
  'caddesi',
  'sokak',
  'bulvarı',
]);

/** Street types before the name that are evidence on their own. */
const CORE_BEFORE = new Set([
  'rue',
  'avenue',
  'boulevard',
  'allée',
  'impasse',
  'place',
  'quai',
  'chemin',
  'via',
  'viale',
  'piazza',
  'corso',
  'strada',
  'calle',
  'avenida',
  'paseo',
  'plaza',
  'camino',
  'carretera',
  'rua',
  'travessa',
  'praça',
  'alameda',
  'estrada',
  'rodovia',
  'ul.',
  'al.',
  'jl.',
  'jln.',
]);

/** Street types written onto the name that are evidence on their own. */
const CORE_GLUED = [
  'straße',
  'strasse',
  'str.',
  'gasse',
  'platz',
  'allee',
  'weg',
  'straat',
  'laan',
  'gracht',
  'plein',
  'gatan',
  'vägen',
  'gränd',
];

const AFTER = new Set([...STREET_TYPES_AFTER, ...STREET_TYPES]);
const BEFORE = new Set(STREET_TYPES_BEFORE);
const GLUED = [...new Set([...STREET_TYPES_GLUED, ...CORE_GLUED])];

/** Lower-case words inside a street name ("rue de la Paix", "Avenida do Sol"). */
const PARTICLES = new Set([
  'de',
  'del',
  'della',
  'di',
  'da',
  'do',
  'dos',
  'das',
  'du',
  'des',
  'la',
  'le',
  'les',
  'van',
  'von',
  'der',
  'den',
  'of',
  'the',
  'y',
  'e',
]);

/** Postcode formats specific enough to stand for an address next to a place. */
const DISTINCTIVE_POSTCODES: readonly RegExp[] = [
  /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/gu,
  /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/gu,
  /\b\d{4} ?[A-Z]{2}\b/gu,
  /\b\d{2}-\d{3}\b/gu,
  /\b\d{5}-\d{3}\b/gu,
];

const HOUSE_NUMBER = /^\d{1,5}[A-Za-z]?(?:[-–/]\d{1,5}[A-Za-z]?)?$/u;
const ORDINAL = /^\d{1,3}(?:st|nd|rd|th)$/iu;
const CAPITALISED = /^[\p{Lu}][\p{L}\p{M}'’.-]*$/u;
const STATE_CODE = /^[A-Z]{2}$/u;
const TOKEN = /[\p{L}\p{N}]+(?:[‘’'.\-–/][\p{L}\p{N}]+)*\.?/gu;
/** Text allowed between the parts of an address. */
const GAP = /^[\s,]*$/u;
const LINE_GAP = /^[ \t,]*$/u;

interface Token {
  readonly text: string;
  readonly lower: string;
  readonly start: number;
  readonly end: number;
  /** Lower case without a final full stop ("France." → "france"). */
  readonly bare: string;
  /** End without a final full stop (a sentence end after a postcode). */
  readonly bareEnd: number;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

function tokensOf(text: string, from: number, to: number): Token[] {
  const out: Token[] = [];
  for (const match of text.slice(from, to).matchAll(TOKEN)) {
    const start = from + match.index;
    const lower = match[0].toLowerCase();
    const dotted = lower.endsWith('.');
    out.push({
      text: match[0],
      lower,
      start,
      end: start + match[0].length,
      bare: dotted ? lower.slice(0, -1) : lower,
      bareEnd: start + match[0].length - (dotted ? 1 : 0),
    });
  }
  return out;
}

const isNameWord = (token: Token): boolean =>
  CAPITALISED.test(token.text) || ORDINAL.test(token.text);

/** A word after the name ("Street"), with or without its full stop. */
function afterType(token: Token): 'core' | 'listed' | null {
  const bare = token.lower.replace(/\.$/u, '');
  if (CORE_AFTER.has(token.lower) || CORE_AFTER.has(bare)) return 'core';
  if (AFTER.has(token.lower) || AFTER.has(bare)) return 'listed';
  return null;
}

function beforeType(token: Token): 'core' | 'listed' | null {
  if (CORE_BEFORE.has(token.lower)) return 'core';
  if (BEFORE.has(token.lower)) return 'listed';
  return null;
}

function gluedType(token: Token): 'core' | 'listed' | null {
  if (!CAPITALISED.test(token.text)) return null;
  for (const suffix of GLUED) {
    if (
      token.lower.length >= suffix.length + 3 &&
      token.lower.endsWith(suffix)
    ) {
      return CORE_GLUED.includes(suffix) ? 'core' : 'listed';
    }
  }
  return null;
}

interface Street {
  readonly start: number;
  readonly end: number;
  readonly core: boolean;
}

/** Name words from `from` on (1–5, at least one capitalised); index past them. */
function nameWords(
  tokens: readonly Token[],
  from: number,
  text: string,
): number {
  let index = from;
  let names = 0;
  while (index < tokens.length && index - from < 5) {
    const token = tokens[index];
    const previous = tokens[index - 1];
    if (token === undefined) break;
    if (previous !== undefined && index > from) {
      const gap = text.slice(previous.end, token.start);
      if (!/^\s+$/u.test(gap)) break;
    }
    if (isNameWord(token)) names += 1;
    else if (!PARTICLES.has(token.lower)) break;
    index += 1;
  }
  return names > 0 ? index : from;
}

/** The street that has its house number at tokens[i], if any. */
function streetAt(
  tokens: readonly Token[],
  i: number,
  text: string,
): Street | null {
  const number = tokens[i];
  if (number === undefined || !HOUSE_NUMBER.test(number.text)) return null;
  const next = tokens[i + 1];
  // Number first: "12 rue de la Paix".
  if (next !== undefined) {
    const before = beforeType(next);
    if (before !== null) {
      const end = nameWords(tokens, i + 2, text);
      const last = tokens[end - 1];
      if (end > i + 2 && last !== undefined) {
        return {
          start: number.start,
          end: last.bareEnd,
          core: before === 'core',
        };
      }
    }
  }
  // Number first: "12 Baker Street", "350 5th Avenue NW".
  let k = i + 1;
  while (k < tokens.length && k - i <= 5) {
    const token = tokens[k];
    if (token === undefined) break;
    const type = k > i + 1 ? afterType(token) : null;
    if (type !== null) {
      // "St." keeps its full stop; a sentence's full stop is not the street's.
      let end =
        AFTER.has(token.lower) || CORE_AFTER.has(token.lower)
          ? token.end
          : token.bareEnd;
      const direction = tokens[k + 1];
      if (
        direction !== undefined &&
        /^(?:[NSEW]|NE|NW|SE|SW)$/u.test(direction.text)
      ) {
        end = direction.bareEnd;
      }
      return { start: number.start, end, core: type === 'core' };
    }
    if (!isNameWord(token)) break;
    k += 1;
  }
  // Number after: "Musterstraße 12".
  const previous = tokens[i - 1];
  if (
    previous !== undefined &&
    /^[\s,]+$/u.test(text.slice(previous.end, number.start))
  ) {
    const glued = gluedType(previous);
    if (glued !== null) {
      return {
        start: previous.start,
        end: number.bareEnd,
        core: glued === 'core',
      };
    }
    // Number after: "Via Roma 10", "Calle Mayor, 5".
    for (let p = i - 2; p >= Math.max(0, i - 6); p -= 1) {
      const type = tokens[p];
      if (type === undefined) break;
      const before = beforeType(type);
      if (before === null) continue;
      if (nameWords(tokens, p + 1, text) === i) {
        return {
          start: type.start,
          end: number.bareEnd,
          core: before === 'core',
        };
      }
      break;
    }
  }
  return null;
}

/** A unit before the street ("Flat 3, ", "Apt 4B "), its start if present. */
function unitStart(
  tokens: readonly Token[],
  i: number,
  text: string,
): number | null {
  const id = tokens[i - 1];
  const word = tokens[i - 2];
  if (id === undefined || word === undefined) return null;
  const street = tokens[i];
  if (street === undefined) return null;
  if (!/^[\s,]+$/u.test(text.slice(id.end, street.start))) return null;
  if (!UNIT_WORDS.test(word.lower.replace(/\.$/u, ''))) return null;
  if (!/^[\p{L}\p{N}-]{1,6}$/u.test(id.text)) return null;
  return word.start;
}

/** Postcode ranges of every known format, in the line. */
function postcodeRanges(text: string, from: number, to: number): Range[] {
  const line = text.slice(from, to);
  const out: Range[] = [];
  for (const format of Object.values(FORMATS)) {
    for (const match of line.matchAll(
      new RegExp(format.postcode.source, format.postcode.flags),
    )) {
      out.push({
        start: from + match.index,
        end: from + match.index + match[0].length,
      });
    }
  }
  return out;
}

/** Country-name ranges in the line (up to four words). */
function countryRanges(
  tokens: readonly Token[],
): { range: Range; country: CountryCode }[] {
  const out: { range: Range; country: CountryCode }[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    for (let n = 4; n >= 1; n -= 1) {
      const first = tokens[i];
      const last = tokens[i + n - 1];
      if (first === undefined || last === undefined) continue;
      const words = tokens
        .slice(i, i + n)
        .map((token, k) => (k === n - 1 ? token.bare : token.lower))
        .join(' ');
      const country = COUNTRY_NAMES.get(words);
      // "us" only in capitals (the pronoun otherwise).
      if (country !== undefined && !(words === 'us' && first.text !== 'US')) {
        out.push({ range: { start: first.start, end: last.bareEnd }, country });
        break;
      }
    }
  }
  return out;
}

const inside = (ranges: readonly Range[], token: Token): Range | undefined =>
  ranges.find(
    (range) => token.start >= range.start && token.bareEnd <= range.end,
  );

interface Walk {
  /** End of the last part that is evidence; null when none was found. */
  readonly end: number | null;
  /** Index of the first token not taken (all tokens taken: tokens.length). */
  readonly stoppedAt: number;
  readonly country: CountryCode | null;
}

interface LineContext {
  readonly text: string;
  readonly tokens: readonly Token[];
  readonly evidence: readonly Range[];
  readonly countries: readonly { range: Range; country: CountryCode }[];
  readonly blocked: readonly Range[];
}

/**
 * Takes address parts from token `from` on, starting at `cursor` (end of what
 * is already taken): evidence (place, postcode, country, state code before a
 * postcode) and capitalised words between them, separated only by spaces and
 * commas.
 */
function walk(context: LineContext, from: number, cursor: number): Walk {
  const { text, tokens, evidence, countries, blocked } = context;
  let end: number | null = null;
  let country: CountryCode | null = null;
  let last = cursor;
  let index = from;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;
    if (!GAP.test(text.slice(last, token.start))) break;
    if (
      blocked.some(
        (range) => token.end > range.start && token.start < range.end,
      )
    ) {
      break;
    }
    const range = inside(evidence, token);
    const named = countries.find(
      (entry) =>
        token.start >= entry.range.start && token.bareEnd <= entry.range.end,
    );
    const next = tokens[index + 1];
    const stateCode =
      STATE_CODE.test(token.text) &&
      next !== undefined &&
      inside(evidence, next) !== undefined;
    if (range !== undefined || named !== undefined || stateCode) {
      const stop = Math.max(
        range?.end ?? token.bareEnd,
        named?.range.end ?? token.bareEnd,
      );
      end = stop;
      if (named !== undefined) country = named.country;
      // Every token inside the part is taken.
      while (
        index < tokens.length &&
        (tokens[index]?.bareEnd ?? Infinity) <= stop
      ) {
        index += 1;
      }
      last = stop;
      continue;
    }
    if (isNameWord(token) && token.text !== 'I') {
      last = token.end;
      index += 1;
      continue;
    }
    break;
  }
  return { end, stoppedAt: index, country };
}

function lineBounds(text: string): Range[] {
  const out: Range[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charAt(i) === '\n') {
      out.push({ start, end: i });
      start = i + 1;
    }
  }
  return out;
}

export interface AddressOptions {
  /** Place names the model found. */
  readonly places: readonly PlaceSpan[];
  /** Values the rules found: an address never runs into one. */
  readonly rules: readonly Detection[];
}

export function assembleAddresses(
  text: string,
  { places, rules }: AddressOptions,
): Detection[] {
  const lines = lineBounds(text);
  const blocked: Range[] = rules.map((rule) => ({
    start: rule.start,
    end: rule.end,
  }));
  const contextOf = (line: Range): LineContext => {
    const tokens = tokensOf(text, line.start, line.end);
    const postcodes = postcodeRanges(text, line.start, line.end);
    const placeRanges = places.filter(
      (place) => place.start >= line.start && place.end <= line.end,
    );
    return {
      text,
      tokens,
      evidence: [...placeRanges, ...postcodes],
      countries: countryRanges(tokens),
      blocked,
    };
  };
  const contexts = lines.map(contextOf);
  const out: Detection[] = [];
  let taken = 0;

  const emit = (
    start: number,
    end: number,
    confirmed: boolean,
    country: CountryCode | null,
    fromModel: boolean,
  ): void => {
    out.push({
      type: 'ADDRESS',
      subtype: null,
      country,
      start,
      end,
      value: text.slice(start, end),
      confidence: confirmed ? 0.9 : 0.5,
      validated: confirmed,
      source: fromModel ? 'ner' : 'rule',
      status: confirmed ? 'confirmed' : 'possible',
      alternatives: [],
    });
    taken = end;
  };

  /** Extends an address from `end` on line `l` (and the lines after it). */
  const extend = (
    l: number,
    tokenIndex: number,
    end: number,
  ): {
    end: number;
    evidence: boolean;
    country: CountryCode | null;
    fromModel: boolean;
  } => {
    const context = contexts[l];
    if (context === undefined)
      return { end, evidence: false, country: null, fromModel: false };
    let country: CountryCode | null = null;
    let evidence = false;
    let fromModel = false;
    const first = walk(context, tokenIndex, end);
    let reach = end;
    if (first.end !== null) {
      reach = first.end;
      evidence = true;
      country = first.country;
      fromModel ||= places.some(
        (place) => place.start >= end && place.end <= reach,
      );
    }
    // Following lines made only of address parts.
    let line = l;
    for (let more = 0; more < 3; more += 1) {
      const current = lines[line];
      if (current === undefined) break;
      if (!LINE_GAP.test(text.slice(reach, current.end))) break;
      const nextContext = contexts[line + 1];
      const nextLine = lines[line + 1];
      if (nextContext === undefined || nextLine === undefined) break;
      const step = walk(nextContext, 0, nextLine.start);
      const stepEnd = step.end;
      if (stepEnd === null || step.stoppedAt < nextContext.tokens.length) break;
      if (
        !LINE_GAP.test(text.slice(stepEnd, nextLine.end).replace(/\.$/u, ''))
      ) {
        break;
      }
      fromModel ||= places.some(
        (place) => place.start >= nextLine.start && place.end <= stepEnd,
      );
      reach = stepEnd;
      evidence = true;
      country = step.country ?? country;
      line += 1;
    }
    return { end: reach, evidence, country, fromModel };
  };

  for (const [l, context] of contexts.entries()) {
    const { tokens } = context;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined || token.start < taken) continue;
      const street = streetAt(tokens, i, text);
      if (street === null) continue;
      if (
        blocked.some(
          (range) => street.end > range.start && street.start < range.end,
        )
      ) {
        continue;
      }
      const firstIndex = tokens.findIndex((t) => t.start === street.start);
      const start = unitStart(tokens, firstIndex, text) ?? street.start;
      const after = tokens.findIndex((t) => t.start >= street.end);
      const reach = extend(l, after === -1 ? tokens.length : after, street.end);
      emit(
        start,
        reach.end,
        street.core || reach.evidence,
        reach.country,
        reach.fromModel,
      );
      i = tokens.findIndex((t) => t.start >= reach.end) - 1;
      if (i < -1) break;
    }
    // A distinctive postcode right after a place name: "London NW1 6XE".
    const line = lines[l];
    if (line === undefined) continue;
    const segment = text.slice(line.start, line.end);
    for (const pattern of DISTINCTIVE_POSTCODES) {
      for (const match of segment.matchAll(pattern)) {
        const start = line.start + match.index;
        const end = start + match[0].length;
        if (
          start < taken ||
          out.some((found) => start < found.end && end > found.start)
        )
          continue;
        if (blocked.some((range) => end > range.start && start < range.end))
          continue;
        const place = places
          .filter(
            (candidate) =>
              candidate.end <= start && candidate.start >= line.start,
          )
          .sort((a, b) => b.end - a.end)[0];
        if (place === undefined || !GAP.test(text.slice(place.end, start)))
          continue;
        const after = context.tokens.findIndex((t) => t.start >= end);
        const reach = extend(
          l,
          after === -1 ? context.tokens.length : after,
          end,
        );
        emit(place.start, reach.end, true, reach.country, true);
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
