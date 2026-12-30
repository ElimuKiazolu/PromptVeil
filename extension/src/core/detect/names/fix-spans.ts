/**
 * Two repairs of the model's name spans (P8.4, owner-approved):
 *
 * D. A person read as an organisation ("Imogen Thackeray, who works at …"
 *    tagged ORG, or only "Thackeray" tagged ORG): an ORG span of the model,
 *    grown over the given names right before it (as C grows a person), that
 *    is then two or three capitalised words whose first word is a given
 *    name of the index and not an ordinary word, and whose last word is a
 *    family name of the index or a word no list knows (a rare surname),
 *    with no legal form or organisation word, no "&", not in the public
 *    organisation list and not in capitals, becomes PERSON. "Morgan
 *    Stanley" and "Johnson & Johnson" stay organisations (public list,
 *    "&").
 * E. A lone first name read as an organisation ("Ask Imogen about it",
 *    "Ask Hope about it" tagged ORG, P8.5, owner): an ORG span of the model
 *    that is (after D's growth) one capitalised word, a given name of the
 *    index (ordinary words included: the model found it, so it stays
 *    masked), becomes PERSON, so its stand-in is a first name, unless an
 *    organisation marks it: the public organisation list, a legal form or
 *    organisation word in it or right after it ("Hope Trust"), or "at" or
 *    "the" right before it ("works at Hope").
 * C. A partial name ("… with Imogen Thackeray" masked as "Thackeray" only):
 *    a PERSON span of the model or the name lists grows over up to two
 *    neighbouring words on each side, joined by one space, that are given
 *    or family names in the index and not ordinary words, written like the
 *    span (capitalised; lower case only next to a lower-case span, which the
 *    name lists find only after a strong cue). It never grows into another
 *    detection. "Will" and "Rose" are ordinary words, so "Will Thackeray"
 *    stays "Thackeray" (counted by the measurement, not here).
 * F. A first name and a surname found apart ("Priya Venkataraman" as PERSON
 *    "Priya" and ORG "Venkataraman", owner's release-gating run, 31 Dec
 *    2026): a PERSON span of the model or the name lists whose last word is
 *    a capitalised given name of the index, followed after one space by one
 *    capitalised word (not in capitals) that is a family name of the index
 *    or a word no list knows (surname-like), not an ordinary word, becomes
 *    one PERSON span over both. The word may be the model's one-word ORG
 *    span (then dropped) or undetected; never another detection, and never
 *    one with an organisation word or on the public organisation list.
 *    Runs before D and C, which leave this case alone (each sees the other
 *    span as taken).
 */
import type { Detection } from '../../../shared/entities.ts';

export interface NameTests {
  /** True for a given name of the name index (lower case). */
  readonly isGiven: (word: string) => boolean;
  /** True for a family name of the name index (lower case). */
  readonly isFamily: (word: string) => boolean;
  /** True for an ordinary or common word (lower case). */
  readonly isOrdinary: (word: string) => boolean;
}

export interface OrgTests {
  /** A legal form or organisation kind word in the value. */
  readonly hasOrgWords: (value: string) => boolean;
  /** True for a well-known public organisation (public-name list). */
  readonly isPublicOrg: (value: string) => boolean;
}

