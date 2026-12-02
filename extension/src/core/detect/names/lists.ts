/**
 * The dictionary detector's name lists, read from the stand-in word lists
 * (public/data): a locale's given and family names, and the name index for
 * Latin-script names of every locale (lower case).
 */
import type { WordLists } from '../../surrogate/words/store.ts';
import type { DictionaryLocale, NameLists } from './dictionary.ts';

export function createNameLists(
  words: WordLists,
  isCommonWord: (word: string) => boolean,
): NameLists {
  const given = new Map<DictionaryLocale, ReadonlySet<string>>();
  const family = new Map<DictionaryLocale, ReadonlySet<string>>();
  const loaded = (locale: DictionaryLocale) => {
    const lists = words.locale(locale);
    // The caller loads every locale it asks for first; a missing one is an
    // error, never an empty list (a send must not pass unchecked).
    if (lists === undefined) throw new Error('name list not loaded');
    return lists;
  };
  const index = () => {
    const built = words.index();
    if (built === undefined) throw new Error('name index not loaded');
    return built;
  };
  return {
    given(locale) {
      let set = given.get(locale);
      if (set === undefined) {
        const lists = loaded(locale);
        set = new Set([
          ...lists.given.female,
          ...lists.given.male,
          ...lists.given.neutral,
        ]);
        given.set(locale, set);
      }
      return set;
    },
    family(locale) {
      let set = family.get(locale);
      if (set === undefined) {
        const lists = loaded(locale);
        set = new Set([
          ...lists.family.any,
          ...lists.family.female,
          ...lists.family.male,
        ]);
        family.set(locale, set);
      }
      return set;
    },
    isLatinGiven(word) {
      const flags = index().names.get(word);
      return (
        flags !== undefined && (flags.female | flags.male | flags.neutral) !== 0
      );
    },
    isLatinFamily(word) {
      const flags = index().names.get(word);
      return flags !== undefined && flags.family !== 0;
    },
    isCommonWord,
  };
}
