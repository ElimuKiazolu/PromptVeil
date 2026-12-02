/**
 * Dictionary detection of names the model misses (P7.4, "hybrid detection":
 * rules + dictionary + model). The interim model is trained on cased English
 * news and almost never finds names written in Chinese, Japanese, Korean,
 * Arabic or Cyrillic script, or names typed in lower case. This finds them
 * from our name lists (the stand-in word lists) together with the way each
 * language marks a person's name.
 *
 * Cues (naming conventions: Chinese, Japanese and Korean honorifics, Arabic
 * titles, Eastern Slavic patronymics and surname endings, Turkish Bey and
 * Hanım, English address forms):
 * - Chinese: 我叫, 我的名字是/叫, 名叫, 名字叫, 叫做 before; 先生, 女士, 小姐,
 *   老师, 同学, 经理, 医生, 教授 after. Name: a listed family name (1–2
 *   characters) and 0–2 more Han characters.
 * - Japanese: さん, 様, さま, 君, くん, ちゃん, 先生, 氏, 殿 after; 私は,
 *   わたしは, 僕は, 名前は before …です. Name: a listed family name, then
 *   optionally a listed given name.
 * - Korean: 씨, 님, 선생님, 교수님, 고객님 after (attached or after a space);
 *   제 이름은, 저는 before. Name: a listed family name and a listed given
 *   name (the family name alone before 씨), ending where the word, an
 *   honorific or a particle (입니다, 은, 는, 이, 가, 에게 …) starts.
 * - Arabic: السيد, السيدة, الآنسة, الأستاذ, الأستاذة, الدكتور, الدكتورة, اسمي
 *   before. Name: 1–3 words, the first a listed given name, the others listed
 *   given or family names.
 * - Russian: a listed given name with a patronymic (-ович, -евич, -ич, -овна,
 *   -евна, -ична, -инична) or a surname (listed, or ending in -ов, -ев, -ёв,
 *   -ин, -ын, -ский, -цкий and their feminine forms), in either order; also
 *   меня зовут, господин, госпожа, уважаемый, уважаемая before a listed name.
 * - Turkish: Bey, Hanım after a listed given name; adım, benim adım, ismim
 *   before.
 * - Lower-case names in any language (the name index): "my friend /
 *   colleague / manager …", "my name is", a greeting at the start of a line
 *   ("dear", "hi", "hello", "hey"), a sign-off line before ("regards," …),
 *   or a confirmed rule value (contact details, an ID) in the same sentence.
 *   A name that is also a common word ("will", "grace") needs a family name
 *   after it, except right after a greeting.
 *
 * Status: confirmed with a strong cue (and for a Russian given name with a
 * patronymic or surname); a two-part name from the lists without a cue is
 * "possible" (not masked until Review, P9). Nothing is found without the
 * lists: a single word with no cue never is.
 */
import type { Detection } from '../../../shared/entities.ts';
import { sentenceBoundaries } from '../ner/sentences.ts';

/** The lists the detector reads (lower case for Latin-script names). */
export interface NameLists {
  /** Given and family names of a locale's own script. */
  given(locale: DictionaryLocale): ReadonlySet<string>;
  family(locale: DictionaryLocale): ReadonlySet<string>;
  /** Latin-script names of every locale (lower case): given or family. */
  isLatinGiven(word: string): boolean;
  isLatinFamily(word: string): boolean;
  /** Common words of the languages in use (lower case). */
  isCommonWord(word: string): boolean;
}

export type DictionaryLocale = 'zh_CN' | 'ja' | 'ko' | 'ar' | 'ru' | 'tr';

/** The locales whose lists a text needs (by the scripts and cues in it). */
export function localesFor(text: string): DictionaryLocale[] {
  const out: DictionaryLocale[] = [];
  if (/\p{Script=Han}/u.test(text)) out.push('zh_CN');
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) {
    out.push('ja');
  }
  if (/\p{Script=Hangul}/u.test(text)) out.push('ko');
  if (/\p{Script=Arabic}/u.test(text)) out.push('ar');
  if (/\p{Script=Cyrillic}/u.test(text)) out.push('ru');
  // Unicode-aware word ends: \b would treat the "ı" of "hanım" as a break.
  if (/(?<!\p{L})(?:bey|hanım|adım|ismim)(?!\p{L})/iu.test(text)) {
    out.push('tr');
  }
  return out;
}

/**
 * True when a text may hold a lower-case name with a cue: a cue word, or a
 * confirmed rule value (contact details, an ID) in it. The name index is
 * needed then.
 */
