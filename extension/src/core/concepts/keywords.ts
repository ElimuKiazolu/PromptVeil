/**
 * A concept's keywords found in text (FB-1.4): whole words, case ignored,
 * with the usual English endings of the keyword's last word ("diagnosis" →
 * "diagnoses"; "chemo" → "chemo's"; "relapse" → "relapsed", "relapsing";
 * "therapy" → "therapies"). A keyword written with an ending also finds its
 * plain form ("lawsuits" → "lawsuit"). Words of a phrase may be separated
 * by any spaces or a hyphen. English-first; other
 * languages' keywords are found as written.
 */

/** The forms the last word of a keyword is found in. */
export function wordForms(word: string): string[] {
  const w = word.toLowerCase();
  const forms = new Set<string>([w]);
  const add = (form: string): void => {
    if (form.length >= 2) forms.add(form);
  };
  const stems = new Set<string>([w]);
  // A keyword given with an ending also stands for its plain form.
  if (w.endsWith('ies') && w.length > 4) stems.add(`${w.slice(0, -3)}y`);
  else if (w.endsWith('es') && w.length > 4) stems.add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3)
    stems.add(w.slice(0, -1));
  if (w.endsWith('ing') && w.length > 5) {
    stems.add(w.slice(0, -3));
    stems.add(`${w.slice(0, -3)}e`);
  }
  if (w.endsWith('ed') && w.length > 4) {
    stems.add(w.slice(0, -2));
    stems.add(w.slice(0, -1));
  }
  for (const stem of stems) {
    add(stem);
    add(`${stem}'s`);
    add(`${stem}\u2019s`);
    add(`${stem}s'`);
    if (/[^aeiou]y$/u.test(stem)) {
      add(`${stem.slice(0, -1)}ies`);
      add(`${stem.slice(0, -1)}ied`);
    } else if (/(s|x|z|ch|sh)$/u.test(stem)) {
      add(`${stem}es`);
    } else {
      add(`${stem}s`);
    }
    if (stem.endsWith('is')) add(`${stem.slice(0, -2)}es`);
    if (stem.endsWith('e')) {
      add(`${stem}d`);
      add(`${stem.slice(0, -1)}ing`);
    } else {
      add(`${stem}ed`);
      add(`${stem}ing`);
    }
  }
  return [...forms];
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** A pattern for a keyword: its words in order, the last in any form. */
export function keywordPattern(keyword: string): RegExp | null {
  const words = keyword
    .trim()
    .split(/[\s-]+/u)
    .filter((word) => word !== '');
  const last = words.pop();
  if (last === undefined) return null;
  const head = words.map((word) => `${escape(word.toLowerCase())}[\\s-]+`);
  const forms = wordForms(last)
    .sort((a, b) => b.length - a.length)
    .map(escape);
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])${head.join('')}(?:${forms.join('|')})(?![\\p{L}\\p{N}_])`,
    'iu',
  );
}

export interface KeywordMatcher {
  /** The first keyword found in `text`, or null. */
  find(text: string): string | null;
}

export function createKeywordMatcher(
  keywords: readonly string[],
): KeywordMatcher {
  const patterns = keywords.flatMap((keyword) => {
    const pattern = keywordPattern(keyword);
    return pattern === null ? [] : [{ keyword, pattern }];
  });
  return {
    find(text) {
      for (const { keyword, pattern } of patterns) {
        if (pattern.test(text)) return keyword;
      }
      return null;
    },
  };
}
