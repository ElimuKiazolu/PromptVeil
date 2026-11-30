/**
 * Well-known public people and organisations (P7.2): masking "Elon Musk" or
 * "Google" makes answers about them useless, so names on a bundled list
 * (Wikidata, CC0: people and organisations above a notability threshold,
 * see scripts/public-names.ts) are left as written, unless:
 * - the text says the person is private: "my", "our" or a relationship
 *   word before the name ("my colleague …", "patient …"), a letter greeting
 *   or sign-off ("Dear …", "Regards,↵…"), or contact details or an ID in
 *   the same sentence (any confirmed rule finding);
 * - the name was masked earlier in the conversation (decided by the
 *   pipeline: a masked value is always masked again, or the request safety
 *   net would stop the request that carries it);
 * - the user switched it off (settings.keepPublicNames).
 * Every occurrence of a name in one text is treated alike: if one is
 * private, all are masked.
 *
 * A single word ("Musk") is kept only when a kept public name with that word
 * occurs in the same text.
 *
 * Kept names are marked `kept: 'public-name'` and never masked; the Review
 * panel (P9) shows them with a way to mask them.
 */
import type { Detection } from '../../shared/entities.ts';
import { TITLES } from '../names/titles.ts';
import { sentenceBoundaries } from './ner/sentences.ts';
import type { Checkpoint } from './schedule.ts';

export const PUBLIC_NAMES_VERSION = 1;

/** The bundled list (public/lists/public-names.json). */
export interface PublicNameList {
  readonly version: typeof PUBLIC_NAMES_VERSION;
  /** Normalised names (publicNameKey), sorted. */
  readonly people: readonly string[];
  readonly organisations: readonly string[];
}

export interface PublicNames {
  isPublic(type: 'PERSON' | 'ORG', value: string): boolean;
}

export class PublicNameListError extends Error {
  override readonly name = 'PublicNameListError';
}

/**
 * How names are compared: no accents, lower case, no titles, curly
 * apostrophes straightened, full stops and commas removed, spaces collapsed
 * ("Dr. Martin Luther King, Jr." → "martin luther king jr").
 */
