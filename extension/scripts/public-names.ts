/**
 * The list of well-known public names (core/detect/public-names.ts), built
 * in two steps:
 *
 * 1. extract (`npm run opendata:public-names`): the QLever query results in
 *    opendata/raw/wikidata-public/ (English labels and aliases with
 *    sitelink counts) become opendata/public-names/public-names.json:
 *    [name, sitelinks, label (1) or alias (0)], each name once with its
 *    highest count, sorted. Kept: names with a letter and no brackets, at
 *    most 6 words (organisations 8); people without digits and by their
 *    label only (their aliases are mostly spellings and transliterations);
 *    organisations' aliases when they are acronyms ("NHS") or, for
 *    organisations with ORG_ALIAS_SITELINKS, up to three words.
 * 2. generate (`npm run generate:public-names`): the extracted names become
 *    public/lists/public-names.json, the shipped list of normalised names.
 *    People need at least PERSON_SITELINKS; a "common-looking" name, whose
 *    words are all known to the stand-in name lists (a given name, then a
 *    family name, or one word that is either), needs COMMON_NAME_SITELINKS,
 *    so a private person sharing an ordinary name with someone notable is
 *    less often left unmasked. Organisations need ORG_SITELINKS; well-known
 *    ones also count without their legal form ("Apple Inc." → "apple").
 *
 * `node scripts/measure-public-names.ts` measures how often fictional names
 * from the stand-in lists would be kept as public.
 */
import {
  publicNameKey,
  PUBLIC_NAMES_VERSION,
  type PublicNameList,
} from '../src/core/detect/public-names.ts';

export const PERSON_SITELINKS = 40;
export const COMMON_NAME_SITELINKS = 100;
export const ORG_SITELINKS = 20;

/** [name as written, highest sitelink count, 1 for a label / 0 for an alias]. */
export type ExtractedName = [string, number, 0 | 1];

export interface ExtractedPublicNames {
  version: 1;
  people: ExtractedName[];
  organisations: ExtractedName[];
}

/** A TSV literal "…"@en, unescaped (SPARQL TSV escapes). */
function literal(value: string): string | null {
  const match = /^"(.*)"@en$/su.exec(value);
  if (match === null) return null;
  return (match[1] ?? '').replace(/\\(.)/gu, (_, char: string) =>
    char === 't' ? '\t' : char === 'n' ? '\n' : char === 'r' ? '\r' : char,
  );
}

const words = (name: string): number => name.trim().split(/\s+/u).length;

/** An acronym alias: "NHS", "IBM", "AT&T" (2–8 capitals, digits, & . -). */
const ACRONYM = /^(?=(?:.*\p{Lu}){2})[\p{Lu}\d&.-]{2,8}$/u;

/** Organisations at least this notable keep their short aliases too. */
export const ORG_ALIAS_SITELINKS = 40;

function keepName(
  name: string,
  isLabel: boolean,
  kind: 'people' | 'organisations',
  count: number,
): boolean {
  if (!/\p{L}/u.test(name) || /[()[\]{}]/u.test(name)) return false;
  if (kind === 'people' && /\d/u.test(name)) return false;
  if (words(name) > (kind === 'people' ? 6 : 8)) return false;
  if (publicNameKey(name).length < 2) return false;
  if (isLabel) return true;
  // People's aliases are mostly spellings and transliterations of the
  // label; organisations keep their acronyms and, when well known, short
  // aliases ("Google LLC" → "Google").
  if (kind === 'people') return false;
  return (
    ACRONYM.test(name) ||
    (count >= ORG_ALIAS_SITELINKS && words(name) <= 3 && /\p{Lu}/u.test(name))
  );
}

const byName = (a: ExtractedName, b: ExtractedName): number =>
  a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;

