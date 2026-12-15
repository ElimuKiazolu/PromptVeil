/**
 * Text in a settled reply that may be a stand-in of another conversation
 * of the site (the AI's memory carries stand-ins across chats): shapes the
 * stand-in generators produce, found without the detector so a reply costs
 * a few regular-expression passes. The vault decides (exact stand-in
 * normal form, one real value only); these are page text, never real
 * values.
 */

/** Characters that make two runs one word. */
const NOT_WORD = '(?<![\\p{L}\\p{N}])';
const END_WORD = '(?![\\p{L}\\p{N}])';

const PATTERNS: readonly RegExp[] = [
  // Emails (stand-ins use reserved domains, but any address may be one).
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu,
  // Names joined into one word: kai-hale, kai_hale, KAI-HALE.
  new RegExp(`${NOT_WORD}\\p{L}{2,}(?:[-_]\\p{L}{2,}){1,3}${END_WORD}`, 'gu'),
  // Numbers written with separators: phones, IDs, cards, IBAN digits.
  new RegExp(`${NOT_WORD}\\+?\\d[\\d ().-]{4,30}\\d${END_WORD}`, 'gu'),
  // Codes mixing letters and digits: NI numbers, IBANs, keys, addresses.
  new RegExp(
    `${NOT_WORD}(?=[\\p{L}\\p{N}]*\\p{N})(?=[\\p{L}\\p{N}]*\\p{L})[\\p{L}\\p{N}]{6,64}${END_WORD}`,
    'gu',
  ),
];

/** A run of capitalised words (a name is two or three of them). */
const CAPITALISED_RUN = new RegExp(
  `${NOT_WORD}\\p{Lu}[\\p{Ll}\\p{M}'’-]+(?:[ \\u00a0]\\p{Lu}[\\p{Ll}\\p{M}'’-]+)+${END_WORD}`,
  'gu',
);

/** What the vault compares (its stand-in normal form): for de-duplication. */
export function candidateKey(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s./()-]/gu, '');
}

/**
 * Candidate stand-ins in `text`, each normal form once, in order, at most
 * `limit`; `skip` drops ones the caller knows (its own stand-ins, ones
 * looked up before).
 */
export function standInCandidates(
  text: string,
  skip: (key: string) => boolean,
  limit: number,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const take = (candidate: string): boolean => {
    const value = candidate.trim();
    const key = candidateKey(value);
    if (key.length < 4 || seen.has(key) || skip(key)) return true;
    seen.add(key);
    out.push(value);
    return out.length < limit;
  };
  for (const pattern of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (!take(match[0])) return out;
    }
  }
  // Two- and three-word windows of capitalised runs ("Dear Edith Gallacher").
  for (const match of text.matchAll(CAPITALISED_RUN)) {
    const words = match[0].split(/\s/u);
    for (const size of [2, 3]) {
      for (let i = 0; i + size <= words.length; i += 1) {
        if (!take(words.slice(i, i + size).join(' '))) return out;
      }
    }
  }
  return out;
}