export function publicNameKey(value: string): string {
  const plain = value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’‘`]/gu, "'")
    .replace(/[.,]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return plain.replace(TITLES, '').trim();
}

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === 'string')
  );
}

export function parsePublicNameList(value: unknown): PublicNameList {
  if (
    typeof value !== 'object' ||
    value === null ||
    Reflect.get(value, 'version') !== PUBLIC_NAMES_VERSION
  ) {
    throw new PublicNameListError('unsupported public-name list');
  }
  const people: unknown = Reflect.get(value, 'people');
  const organisations: unknown = Reflect.get(value, 'organisations');
  if (!isStringList(people) || !isStringList(organisations)) {
    throw new PublicNameListError('malformed public-name list');
  }
  return { version: PUBLIC_NAMES_VERSION, people, organisations };
}

/**
 * The lookup sets, built in steps (about 50,000 names: one step would be a
 * long task on the page's main thread on the target laptop).
 */
export async function createPublicNames(
  list: PublicNameList,
  checkpoint?: Checkpoint,
): Promise<PublicNames> {
  const people = new Set<string>();
  const organisations = new Set<string>();
  for (const [names, set] of [
    [list.people, people],
    [list.organisations, organisations],
  ] as const) {
    for (const name of names) {
      const waiting = checkpoint?.();
      if (waiting !== undefined) await waiting;
      set.add(name);
    }
  }
  return {
    isPublic: (type, value) =>
      (type === 'PERSON' ? people : organisations).has(publicNameKey(value)),
  };
}

/** Words for a relationship to the writer or a private role. */
const RELATIONS =
  'colleagues?|co-?workers?|friends?|boss|manager|clients?|customers?|patients?|sons?|daughters?|mum|mom|mother|dad|father|parents?|brothers?|sisters?|siblings?|wife|husband|spouse|partner|boyfriend|girlfriend|uncle|aunt|cousins?|nephew|niece|grandma|grandmother|grandpa|grandfather|grandson|granddaughter|neighbou?rs?|tenants?|landlord|landlady|employee|employer|staff|classmates?|roommates?|flatmates?|fianc[eé]e?|students?|pupils?|teacher|tutor|therapist|doctor|gp|nurse|lawyer|accountant|carer|caregiver|ex|kid|child|children|baby|candidate|applicant|interviewee|member';

/** "my", "our" up to three words before the name, or a relation word right before it. */
const POSSESSED = new RegExp(
  `(?:\\b(?:my|our)\\s+(?:[\\p{L}'-]+\\s+){0,3}|\\b(?:${RELATIONS})\\b[\\s,:-]*(?:(?:named|called)\\s+)?)$`,
  'iu',
);

/** A greeting at the start of a line: "Dear Ms ", "Hi ", "Hello ". */
const GREETING =
  /(?:^|\n)[^\S\n]*(?:dear|hi|hello|hey)[^\S\n]+(?:(?:mr|mrs|ms|miss|mx|dr|prof)\.?[^\S\n]+)?$/iu;

/** A sign-off line right before: "Regards,↵", "Thanks,↵". */
const SIGN_OFF =
  /(?:regards|thanks|thank you|cheers|sincerely|best|yours|love|warmly)[,!.]?[^\S\n]*\n[^\S\n]*$/iu;

/** Characters before a name that the context checks read. */
const LOOK_BEHIND = 60;

/** The sentence around [start, end), cut as NER cuts sentences. */
function sentenceAround(
  text: string,
  start: number,
  end: number,
): [number, number] {
  let from = 0;
  let to = text.length;
  for (const cut of sentenceBoundaries(text)) {
    if (cut <= start) {
      from = cut;
    } else if (cut >= end) {
      to = cut;
      break;
    }
  }
  return [from, to];
}

/** True when the text marks the person or organisation at [start, end) as private. */
export function hasPrivateContext(
  text: string,
  detection: Pick<Detection, 'start' | 'end' | 'type'>,
  rules: readonly Detection[],
): boolean {
  const before = text.slice(
    Math.max(0, detection.start - LOOK_BEHIND),
    detection.start,
  );
  if (POSSESSED.test(before)) return true;
  if (
    detection.type === 'PERSON' &&
    (GREETING.test(before) || SIGN_OFF.test(before))
  ) {
    return true;
  }
  const [from, to] = sentenceAround(text, detection.start, detection.end);
  return rules.some(
    (rule) =>
      rule.status === 'confirmed' && rule.start >= from && rule.end <= to,
  );
}

/**
 * Marks the PERSON and ORG detections that stay as written: on the list,
 * confirmed, no occurrence of the same name private, and single words only
 * as part of a kept name in the same text.
 */
export function markPublicNames(
  text: string,
  detections: readonly Detection[],
  rules: readonly Detection[],
  names: PublicNames,
): Detection[] {
  const candidates = detections.filter(
    (found) =>
      (found.type === 'PERSON' || found.type === 'ORG') &&
      found.status === 'confirmed',
  );
  const keyOf = (found: Detection): string =>
    `${found.type}\u0000${publicNameKey(found.value)}`;
  const privateKeys = new Set<string>();
  for (const found of candidates) {
    if (hasPrivateContext(text, found, rules)) privateKeys.add(keyOf(found));
  }
  const listed = (found: Detection): boolean =>
    (found.type === 'PERSON' || found.type === 'ORG') &&
    names.isPublic(found.type, found.value) &&
    !privateKeys.has(keyOf(found));
  /** Words of the kept multi-word person names. */
  const keptWords = new Set<string>();
  for (const found of candidates) {
    if (found.type !== 'PERSON' || !listed(found)) continue;
    const words = publicNameKey(found.value).split(' ');
    if (words.length > 1) for (const word of words) keptWords.add(word);
  }
  return detections.map((found) => {
    if (!candidates.includes(found)) return found;
    if (privateKeys.has(keyOf(found))) return found;
    const key = publicNameKey(found.value);
    const kept =
      listed(found) ||
      (found.type === 'PERSON' && !key.includes(' ') && keptWords.has(key));
    return kept ? { ...found, kept: 'public-name' } : found;
  });
}