const WORD = /^\p{L}[\p{L}\p{M}'’-]*$/u;
/** Words right before a name that make it an organisation's (E). */
const ORG_BEFORE = new Set(['at', 'the']);
const isCapitalised = (word: string): boolean =>
  /^\p{Lu}\p{Ll}/u.test(word) && word !== word.toUpperCase();

/** F: a given name and the surname right after it joined as one person. */
export function joinSurnames(
  text: string,
  detections: readonly Detection[],
  names: NameTests,
  orgs: OrgTests,
): Detection[] {
  const dropped = new Set<Detection>();
  const joined = detections.map((detection) => {
    if (
      detection.type !== 'PERSON' ||
      (detection.source !== 'ner' && detection.source !== 'dictionary')
    ) {
      return detection;
    }
    const last = detection.value.split(' ').at(-1) ?? '';
    if (!isCapitalised(last) || !names.isGiven(last.toLowerCase())) {
      return detection;
    }
    const after = wordAfter(text, detection.end);
    if (after === null) return detection;
    const word = text.slice(detection.end + 1, after.end);
    const lower = word.toLowerCase();
    const surnameLike =
      names.isFamily(lower) ||
      (!names.isGiven(lower) && !names.isOrdinary(lower));
    if (
      !WORD.test(word) ||
      !isCapitalised(word) ||
      names.isOrdinary(lower) ||
      !surnameLike
    ) {
      return detection;
    }
    const value = text.slice(detection.start, after.end);
    if (
      orgs.hasOrgWords(value) ||
      orgs.isPublicOrg(value) ||
      orgs.isPublicOrg(word)
    ) {
      return detection;
    }
    const overlapping = detections.filter(
      (other) =>
        other !== detection &&
        other.start < after.end &&
        detection.end + 1 < other.end,
    );
    // Only the model's one-word ORG span of exactly this word is taken over.
    const org = overlapping[0];
    if (overlapping.length > 1) return detection;
    if (org !== undefined) {
      if (
        org.type !== 'ORG' ||
        org.source !== 'ner' ||
        org.start !== detection.end + 1 ||
        org.end !== after.end
      ) {
        return detection;
      }
      dropped.add(org);
    }
    return {
      ...detection,
      end: after.end,
      value,
      confidence: Math.max(detection.confidence, org?.confidence ?? 0),
      status: org?.status === 'confirmed' ? 'confirmed' : detection.status,
    };
  });
  return joined.filter((detection) => !dropped.has(detection));
}

/** D: the model's ORG spans that are a person's given and family name. */
export function personsReadAsOrgs(
  text: string,
  detections: readonly Detection[],
  names: NameTests,
  orgs: OrgTests,
): Detection[] {
  return detections.map((detection) => {
    if (detection.type !== 'ORG' || detection.source !== 'ner') {
      return detection;
    }
    // Given names right before it that the model left out.
    let { start } = detection;
    for (let i = 0; i < 2; i += 1) {
      const before = wordBefore(text, start);
      if (before === null) break;
      const word = text.slice(before.start, start - 1);
      const lower = word.toLowerCase();
      if (
        !isCapitalised(word) ||
        !names.isGiven(lower) ||
        names.isOrdinary(lower) ||
        detections.some(
          (other) =>
            other !== detection &&
            other.start < start &&
            before.start < other.end,
        )
      ) {
        break;
      }
      start = before.start;
    }
    const value = text.slice(start, detection.end);
    const words = value.split(' ');
    const first = (words[0] ?? '').toLowerCase();
    const last = (words.at(-1) ?? '').toLowerCase();
    const unknown = (word: string): boolean =>
      !names.isGiven(word) && !names.isFamily(word) && !names.isOrdinary(word);
    const isPerson =
      words.length >= 2 &&
      words.length <= 3 &&
      words.every((word) => WORD.test(word) && isCapitalised(word)) &&
      names.isGiven(first) &&
      !names.isOrdinary(first) &&
      (names.isFamily(last) || unknown(last)) &&
      !orgs.hasOrgWords(value) &&
      !orgs.isPublicOrg(value) &&
      !orgs.isPublicOrg(detection.value);
    if (isPerson) return { ...detection, type: 'PERSON', start, value };
    return start === detection.start &&
      isLoneFirstName(text, detection, names, orgs)
      ? { ...detection, type: 'PERSON' }
      : detection;
  });
}

/** E: one capitalised given name with nothing marking an organisation. */
function isLoneFirstName(
  text: string,
  detection: Detection,
  names: NameTests,
  orgs: OrgTests,
): boolean {
  const { value, start, end } = detection;
  if (!WORD.test(value) || !isCapitalised(value)) return false;
  if (!names.isGiven(value.toLowerCase())) return false;
  if (orgs.isPublicOrg(value) || orgs.hasOrgWords(value)) return false;
  const after = wordAfter(text, end);
  if (after !== null && orgs.hasOrgWords(text.slice(start, after.end))) {
    return false;
  }
  const before = wordBefore(text, start);
  return !(
    before !== null &&
    ORG_BEFORE.has(text.slice(before.start, start - 1).toLowerCase())
  );
}

/** One whole word ending right before `at` (one space between). */
function wordBefore(text: string, at: number): { start: number } | null {
  if (text.charAt(at - 1) !== ' ') return null;
  const match = /(\p{L}[\p{L}\p{M}'’-]*)$/u.exec(text.slice(0, at - 1));
  if (match?.[1] === undefined) return null;
  const start = at - 1 - match[1].length;
  // Not glued to a letter or digit before it.
  if (/[\p{L}\p{N}]/u.test(text.charAt(start - 1))) return null;
  return { start };
}

/** One whole word starting right after `at` (one space between). */
function wordAfter(text: string, at: number): { end: number } | null {
  if (text.charAt(at) !== ' ') return null;
  const match = /^(\p{L}[\p{L}\p{M}'’-]*)/u.exec(text.slice(at + 1));
  if (match?.[1] === undefined) return null;
  const end = at + 1 + match[1].length;
  if (/[\p{L}\p{N}]/u.test(text.charAt(end))) return null;
  return { end };
}

/** C: PERSON spans grown over neighbouring name words. */
export function extendNameSpans(
  text: string,
  detections: readonly Detection[],
  names: NameTests,
): Detection[] {
  const taken = (start: number, end: number, self: Detection): boolean =>
    detections.some(
      (other) => other !== self && other.start < end && start < other.end,
    );
  return detections.map((detection) => {
    if (
      detection.type !== 'PERSON' ||
      (detection.source !== 'ner' && detection.source !== 'dictionary')
    ) {
      return detection;
    }
    const lowerSpan = detection.value === detection.value.toLowerCase();
    const fits = (word: string): boolean => {
      const lower = word.toLowerCase();
      return (
        (lowerSpan ? word === lower : isCapitalised(word)) &&
        (names.isGiven(lower) || names.isFamily(lower)) &&
        !names.isOrdinary(lower)
      );
    };
    let { start, end } = detection;
    for (let i = 0; i < 2; i += 1) {
      const before = wordBefore(text, start);
      if (before === null) break;
      const word = text.slice(before.start, start - 1);
      if (!fits(word) || taken(before.start, start, detection)) break;
      start = before.start;
    }
    for (let i = 0; i < 2; i += 1) {
      const after = wordAfter(text, end);
      if (after === null) break;
      const word = text.slice(end + 1, after.end);
      if (!fits(word) || taken(end, after.end, detection)) break;
      end = after.end;
    }
    if (start === detection.start && end === detection.end) return detection;
    return { ...detection, start, end, value: text.slice(start, end) };
  });
}
