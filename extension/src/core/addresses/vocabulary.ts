/**
 * Address vocabulary shared by ADDRESS detection (core/detect/address) and
 * ADDRESS stand-ins (core/surrogate/address.ts): postcode formats by
 * country, country names, street types beyond the word lists, unit words and
 * street types written onto the name.
 *
 * The postcode patterns carry the "g" flag (they are used with matchAll and
 * replace); build a new RegExp from their source for sticky or single use.
 */
import type { CountryCode } from '../../shared/country.ts';

/** Postcode formats by country. */
export const FORMATS: Readonly<
  Partial<Record<CountryCode, { postcode: RegExp }>>
> = {
  GB: { postcode: /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/giu },
  US: { postcode: /\b\d{5}(?:-\d{4})?\b/gu },
  CA: { postcode: /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/giu },
  AU: { postcode: /\b\d{4}\b/gu },
  NZ: { postcode: /\b\d{4}\b/gu },
  IN: { postcode: /\b\d{3} ?\d{3}\b/gu },
  ZA: { postcode: /\b\d{4}\b/gu },
  NG: { postcode: /\b\d{6}\b/gu },
  FR: { postcode: /\b\d{5}\b/gu },
  DE: { postcode: /\b\d{5}\b/gu },
  AT: { postcode: /\b\d{4}\b/gu },
  IT: { postcode: /\b\d{5}\b/gu },
  ES: { postcode: /\b\d{5}\b/gu },
  MX: { postcode: /\b\d{5}\b/gu },
  BR: { postcode: /\b\d{5}-?\d{3}\b/gu },
  NL: { postcode: /\b\d{4} ?[A-Z]{2}\b/gu },
  PL: { postcode: /\b\d{2}-\d{3}\b/gu },
  SE: { postcode: /\b\d{3} ?\d{2}\b/gu },
  TR: { postcode: /\b\d{5}\b/gu },
  ID: { postcode: /\b\d{5}\b/gu },
  RU: { postcode: /\b\d{6}\b/gu },
  CN: { postcode: /\b\d{6}\b/gu },
  JP: { postcode: /\d{3}-\d{4}/gu },
  KR: { postcode: /\b\d{5}\b/gu },
};

/** Country names as written at the end of an address (lower case). */
export const COUNTRY_NAMES = new Map<string, CountryCode>([
  ['united kingdom', 'GB'],
  ['uk', 'GB'],
  ['great britain', 'GB'],
  ['england', 'GB'],
  ['scotland', 'GB'],
  ['wales', 'GB'],
  ['northern ireland', 'GB'],
  ['united states', 'US'],
  ['united states of america', 'US'],
  ['usa', 'US'],
  ['u.s.a.', 'US'],
  ['us', 'US'],
  ['canada', 'CA'],
  ['australia', 'AU'],
  ['new zealand', 'NZ'],
  ['india', 'IN'],
  ['south africa', 'ZA'],
  ['nigeria', 'NG'],
  ['france', 'FR'],
  ['germany', 'DE'],
  ['deutschland', 'DE'],
  ['austria', 'AT'],
  ['österreich', 'AT'],
  ['italy', 'IT'],
  ['italia', 'IT'],
  ['spain', 'ES'],
  ['españa', 'ES'],
  ['mexico', 'MX'],
  ['méxico', 'MX'],
  ['brazil', 'BR'],
  ['brasil', 'BR'],
  ['netherlands', 'NL'],
  ['the netherlands', 'NL'],
  ['nederland', 'NL'],
  ['poland', 'PL'],
  ['polska', 'PL'],
  ['sweden', 'SE'],
  ['sverige', 'SE'],
  ['turkey', 'TR'],
  ['türkiye', 'TR'],
  ['indonesia', 'ID'],
  ['russia', 'RU'],
  ['россия', 'RU'],
  ['china', 'CN'],
  ['中国', 'CN'],
  ['japan', 'JP'],
  ['日本', 'JP'],
  ['south korea', 'KR'],
  ['korea', 'KR'],
  ['대한민국', 'KR'],
]);

/** Street types beyond the word lists' (abbreviations, other languages). */
export const STREET_TYPES = [
  'rd',
  'rd.',
  'st',
  'st.',
  'ave',
  'ave.',
  'blvd',
  'blvd.',
  'dr',
  'dr.',
  'ln',
  'ln.',
  'pkwy',
  'ct',
  'pl',
  'sq',
  'hwy',
  'marg',
  'nagar',
  'path',
  'cross',
  'main',
];

/** Words before a flat or unit number ("Flat 3", "Apt 4B"). */
export const UNIT_WORDS =
  /^(?:flat|apt|apartment|unit|suite|ste|floor|fl|room|wohnung|whg|étage|appartement|piso|interno|int|lokal|m\.|kv\.?|кв\.?)$/iu;

/** Street types written onto the name (Hauptstraße, Kerkstraat, Storgatan). */
export const GLUED_TYPES = [
  'straße',
  'strasse',
  'str.',
  'weg',
  'gasse',
  'platz',
  'allee',
  'ring',
  'damm',
  'ufer',
  'straat',
  'laan',
  'gracht',
  'plein',
  'gatan',
  'vägen',
  'gränd',
];