/** Rows of one query result: ?item ?n ?alias ?name. */
export function extractRows(
  tsv: string,
  kind: 'people' | 'organisations',
): ExtractedName[] {
  const best = new Map<string, ExtractedName>();
  const lines = tsv.split('\n');
  if (!(lines[0] ?? '').startsWith('?item')) {
    throw new Error('unexpected query result header');
  }
  for (const line of lines.slice(1)) {
    if (line.trim() === '') continue;
    const [, n, alias, raw] = line.split('\t');
    const name = literal(raw ?? '');
    const count = Number(/^"?(\d+)/u.exec(n ?? '')?.[1] ?? NaN);
    if (name === null || !Number.isInteger(count)) {
      throw new Error(`unreadable query row: ${line.slice(0, 80)}`);
    }
    const isLabel = (alias ?? '').startsWith('0') || alias === '"0"';
    if (!keepName(name, isLabel, kind, count)) continue;
    const previous = best.get(name);
    if (
      previous === undefined ||
      count > previous[1] ||
      (count === previous[1] && isLabel)
    ) {
      best.set(name, [name, count, isLabel ? 1 : 0]);
    }
  }
  return [...best.values()].sort(byName);
}

/** Given and family names known to the stand-in lists (name index groups). */
export interface KnownNames {
  readonly given: ReadonlySet<string>;
  readonly family: ReadonlySet<string>;
}

export function knownNamesFrom(index: {
  groups: Record<string, string>;
}): KnownNames {
  const given = new Set<string>();
  const family = new Set<string>();
  for (const [masks, names] of Object.entries(index.groups)) {
    const [female, male, neutral, familyMask] = masks.split(',').map(Number);
    for (const name of names.split('|')) {
      const key = publicNameKey(name);
      if ((female ?? 0) + (male ?? 0) + (neutral ?? 0) > 0) given.add(key);
      if ((familyMask ?? 0) > 0) family.add(key);
    }
  }
  return { given, family };
}

/**
 * A name made only of names the stand-in lists know (given name first,
 * family name last, any known name between), or one word that is either.
 */
export function isCommonName(key: string, known: KnownNames): boolean {
  const parts = key.split(' ');
  const first = parts[0] ?? '';
  const last = parts[parts.length - 1] ?? '';
  if (parts.length === 1)
    return known.given.has(first) || known.family.has(first);
  const isKnown = (part: string): boolean =>
    known.given.has(part) || known.family.has(part);
  return (
    known.given.has(first) &&
    known.family.has(last) &&
    parts.slice(1, -1).every(isKnown)
  );
}

/** A legal form at the end of an organisation's name (normalised). */
const LEGAL_FORM =
  / (?:inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|company|gmbh|ag|sa|s a|nv|n v|bv|b v|se|spa|s p a|pty ltd|pte ltd|oyj|asa|ab)$/u;

export interface BuildStats {
  people: number;
  organisations: number;
  /** People names left out by the common-name rule. */
  commonDropped: number;
}

export function buildPublicNameList(
  extracted: ExtractedPublicNames,
  known: KnownNames,
  { strict = true }: { strict?: boolean } = {},
): { list: PublicNameList; stats: BuildStats } {
  const people = new Set<string>();
  let commonDropped = 0;
  for (const [name, count] of extracted.people) {
    if (count < PERSON_SITELINKS) continue;
    const key = publicNameKey(name);
    if (strict && count < COMMON_NAME_SITELINKS && isCommonName(key, known)) {
      commonDropped += 1;
      continue;
    }
    people.add(key);
  }
  const organisations = new Set<string>();
  for (const [name, count] of extracted.organisations) {
    if (count < ORG_SITELINKS) continue;
    const key = publicNameKey(name);
    organisations.add(key);
    // "Apple Inc." is written "Apple" too: well-known organisations also
    // count without their legal form.
    const bare = key.replace(LEGAL_FORM, '');
    if (count >= ORG_ALIAS_SITELINKS && bare !== key && bare.length >= 2) {
      organisations.add(bare);
    }
  }
  const sorted = (set: Set<string>): string[] =>
    [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    list: {
      version: PUBLIC_NAMES_VERSION,
      people: sorted(people),
      organisations: sorted(organisations),
    },
    stats: {
      people: people.size,
      organisations: organisations.size,
      commonDropped,
    },
  };
}