export function mayHaveLowerCaseName(
  text: string,
  rules: readonly Detection[],
): boolean {
  return (
    LOWER_CUE_HINT.test(text) ||
    rules.some((rule) => rule.status === 'confirmed')
  );
}

const LOWER_CUE_HINT =
  /\b(?:my|our|name is|dear|hi|hello|hey|regards|thanks|cheers|sincerely)\b/iu;

interface Found {
  start: number;
  end: number;
  confirmed: boolean;
}

const HAN = /\p{Script=Han}/u;
const HAN_RUN = /^\p{Script=Han}+$/u;

// ------------------------------------------------------------- Chinese

const ZH_BEFORE = /(?:我叫|我的名字是|我的名字叫|名叫|名字叫|叫做)$/u;
const ZH_AFTER = [
  '先生',
  '女士',
  '小姐',
  '老师',
  '同学',
  '经理',
  '医生',
  '教授',
];

function chinese(text: string, lists: NameLists): Found[] {
  const family = lists.family('zh_CN');
  const given = lists.given('zh_CN');
  const out: Found[] = [];
  const startsWithFamily = (name: string): boolean =>
    family.has(name.slice(0, 2)) || family.has(name.slice(0, 1));
  for (let i = 0; i < text.length; i += 1) {
    if (!HAN.test(text.charAt(i))) continue;
    // A cue before: the name starts here, 2–3 characters.
    if (ZH_BEFORE.test(text.slice(Math.max(0, i - 5), i))) {
      for (const length of [3, 2]) {
        const name = text.slice(i, i + length);
        if (
          name.length === length &&
          HAN_RUN.test(name) &&
          startsWithFamily(name)
        ) {
          out.push({ start: i, end: i + length, confirmed: true });
          break;
        }
      }
    }
  }
  // A cue after: the name ends where the honorific starts.
  for (const honorific of ZH_AFTER) {
    for (
      let at = text.indexOf(honorific);
      at !== -1;
      at = text.indexOf(honorific, at + 1)
    ) {
      for (const length of [3, 2, 1]) {
        const start = at - length;
        if (start < 0) continue;
        const name = text.slice(start, at);
        if (!HAN_RUN.test(name)) continue;
        if (length === 1 ? family.has(name) : startsWithFamily(name)) {
          out.push({ start, end: at, confirmed: true });
          break;
        }
      }
    }
  }
  // No cue: a listed family name with a listed given name: possible.
  for (let i = 0; i < text.length; i += 1) {
    for (const familyLength of [2, 1]) {
      const f = text.slice(i, i + familyLength);
      if (!family.has(f)) continue;
      for (const givenLength of [2, 1]) {
        const g = text.slice(i + familyLength, i + familyLength + givenLength);
        if (g.length === givenLength && given.has(g)) {
          out.push({
            start: i,
            end: i + familyLength + givenLength,
            confirmed: false,
          });
        }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Japanese

const JA_AFTER = [
  'さん',
  '様',
  'さま',
  '君',
  'くん',
  'ちゃん',
  '先生',
  '氏',
  '殿',
];
const JA_BEFORE = /(?:私は|わたしは|僕は|名前は)$/u;

function japanese(text: string, lists: NameLists): Found[] {
  const family = lists.family('ja');
  const given = lists.given('ja');
  const out: Found[] = [];
  /** The longest family name (and given name after it) starting at `i`. */
  const nameAt = (i: number): number | null => {
    for (let length = 4; length >= 1; length -= 1) {
      if (!family.has(text.slice(i, i + length))) continue;
      let end = i + length;
      for (let g = 4; g >= 1; g -= 1) {
        if (given.has(text.slice(end, end + g))) {
          end += g;
          break;
        }
      }
      return end;
    }
    return null;
  };
  for (const honorific of JA_AFTER) {
    for (
      let at = text.indexOf(honorific);
      at !== -1;
      at = text.indexOf(honorific, at + 1)
    ) {
      for (let start = Math.max(0, at - 8); start < at; start += 1) {
        if (nameAt(start) === at) {
          out.push({ start, end: at, confirmed: true });
          break;
        }
      }
    }
  }
  for (let i = 0; i < text.length; i += 1) {
    if (JA_BEFORE.test(text.slice(Math.max(0, i - 4), i))) {
      const end = nameAt(i);
      if (end !== null && text.slice(end, end + 2) === 'です') {
        out.push({ start: i, end, confirmed: true });
      }
    }
  }
  // No cue: a listed family name followed by a listed given name.
  for (let i = 0; i < text.length; i += 1) {
    for (let length = 4; length >= 1; length -= 1) {
      if (!family.has(text.slice(i, i + length))) continue;
      for (let g = 4; g >= 1; g -= 1) {
        if (given.has(text.slice(i + length, i + length + g))) {
          out.push({ start: i, end: i + length + g, confirmed: false });
          break;
        }
      }
      break;
    }
  }
  return out;
}

// -------------------------------------------------------------- Korean

const KO_AFTER = /^\s?(?:씨|님|선생님|교수님|고객님)/u;
/** 씨 follows only names, so a family name alone is enough before it. */
const KO_SSI = /^\s?씨/u;
const KO_BEFORE = /(?:제 이름은|저는)\s?$/u;
/** Particles and copulas written straight after a name. */
const KO_PARTICLE =
  /^(?:입니다|이에요|예요|이고|이며|이랑|한테|에게|께서|께|은|는|이|가|을|를|의|과|와|도)/u;

function korean(text: string, lists: NameLists): Found[] {
  const family = lists.family('ko');
  const given = lists.given('ko');
  const out: Found[] = [];
  for (const match of text.matchAll(/\p{Script=Hangul}{2,7}/gu)) {
    const word = match[0];
    const at = match.index;
    for (let length = Math.min(4, word.length); length >= 2; length -= 1) {
      const name = word.slice(0, length);
      const familyLength =
        family.has(name.slice(0, 2)) && length > 2
          ? 2
          : family.has(name.slice(0, 1))
            ? 1
            : 0;
      if (familyLength === 0) continue;
      const rest = word.slice(length);
      const after = rest + text.slice(at + word.length, at + word.length + 6);
      // The name must end where the word, an honorific or a particle starts.
      if (rest !== '' && !KO_AFTER.test(after) && !KO_PARTICLE.test(rest)) {
        continue;
      }
      // A listed given name after the family name ("고객님" is a customer,
      // not Mr Go), except before 씨.
      const known = given.has(name.slice(familyLength));
      if (!known && !KO_SSI.test(after)) continue;
      const cued =
        KO_AFTER.test(after) ||
        KO_BEFORE.test(text.slice(Math.max(0, at - 8), at));
      out.push({ start: at, end: at + length, confirmed: cued });
      break;
    }
  }
  return out;
}

// -------------------------------------------------------------- Arabic

const AR_TITLE =
  /(?:^|\s)(?:السيد|السيدة|الآنسة|الأستاذ|الأستاذة|الدكتور|الدكتورة|اسمي)\s+$/u;

function arabic(text: string, lists: NameLists): Found[] {
  const given = lists.given('ar');
  const family = lists.family('ar');
  const out: Found[] = [];
  const words = [...text.matchAll(/\p{Script=Arabic}+/gu)].map((m) => ({
    word: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  for (let i = 0; i < words.length; i += 1) {
    const first = words[i];
    if (first === undefined || !given.has(first.word)) continue;
    let last = i;
    while (last + 1 < words.length && last - i < 2) {
      const next = words[last + 1];
      const current = words[last];
      if (next === undefined || current === undefined) break;
      if (!/^\s+$/u.test(text.slice(current.end, next.start))) break;
      if (!given.has(next.word) && !family.has(next.word)) break;
      last += 1;
    }
    const end = words[last]?.end ?? first.end;
    const cued = AR_TITLE.test(
      text.slice(Math.max(0, first.start - 20), first.start),
    );
    if (cued) out.push({ start: first.start, end, confirmed: true });
    else if (last > i) out.push({ start: first.start, end, confirmed: false });
    i = last;
  }
  return out;
}

// ------------------------------------------------------------- Russian

const PATRONYMIC = /^\p{Lu}\p{Ll}+(?:ович|евич|ич|овна|евна|ична|инична)$/u;
const SURNAME =
  /^\p{Lu}\p{Ll}+(?:ов|ев|ёв|ин|ын|ский|цкий|ова|ева|ёва|ина|ына|ская|цкая)$/u;
const RU_CUE = /(?:меня зовут|господин|госпожа|уважаемый|уважаемая)\s+$/iu;

function russian(text: string, lists: NameLists): Found[] {
  const given = lists.given('ru');
  const family = lists.family('ru');
  const out: Found[] = [];
  const words = [...text.matchAll(/\p{Script=Cyrillic}+/gu)].map((m) => ({
    word: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  const isSurname = (word: string): boolean =>
    family.has(word) || SURNAME.test(word);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const next = words[i + 1];
    if (w === undefined) continue;
    const spaced =
      next !== undefined && /^\s+$/u.test(text.slice(w.end, next.start));
    const cued = RU_CUE.test(text.slice(Math.max(0, w.start - 20), w.start));
    if (given.has(w.word)) {
      // Given name, patronymic and/or surname after it.
      let end = w.end;
      let parts = 1;
      let j = i + 1;
      while (j < words.length && parts < 3) {
        const p = words[j];
        const before = words[j - 1];
        if (p === undefined || before === undefined) break;
        if (!/^\s+$/u.test(text.slice(before.end, p.start))) break;
        if (!PATRONYMIC.test(p.word) && !isSurname(p.word)) break;
        end = p.end;
        parts += 1;
        j += 1;
      }
      if (parts > 1 || cued) {
        out.push({ start: w.start, end, confirmed: true });
        i = j - 1;
      }
    } else if (spaced && isSurname(w.word) && given.has(next.word)) {
      // Surname first: "Иванова Анна".
      out.push({ start: w.start, end: next.end, confirmed: true });
      i += 1;
    } else if (cued && isSurname(w.word)) {
      out.push({ start: w.start, end: w.end, confirmed: true });
    }
  }
  return out;
}

// ------------------------------------------------------------- Turkish

const TR_AFTER = /^\s+(?:Bey|Hanım)(?!\p{L})/u;
const TR_BEFORE = /(?:benim adım|adım|ismim)\s+$/iu;

function turkish(text: string, lists: NameLists): Found[] {
  const given = lists.given('tr');
  const family = lists.family('tr');
  const out: Found[] = [];
  const words = [...text.matchAll(/\p{L}+/gu)].map((m) => ({
    word: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (w === undefined || !given.has(w.word)) continue;
    let end = w.end;
    const next = words[i + 1];
    if (
      next !== undefined &&
      /^\s+$/u.test(text.slice(w.end, next.start)) &&
      family.has(next.word)
    ) {
      end = next.end;
    }
    if (
      TR_AFTER.test(text.slice(end, end + 8)) ||
      TR_BEFORE.test(text.slice(Math.max(0, w.start - 14), w.start))
    ) {
      out.push({ start: w.start, end, confirmed: true });
    }
  }
  return out;
}

// ----------------------------------------------------------- lower case

const RELATIONS =
  'friend|colleague|coworker|co-worker|manager|boss|client|customer|neighbour|neighbor|sister|brother|mum|mom|mother|dad|father|son|daughter|wife|husband|partner|teacher|doctor|landlord|landlady|tenant|cousin|uncle|aunt|niece|nephew|flatmate|roommate|classmate|student';
const LOWER_RELATION = new RegExp(`\\b(?:my|our) (?:${RELATIONS}),? $`, 'u');
const LOWER_NAME_IS = /\b(?:my|his|her) name is $/u;
const LOWER_GREETING = /(?:^|\n)[^\S\n]*(?:dear|hi|hello|hey),? $/u;
const LOWER_SIGN_OFF =
  /(?:regards|thanks|cheers|sincerely|best),?[^\S\n]*\n[^\S\n]*$/u;

function lowerCase(
  text: string,
  lists: NameLists,
  rules: readonly Detection[],
): Found[] {
  const out: Found[] = [];
  const cuts = [0, ...sentenceBoundaries(text), text.length];
  const sentenceOf = (at: number): [number, number] => {
    let from = 0;
    let to = text.length;
    for (const cut of cuts) {
      if (cut <= at) from = cut;
      else {
        to = cut;
        break;
      }
    }
    return [from, to];
  };
  for (const match of text.matchAll(/\b\p{Ll}[\p{Ll}'’-]*\b/gu)) {
    const word = match[0];
    const start = match.index;
    if (!lists.isLatinGiven(word)) continue;
    const before = text.slice(Math.max(0, start - 40), start);
    const greeting = LOWER_GREETING.test(before);
    const strong =
      greeting ||
      LOWER_RELATION.test(before) ||
      LOWER_NAME_IS.test(before) ||
      LOWER_SIGN_OFF.test(before);
    // A lower-case family name right after it.
    const familyMatch = /^ (\p{Ll}[\p{Ll}'’-]*)\b/u.exec(
      text.slice(start + word.length),
    );
    const familyWord = familyMatch?.[1];
    const withFamily =
      familyWord !== undefined &&
      lists.isLatinFamily(familyWord) &&
      !lists.isCommonWord(familyWord);
    const end =
      withFamily && familyMatch
        ? start + word.length + familyMatch[0].length
        : start + word.length;
    if (lists.isCommonWord(word) && !withFamily && !greeting) continue;
    if (strong) {
      out.push({ start, end, confirmed: true });
      continue;
    }
    if (!withFamily) continue;
    const [from, to] = sentenceOf(start);
    const contact = rules.some(
      (rule) =>
        rule.status === 'confirmed' && rule.start >= from && rule.end <= to,
    );
    if (contact) out.push({ start, end, confirmed: true });
  }
  return out;
}

// ---------------------------------------------------------------- main

/**
 * Names found from the lists that no detection in `taken` already covers,
 * as PERSON detections (source "dictionary"). A confirmed name may contain
 * model PERSON spans of `taken`; the caller drops those (dropCovered).
 */
export function detectDictionaryNames(
  text: string,
  lists: NameLists,
  rules: readonly Detection[],
  taken: readonly Detection[],
): Detection[] {
  const locales = new Set(localesFor(text));
  const found: Found[] = [];
  if (locales.has('zh_CN')) found.push(...chinese(text, lists));
  if (locales.has('ja')) found.push(...japanese(text, lists));
  if (locales.has('ko')) found.push(...korean(text, lists));
  if (locales.has('ar')) found.push(...arabic(text, lists));
  if (locales.has('ru')) found.push(...russian(text, lists));
  if (locales.has('tr')) found.push(...turkish(text, lists));
  if (mayHaveLowerCaseName(text, rules)) {
    found.push(...lowerCase(text, lists, rules));
  }
  // Confirmed first, then longer; never overlapping each other or `taken`.
  found.sort(
    (a, b) =>
      Number(b.confirmed) - Number(a.confirmed) ||
      b.end - b.start - (a.end - a.start) ||
      a.start - b.start,
  );
  const out: Detection[] = [];
  const free = (start: number, end: number, confirmed: boolean): boolean =>
    ![...taken, ...out].some(
      (d) =>
        start < d.end &&
        d.start < end &&
        !(confirmed && replacesModelSpan(text, { start, end }, d)),
    );
  for (const name of found) {
    if (name.end <= name.start || !free(name.start, name.end, name.confirmed)) {
      continue;
    }
    out.push({
      type: 'PERSON',
      subtype: null,
      country: null,
      start: name.start,
      end: name.end,
      value: text.slice(name.start, name.end),
      confidence: name.confirmed ? 0.9 : 0.5,
      validated: false,
      source: 'dictionary',
      status: name.confirmed ? 'confirmed' : 'possible',
      alternatives: [],
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Honorifics and titles a model span may take in beside a name. */
const HONORIFIC =
  'Bey|Hanım|Bay|Bayan|господин|госпожа|السيد|السيدة|الآنسة|الأستاذ|الأستاذة|الدكتور|الدكتورة|先生|女士|小姐|老师|さん|様|씨|님';
const EXTRA = new RegExp(`^[\\s,.:]*(?:(?:${HONORIFIC})[\\s,.:]*)?$`, 'u');

/**
 * True when a confirmed dictionary name may take the place of a model span:
 * a PERSON or ORG span of the model that lies inside the name, or covers it
 * plus only an honorific ("Boyan Aytekin Bey"). The model often tags only
 * part of a lower-case or foreign name (the rest would be sent next to the
 * stand-in) and reads unusual names as organisations; a listed name with
 * its cue is the stronger evidence. Anything else the name overlaps keeps
 * its place.
 */
export function replacesModelSpan(
  text: string,
  name: { readonly start: number; readonly end: number },
  found: Detection,
): boolean {
  if (found.source !== 'ner') return false;
  if (found.type !== 'PERSON' && found.type !== 'ORG') return false;
  if (found.end <= name.start || name.end <= found.start) return false;
  const before = text.slice(Math.min(found.start, name.start), name.start);
  const after = text.slice(name.end, Math.max(found.end, name.end));
  return EXTRA.test(before) && EXTRA.test(after);
}

/**
 * `detections` with the dictionary's names added, dropping the model's
 * PERSON spans that a confirmed dictionary name replaces.
 */
export function mergeDictionary(
  text: string,
  detections: readonly Detection[],
  names: readonly Detection[],
): Detection[] {
  const confirmed = names.filter((name) => name.status === 'confirmed');
  const kept = detections.filter(
    (found) => !confirmed.some((name) => replacesModelSpan(text, name, found)),
  );
  return [...kept, ...names].sort((a, b) => a.start - b.start);
}
